import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import type { PermissionKey } from '../authorization/permission-catalog.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import {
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
import { recordCommand, replay, type CommandIdentity } from './idempotency.js';
import { moneyMinor } from './validation.js';
import { conflict } from './calendar.js';

function ownerScope(organizationId: string) {
  return { organizationHeader: organizationId, resource: 'membership-deadlines' as const };
}

const collectCoGrants: readonly CustomerPermissionCoGrant[] = [
  { resource: 'memberships', permission: 'periods.read' },
  { resource: 'memberships', permission: 'memberships.read' },
  { resource: 'members', permission: 'members.read' },
];

function collectScope(organizationId: string): CustomerOperation & { permission: PermissionKey } {
  return {
    organizationHeader: organizationId,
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

  async configure(user: AuthenticatedUser, org: string, input: unknown) {
    const body = bodyRecord(input, ['pin', 'password']);
    const pin = cashPin(body.pin);
    if (typeof body.password !== 'string' || !body.password.length || body.password.length > 1024) invalidRequest();
    await withCustomerRead(this.database, user, { ...collectScope(org), rbacRollout: this.rbacRollout }, async () => undefined);
    if (!user.email) throw new CustomerDomainError('REAUTH_REQUIRED');
    const provider = this.config.getOrThrow<string>('SUPABASE_URL');
    const endpoint = new URL('/auth/v1/token?grant_type=password', provider);
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
      headers: { apikey: this.config.getOrThrow<string>('SUPABASE_PUBLISHABLE_KEY'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: body.password }),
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
    return withCustomerWrite(this.database, user, { ...collectScope(org), rbacRollout: this.rbacRollout }, async tx => {
      await tx.execute(sql`INSERT INTO private.staff_cash_pins (organization_id, auth_user_id)
        VALUES (${org}, ${user.id})
        ON CONFLICT (organization_id, auth_user_id) DO UPDATE SET failures=0, blocked_until=NULL`);
      await tx.execute(sql`INSERT INTO private.staff_cash_pin_verifiers (organization_id, auth_user_id, verifier)
        VALUES (${org}, ${user.id}, ${verifier})
        ON CONFLICT (organization_id, auth_user_id) DO UPDATE SET verifier=excluded.verifier`);
      return { configured: true };
    });
  }

  async setPolicy(user: AuthenticatedUser, org: string, input: unknown) {
    const body = bodyRecord(input, ['cashPinRequired']);
    if (typeof body.cashPinRequired !== 'boolean') invalidRequest();
    const cashPinRequired = body.cashPinRequired;
    return this.authorize(user, org, ownerScope(org), async tx => {
      const [row] = await tx.execute<{ cashPinRequired: boolean }>(sql`
        INSERT INTO app.organization_cash_settings (organization_id, cash_pin_required, updated_by_auth_user_id)
        VALUES (${org}, ${cashPinRequired}, ${user.id})
        ON CONFLICT (organization_id) DO UPDATE SET
          cash_pin_required = excluded.cash_pin_required,
          updated_at = now(),
          updated_by_auth_user_id = excluded.updated_by_auth_user_id
        RETURNING cash_pin_required AS "cashPinRequired"`);
      return { cashPinRequired: row?.cashPinRequired === true };
    });
  }

  collect(user: AuthenticatedUser, org: string, key: string, input: unknown) {
    const body = bodyRecord(input, ['pin', 'periodId', 'amountMinor']);
    const payload = { periodId: uuid(body.periodId), amountMinor: moneyMinor(body.amountMinor) };
    const pin = body.pin === undefined ? null : cashPin(body.pin);
    return this.authorize(user, org, { ...collectScope(org), rbacRollout: this.rbacRollout }, async (tx, scope) => {
      const cmd: CommandIdentity = { organizationId: org, actorAuthUserId: user.id, key, operation: 'payment.record' };
      const previous = await replay(tx, cmd, payload);
      if (previous.resourceId) return readPayment(tx, scope, previous.resourceId);
      const period = await readPeriod(tx, scope, payload.periodId);
      if (!['overdue', 'unpaid'].includes(period.state) || period.priceMinor !== payload.amountMinor) conflict();
      const paymentId = await recordCashPayment(tx, org, period.id, period.priceMinor, user.id, period.siteId);
      await recordCommand(tx, cmd, previous.hash, 'payment', paymentId);
      return readPayment(tx, scope, paymentId);
    }, pin);
  }

  correct(user: AuthenticatedUser, org: string, key: string, id: string, input: unknown) {
    const body = bodyRecord(input, ['pin', 'reason']);
    const payload = { paymentId: id, reason: trimmedText(body.reason, 500) };
    const pin = body.pin === undefined ? null : cashPin(body.pin);
    return this.authorize(user, org, ownerScope(org), async (tx, scope) => {
      const cmd = { organizationId: org, actorAuthUserId: user.id, key, operation: 'payment.reverse' };
      const previous = await replay(tx, cmd, payload);
      const receipt = await readPayment(tx, scope, id);
      if (previous.resourceId) return receipt;
      if (receipt.reversal) conflict();
      await tx.execute(sql`INSERT INTO app.payment_reversals (organization_id,payment_id,reversed_by_auth_user_id,reason)
        VALUES (${org},${id},${user.id},${payload.reason})`);
      await recordCommand(tx, cmd, previous.hash, 'payment', id);
      return readPayment(tx, scope, id);
    }, pin);
  }

  private authorize<T>(user: AuthenticatedUser, org: string, operation: CustomerOperation,
    work: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<T>, pin?: string | null) {
    return withCashGate(this.database, user, org, operation, pin, async () => ({ applies: true }), work);
  }
}
