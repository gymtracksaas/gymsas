import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import type { PermissionKey } from '../authorization/permission-catalog.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import { historyChanges } from '../admin-provisioning/history-changes.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import {
  deferredInput,
  withCustomerRead,
  withCustomerWrite,
  type CustomerOperation,
  type CustomerPermissionCoGrant,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { uuid, trimmedText } from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { cashPin, newVerifier, recordCashPayment, withCashGate } from './cash-code.js';
import { readPayment, readPeriod } from './financial-read.service.js';
import { recordCommand, recordCommands, replay, type CommandIdentity } from './idempotency.js';
import { idempotencyKey, moneyMinor } from './validation.js';
import { conflict } from './calendar.js';

function ownerScope(organizationHeader: unknown) {
  return { organizationHeader, resource: 'membership-deadlines' as const };
}

const collectCoGrants: readonly CustomerPermissionCoGrant[] = [
  { resource: 'memberships', permission: 'periods.read' },
  { resource: 'memberships', permission: 'memberships.read' },
  { resource: 'members', permission: 'members.read' },
];

function collectScope(organizationHeader: unknown): CustomerOperation & { permission: PermissionKey } {
  return {
    organizationHeader,
    resource: 'memberships',
    permission: 'payments.collect',
    alsoRequireAcross: collectCoGrants,
  };
}

@Injectable()
export class CashCommandService {
  constructor(
    private readonly database: DatabaseService,
    private readonly config: ConfigService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  async configure(user: AuthenticatedUser, organizationHeader: unknown, input: unknown) {
    const deferred = deferredInput(() => {
      const body = bodyRecord(input, ['pin', 'password']);
      const pin = cashPin(body.pin);
      if (typeof body.password !== 'string' || !body.password.length || body.password.length > 1024) invalidRequest();
      return { pin, password: body.password };
    });
    await withCustomerRead(
      this.database,
      user,
      { ...collectScope(organizationHeader), rbacRollout: this.rbacRollout },
      async () => undefined,
      deferred.validate,
    );
    const { pin, password } = deferred.value();
    if (!user.email) throw new CustomerDomainError('REAUTH_REQUIRED');
    const provider = this.config.getOrThrow<string>('SUPABASE_URL');
    const endpoint = new URL('/auth/v1/token?grant_type=password', provider);
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
      headers: { apikey: this.config.getOrThrow<string>('SUPABASE_PUBLISHABLE_KEY'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password }),
    }).catch(() => { throw new CustomerDomainError('SERVICE_UNAVAILABLE'); });
    if (response.status === 400 || response.status === 401 || response.status === 403) throw new CustomerDomainError('REAUTH_REQUIRED');
    if (!response.ok) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    const result: unknown = await response.json().catch(() => {
      throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    });
    if (
      !result || typeof result !== 'object' || Array.isArray(result) || !('user' in result) ||
      !result.user || typeof result.user !== 'object' || Array.isArray(result.user) ||
      !('id' in result.user) || typeof result.user.id !== 'string' || result.user.id !== user.id
    ) {
      throw new CustomerDomainError('REAUTH_REQUIRED');
    }
    const verifier = await newVerifier(pin);
    return withCustomerWrite(this.database, user, { ...collectScope(organizationHeader), rbacRollout: this.rbacRollout }, async (tx, scope) => {
      await tx.execute(sql`INSERT INTO private.staff_cash_pins (organization_id, auth_user_id)
        VALUES (${scope.organizationId}, ${user.id})
        ON CONFLICT (organization_id, auth_user_id) DO UPDATE SET failures=0, blocked_until=NULL`);
      await tx.execute(sql`INSERT INTO private.staff_cash_pin_verifiers (organization_id, auth_user_id, verifier)
        VALUES (${scope.organizationId}, ${user.id}, ${verifier})
        ON CONFLICT (organization_id, auth_user_id) DO UPDATE SET verifier=excluded.verifier`);
      return { configured: true };
    }, deferred.validate);
  }

  async setPolicy(user: AuthenticatedUser, organizationHeader: unknown, input: unknown) {
    const deferred = deferredInput(() => {
      const body = bodyRecord(input, ['cashPinRequired']);
      if (typeof body.cashPinRequired !== 'boolean') invalidRequest();
      return { cashPinRequired: body.cashPinRequired };
    });
    return this.authorize(user, ownerScope(organizationHeader), async (tx, scope) => {
      const { cashPinRequired } = deferred.value();
      const [saved] = await tx.execute<{ previouslyRequired: boolean }>(sql`
        INSERT INTO app.organization_cash_settings (organization_id, cash_pin_required, updated_by_auth_user_id)
        VALUES (${scope.organizationId}, ${cashPinRequired}, ${user.id})
        ON CONFLICT (organization_id) DO UPDATE SET
          cash_pin_required = excluded.cash_pin_required,
          updated_at = now(),
          updated_by_auth_user_id = excluded.updated_by_auth_user_id
        RETURNING COALESCE((
          SELECT previous.cash_pin_required FROM app.organization_cash_settings AS previous
          WHERE previous.organization_id = ${scope.organizationId}
        ), false) AS "previouslyRequired"
      `);
      if (!saved) throw new CustomerDomainError('INTERNAL_ERROR');
      if (saved.previouslyRequired !== cashPinRequired) {
        await recordAuditEvent(tx, {
          actorAuthUserId: user.id,
          eventType: 'settings.cash_pin_policy_updated',
          organizationId: scope.organizationId,
          resourceType: 'cash_settings',
          resourceId: scope.organizationId,
          metadata: { changes: historyChanges({ cashPinRequired: saved.previouslyRequired }, { cashPinRequired }) },
          history: { category: 'settings' },
        });
      }
      return { cashPinRequired };
    }, undefined, deferred.validate);
  }

  collect(user: AuthenticatedUser, organizationHeader: unknown, rawKey: unknown, input: unknown) {
    const deferred = deferredInput(() => {
      const body = bodyRecord(input, ['pin', 'periodId', 'amountMinor']);
      return {
        key: idempotencyKey(rawKey),
        payload: { periodId: uuid(body.periodId), amountMinor: moneyMinor(body.amountMinor) },
        pin: body.pin === undefined ? null : cashPin(body.pin),
      };
    });
    return this.authorize(user, { ...collectScope(organizationHeader), rbacRollout: this.rbacRollout }, async (tx, scope) => {
      const { key, payload } = deferred.value();
      const cmd: CommandIdentity = { organizationId: scope.organizationId, actorAuthUserId: user.id, key, operation: 'payment.record' };
      const previous = await replay(tx, cmd, payload);
      if (previous.resourceId) return readPayment(tx, scope, previous.resourceId);
      const period = await readPeriod(tx, scope, payload.periodId);
      if (!['overdue', 'unpaid'].includes(period.state) || period.priceMinor !== payload.amountMinor) conflict();
      const payment = await recordCashPayment(tx, scope.organizationId, period.id, period.priceMinor, user.id, period.siteId);
      await recordCommand(tx, cmd, previous.hash, 'payment', payment.id);
      return readPayment(tx, scope, payment.id);
    }, () => deferred.value().pin, deferred.validate);
  }

  correct(user: AuthenticatedUser, organizationHeader: unknown, rawKey: unknown, rawId: unknown, input: unknown) {
    const deferred = deferredInput(() => {
      const id = uuid(rawId);
      const body = bodyRecord(input, ['pin', 'reason']);
      return {
        id,
        key: idempotencyKey(rawKey),
        payload: { paymentId: id, reason: trimmedText(body.reason, 500) },
        pin: body.pin === undefined ? null : cashPin(body.pin),
      };
    });
    return this.authorize(user, ownerScope(organizationHeader), async (tx, scope) => {
      const { id, key, payload } = deferred.value();
      const cmd = { organizationId: scope.organizationId, actorAuthUserId: user.id, key, operation: 'payment.reverse' };
      const previous = await replay(tx, cmd, payload);
      const receipt = await readPayment(tx, scope, id);
      if (previous.resourceId) return receipt;
      if (receipt.reversal) conflict();
      if (receipt.memberId === null) throw new CustomerDomainError('NOT_FOUND');
      await tx.execute(sql`INSERT INTO app.payment_reversals (organization_id,payment_id,reversed_by_auth_user_id,reason)
        VALUES (${scope.organizationId},${id},${user.id},${payload.reason})`);
      await recordCommands(tx, [{
        command: cmd,
        hash: previous.hash,
        resourceType: 'payment',
        resourceId: id,
        metadata: { amountMinor: receipt.amountMinor, membershipId: receipt.membershipId },
        history: {
          category: 'payment',
          siteId: receipt.collectedSiteId,
          memberId: receipt.memberId,
          personal: { reason: payload.reason },
        },
      }]);
      return readPayment(tx, scope, id);
    }, () => deferred.value().pin, deferred.validate);
  }

  private authorize<T>(user: AuthenticatedUser, operation: CustomerOperation,
    work: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<T>,
    pin?: () => string | null | undefined, validate?: () => void) {
    return withCashGate(this.database, user, operation, pin ?? (() => undefined),
      async () => ({ applies: true }), work, validate);
  }
}
