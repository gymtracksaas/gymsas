import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { and, eq, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { membershipPlans } from '../database/schema/index.js';
import type { DatabaseService, DatabaseTransaction } from '../database/database.service.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import {
  withCustomerWrite,
  type CustomerOperation,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { runObservedDatabaseTransaction, runObservedInternalOperation } from '../telemetry/telemetry.database.js';

const derive = promisify(scrypt);

async function verifyPinDigest(pin: string, verifier: string): Promise<boolean> {
  return runObservedInternalOperation('cash_pin_verify', async () => {
    const [salt, stored] = verifier.split(':');
    const digest = await derive(pin, salt, 64) as Buffer;
    return timingSafeEqual(digest, Buffer.from(stored, 'hex'));
  });
}

export function cashPin(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9]{4}$/.test(value)) invalidRequest();
  return value;
}

export async function newVerifier(pin: string) {
  const salt = randomBytes(16).toString('hex');
  const digest = await derive(pin, salt, 64) as Buffer;
  return salt + ':' + digest.toString('hex');
}

async function cashPinRequired(tx: DatabaseTransaction, organizationId: string): Promise<boolean> {
  return runObservedDatabaseTransaction('cash_pin_policy', async () => {
    const [row] = await tx.execute<{ cashPinRequired: boolean }>(sql`
      SELECT cash_pin_required AS "cashPinRequired"
      FROM app.organization_cash_settings WHERE organization_id = ${organizationId}`);
    return row?.cashPinRequired === true;
  });
}

async function checkCashCode(tx: DatabaseTransaction, organizationId: string, actorId: string,
  pin: string | null):
  Promise<'CASH_CODE_REQUIRED' | 'CASH_CODE_LOCKED' | 'CASH_CODE_INVALID' | undefined> {
  const [row] = await runObservedDatabaseTransaction('cash_pin_lock', () =>
    tx.execute<{ verifier: string; blocked: boolean; dirty: boolean }>(sql`
      SELECT v.verifier, coalesce(p.blocked_until > clock_timestamp(), false) AS blocked,
        (p.failures <> 0 OR p.blocked_until IS NOT NULL) AS dirty
      FROM private.staff_cash_pin_verifiers v
      JOIN private.staff_cash_pins p
        ON p.organization_id = v.organization_id AND p.auth_user_id = v.auth_user_id
      WHERE v.organization_id = ${organizationId} AND v.auth_user_id = ${actorId}
      FOR UPDATE OF v, p`),
  );
  if (!row) return 'CASH_CODE_REQUIRED';
  if (pin === null) return 'CASH_CODE_REQUIRED';
  if (row.blocked) return 'CASH_CODE_LOCKED';
  if (!(await verifyPinDigest(pin, row.verifier))) {
    const [updated] = await tx.execute<{ locked: boolean }>(sql`
      UPDATE private.staff_cash_pins SET
        failures = CASE WHEN blocked_until IS NOT NULL THEN 1 ELSE failures + 1 END,
        blocked_until = CASE WHEN blocked_until IS NULL AND failures >= 4
          THEN clock_timestamp() + interval '15 minutes' ELSE NULL END
      WHERE organization_id = ${organizationId} AND auth_user_id = ${actorId}
      RETURNING blocked_until IS NOT NULL AS locked`);
    return updated.locked ? 'CASH_CODE_LOCKED' : 'CASH_CODE_INVALID';
  }
  if (!row.dirty) return undefined;
  await tx.execute(sql`UPDATE private.staff_cash_pins SET failures=0, blocked_until=NULL
    WHERE organization_id=${organizationId} AND auth_user_id=${actorId}
      AND (failures <> 0 OR blocked_until IS NOT NULL)`);
  return undefined;
}

export async function cashGatePlan(tx: DatabaseTransaction, organizationId: string, planId: string) {
  const [plan] = await tx
    .select()
    .from(membershipPlans)
    .where(and(eq(membershipPlans.organizationId, organizationId), eq(membershipPlans.id, planId)));
  return { applies: plan?.isActive === true && plan.price !== '0.00', value: plan ?? null };
}

export type RecordedCashPayment = {
  id: string;
  amountMinor: string;
  receivedAt: Date;
  recordedAt: Date;
};

export async function recordCashPayment(tx: DatabaseTransaction, organizationId: string, periodId: string,
  amountMinor: string, actorId: string, siteId: string): Promise<RecordedCashPayment> {
  const [payment] = await runObservedDatabaseTransaction('payment_insert', () => tx.execute<{
    id: string;
    amountMinor: string | bigint;
    receivedAt: Date | string;
    recordedAt: Date | string;
  }>(sql`INSERT INTO app.payments
    (organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
    VALUES (${organizationId},${periodId},${amountMinor},now(),${actorId},${siteId})
    RETURNING id, amount_minor AS "amountMinor", received_at AS "receivedAt", recorded_at AS "recordedAt"`));
  await runObservedDatabaseTransaction('settlement_insert', () => tx.execute(sql`INSERT INTO app.period_settlements
    (organization_id,membership_period_id,payment_id) VALUES (${organizationId},${periodId},${payment.id})`));
  return {
    id: payment.id,
    amountMinor: String(payment.amountMinor),
    receivedAt: payment.receivedAt instanceof Date ? payment.receivedAt : new Date(payment.receivedAt),
    recordedAt: payment.recordedAt instanceof Date ? payment.recordedAt : new Date(payment.recordedAt),
  };
}

export async function withCashGate<T, G>(database: DatabaseService, user: AuthenticatedUser,
  operation: CustomerOperation,
  pin: () => string | null | undefined,
  gate: (tx: DatabaseTransaction) => Promise<{ applies: boolean; value?: G }>,
  work: (tx: DatabaseTransaction, scope: CustomerScope, gateValue: G | undefined) => Promise<T>,
  validate?: () => void): Promise<T> {
  const result = await withCustomerWrite(database, user, operation, async (tx, scope) => {
    const code = pin();
    let gateValue: G | undefined;
    if (code !== undefined && await cashPinRequired(tx, scope.organizationId)) {
      const evaluated = await runObservedDatabaseTransaction('cash_gate_selection', () => gate(tx));
      gateValue = evaluated.value;
      if (evaluated.applies) {
        const error = await checkCashCode(tx, scope.organizationId, user.id, code);
        if (error) return { ok: false as const, error };
      }
    }
    return { ok: true as const, data: await work(tx, scope, gateValue) };
  }, validate);
  if (!result.ok) throw new CustomerDomainError(result.error);
  return result.data;
}
