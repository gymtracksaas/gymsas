import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';

import { AuthAdminService } from '../auth-admin/auth-admin.service.js';
import { DatabaseService } from '../database/database.service.js';
import {
  cleanupExpiredDemoRequestQuotas,
  consumeDemoRequestQuota,
} from '../demo-requests/demo-requests.rate-limit.js';
import { ResendCredentialMailService } from '../mail/resend-credential-mail.service.js';
import {
  attachSanitizedErrorMetadata,
  classifyUnexpectedException,
} from '../telemetry/telemetry.errors.js';
import { getActiveTelemetryRuntime } from '../telemetry/telemetry.runtime.js';
import {
  PasswordRecoveryError,
  type PasswordRecoveryErrorCode,
} from './password-recovery.contract.js';
import {
  readRecoveryAccountState,
  type RecoveryAccountState,
} from './password-recovery.state.js';

const LIMITS = Object.freeze({
  requestPerAddress: Object.freeze({ limit: 10, windowSeconds: 3600 }),
  requestPerEmail: Object.freeze({ limit: 3, windowSeconds: 3600 }),
  requestTotal: Object.freeze({ limit: 150, windowSeconds: 3600 }),
  completionPerAddress: Object.freeze({ limit: 20, windowSeconds: 3600 }),
});

const QUOTA_CLEANUP_INTERVAL_MS = 5 * 60_000;

type Quota = {
  readonly bucket: string;
  readonly limit: number;
  readonly windowSeconds: number;
  readonly total?: true;
};

type FailureCode =
  | 'TOTAL_LIMIT_REACHED'
  | 'LINK_NOT_ISSUED'
  | 'MAIL_REJECTED'
  | 'MAIL_UNKNOWN'
  | 'MAIL_UNAVAILABLE'
  | 'DELIVERY_FAILED'
  | 'CUTOFF_NOT_MOVED'
  | 'SESSIONS_NOT_ENDED';

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function failure(code: PasswordRecoveryErrorCode, source: unknown): PasswordRecoveryError {
  const error = new PasswordRecoveryError(code);
  attachSanitizedErrorMetadata(error, source);
  return error;
}

@Injectable()
export class PasswordRecoveryService {
  private readonly logger = new Logger(PasswordRecoveryService.name);
  private lastCleanupAtMs = 0;

  constructor(
    private readonly database: DatabaseService,
    private readonly authAdmin: AuthAdminService,
    private readonly mail: ResendCredentialMailService,
  ) {}

  async reserveRequest(email: string, clientAddress: string): Promise<void> {
    if (!this.authAdmin.isConfigured() || !this.mail.isConfigured()) {
      throw new PasswordRecoveryError('SERVICE_UNAVAILABLE');
    }
    await this.consume([
      {
        bucket: `password-recovery:address:${digest(clientAddress)}`,
        ...LIMITS.requestPerAddress,
      },
      { bucket: `password-recovery:email:${digest(email)}`, ...LIMITS.requestPerEmail },
      { bucket: 'password-recovery:total', ...LIMITS.requestTotal, total: true },
    ]);
  }

  async deliver(email: string): Promise<void> {
    let userId: string | undefined;
    try {
      const link = await this.authAdmin.generateRecoveryLink(email);
      if (link.kind === 'absent') return;
      if (link.kind === 'unknown') {
        this.report('LINK_NOT_ISSUED');
        return;
      }
      userId = link.userId;
      if (link.disabled) return;
      const state = await this.readState(link.userId);
      if (state === 'none') return;
      const outcome =
        state === 'active'
          ? await this.mail.sendPasswordRecovery({ to: email, tokenHash: link.tokenHash })
          : await this.mail.sendPendingCredentialNotice({ to: email });
      if (outcome.kind === 'rejected') this.report('MAIL_REJECTED', link.userId);
      if (outcome.kind === 'unknown') this.report('MAIL_UNKNOWN', link.userId);
      if (outcome.kind === 'unavailable') this.report('MAIL_UNAVAILABLE', link.userId);
    } catch (error) {
      this.report('DELIVERY_FAILED', userId, error);
    }
  }

  async complete(secret: string, newPassword: string, clientAddress: string): Promise<void> {
    if (!this.authAdmin.isConfigured()) {
      throw new PasswordRecoveryError('SERVICE_UNAVAILABLE');
    }
    await this.consume([
      {
        bucket: `password-recovery:complete:${digest(clientAddress)}`,
        ...LIMITS.completionPerAddress,
      },
    ]);

    const verification = await this.authAdmin.verifyRecoveryToken(secret);
    if (verification.kind === 'invalid') throw new PasswordRecoveryError('LINK_INVALID');
    if (verification.kind === 'unknown') {
      throw new PasswordRecoveryError('SERVICE_UNAVAILABLE');
    }
    const { userId, accessToken } = verification;

    let state: RecoveryAccountState;
    try {
      state = await this.readState(userId);
    } catch (error) {
      await this.authAdmin.signOutLocal(accessToken);
      throw failure('PASSWORD_NOT_CHANGED', error);
    }
    if (state !== 'active') {
      await this.authAdmin.signOutLocal(accessToken);
      throw new PasswordRecoveryError('LINK_INVALID');
    }

    const outcome = await this.authAdmin.updateRecoveryPassword(accessToken, newPassword);
    if (outcome.kind === 'same_password' || outcome.kind === 'refused') {
      await this.authAdmin.signOutLocal(accessToken);
      throw new PasswordRecoveryError(
        outcome.kind === 'same_password' ? 'SAME_PASSWORD' : 'PASSWORD_NOT_CHANGED',
      );
    }

    const cutoffMoved = await this.moveCutoff(userId);
    const signOut = await this.authAdmin.signOutGlobal(accessToken);
    if (signOut.kind !== 'signed_out') this.report('SESSIONS_NOT_ENDED', userId);
    if (outcome.kind !== 'updated' || !cutoffMoved) {
      throw new PasswordRecoveryError('OUTCOME_UNKNOWN');
    }
  }

  private async readState(userId: string): Promise<RecoveryAccountState> {
    return this.database.withIdentity(userId, (tx) => readRecoveryAccountState(tx, userId));
  }

  private async moveCutoff(userId: string): Promise<boolean> {
    try {
      await this.database.withIdentityWrite(userId, async (tx) => {
        await tx.execute(
          sql`SELECT set_config('gymtrack.credential_recovery_self', ${userId}, true)`,
        );
        await tx.execute(sql`
          UPDATE private.credential_gates
          SET invalid_before = now()
          WHERE auth_user_id = ${userId}
            AND state = 'completed'
            AND invalid_before < now()
        `);
      });
      return true;
    } catch (error) {
      this.report('CUTOFF_NOT_MOVED', userId, error);
      return false;
    }
  }

  private async consume(quotas: readonly Quota[]): Promise<void> {
    const now = Date.now();
    const previousCleanupAtMs = this.lastCleanupAtMs;
    const cleanup = now - previousCleanupAtMs >= QUOTA_CLEANUP_INTERVAL_MS;
    if (cleanup) this.lastCleanupAtMs = now;
    try {
      await this.database.withAnonymousWrite(async (tx) => {
        if (cleanup) await cleanupExpiredDemoRequestQuotas(tx);
        for (const quota of quotas) {
          const outcome = await consumeDemoRequestQuota(
            tx,
            quota.bucket,
            quota.limit,
            quota.windowSeconds,
          );
          if (!outcome.allowed) {
            if (quota.total) this.report('TOTAL_LIMIT_REACHED');
            throw new PasswordRecoveryError('RATE_LIMITED');
          }
        }
      });
    } catch (error) {
      if (error instanceof PasswordRecoveryError) throw error;
      if (cleanup) this.lastCleanupAtMs = previousCleanupAtMs;
      throw failure('SERVICE_UNAVAILABLE', error);
    }
  }

  private report(failureCode: FailureCode, operationId?: string, source?: unknown): void {
    this.logger.error(`password recovery: ${failureCode}`);
    try {
      const classified =
        source === undefined ? undefined : classifyUnexpectedException(source);
      getActiveTelemetryRuntime()?.reportUnexpectedError({
        route: '/password-recovery',
        method: 'POST',
        status: failureCode === 'TOTAL_LIMIT_REACHED' ? 429 : 503,
        errorCategory: 'password_recovery',
        failureCode,
        ...(operationId ? { operationId } : {}),
        ...(classified ? { errorName: classified.errorName } : {}),
        ...(classified?.pgCode ? { pgCode: classified.pgCode } : {}),
      });
    } catch {}
  }
}
