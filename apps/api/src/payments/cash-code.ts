import { receiptSnapshotColumn, type ReceiptSnapshot } from './receipt-snapshot.js';
import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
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
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import { minorUnits } from './quote.js';
import type { PaidPrices, PriceChange } from './price-change.js';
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

export function cashPinRequiredColumn(organizationId: string) {
  return sql<boolean>`coalesce((
    SELECT cash_pin_required FROM app.organization_cash_settings WHERE organization_id = ${organizationId}
  ), false)`;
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
  priceChange?: PaidPrices;
  snapshot?: ReceiptSnapshot;
};

type PaymentPriceChange = PriceChange & { memberId: string; membershipId: string };

const changedPriceErrors = { denied: 'FORBIDDEN', conflict: 'BUSINESS_CONFLICT' } as const;

function priceText(minor: string): string {
  const digits = minor.padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

async function insertChangedPricePayment(tx: DatabaseTransaction, payment: {
  id: string; organizationId: string; periodId: string; siteId: string; actorId: string; originalMinor: string;
}, { price, reason, memberId, membershipId }: PaymentPriceChange): Promise<PaidPrices> {
  const { id, organizationId, periodId, siteId, actorId, originalMinor } = payment;
  const finalMinor = minorUnits(price).toString();
  const [row] = await runObservedDatabaseTransaction('payment_insert', () =>
    tx.execute<{ state: 'recorded' | keyof typeof changedPriceErrors }>(sql`
      SELECT private.record_changed_price_payment(
        ${organizationId}::uuid, ${id}::uuid, ${periodId}::uuid, ${siteId}::uuid,
        ${originalMinor}::bigint, ${finalMinor}::bigint, ${reason}::text
      ) AS state`));
  if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
  if (row.state !== 'recorded') throw new CustomerDomainError(changedPriceErrors[row.state]);
  await recordAuditEvent(tx, {
    actorAuthUserId: actorId,
    eventType: 'payment.price_changed',
    organizationId,
    resourceType: 'payment',
    resourceId: id,
    metadata: { amountMinor: finalMinor, membershipId, changes: { price: { from: priceText(originalMinor), to: price } } },
    history: { category: 'payment', siteId, memberId, personal: { reason } },
  });
  return { originalMinor, finalMinor };
}

export async function recordCashPayment(tx: DatabaseTransaction, organizationId: string, periodId: string,
  amountMinor: string, actorId: string, siteId: string,
  { id = randomUUID(), recordedAt = new Date(), priceChange }: {
    id?: string; recordedAt?: Date; priceChange?: PaymentPriceChange;
  } = {}): Promise<RecordedCashPayment> {
  const paidPrices = priceChange && await insertChangedPricePayment(
    tx, { id, organizationId, periodId, siteId, actorId, originalMinor: String(amountMinor) }, priceChange,
  );
  if (!paidPrices) {
    await runObservedDatabaseTransaction('payment_insert', () => tx.execute(sql`INSERT INTO app.payments
    (id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
    VALUES (${id},${organizationId},${periodId},${amountMinor},now(),${actorId},${siteId})`));
  }
  const [settled] = await runObservedDatabaseTransaction('settlement_insert', () => tx.execute<{ snapshot: ReceiptSnapshot | null }>(sql`INSERT INTO app.period_settlements
    (organization_id,membership_period_id,payment_id) VALUES (${organizationId},${periodId},${id})
    RETURNING ${receiptSnapshotColumn(organizationId,id)} AS snapshot`));
  return {
    id,
    amountMinor: paidPrices?.finalMinor ?? String(amountMinor),
    receivedAt: recordedAt,
    recordedAt,
    ...(paidPrices ? { priceChange: paidPrices } : {}),
    ...(settled?.snapshot ? { snapshot: settled.snapshot } : {}),
  };
}

type CashGateResult<G> = { applies: boolean; value?: G };
type CashGate<G> =
  | ((tx: DatabaseTransaction) => Promise<CashGateResult<G>>)
  | { withPolicy: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<CashGateResult<G> & { pinRequired: boolean }> };

async function evaluateCashGate<G>(tx: DatabaseTransaction, scope: CustomerScope, gate: CashGate<G>):
  Promise<CashGateResult<G> | undefined> {
  if (typeof gate !== 'function') {
    const evaluated = await runObservedDatabaseTransaction('cash_gate_selection', () => gate.withPolicy(tx, scope));
    return { applies: evaluated.pinRequired && evaluated.applies, value: evaluated.value };
  }
  if (!(await cashPinRequired(tx, scope.organizationId))) return undefined;
  return runObservedDatabaseTransaction('cash_gate_selection', () => gate(tx));
}

export async function withCashGate<T, G>(database: DatabaseService, user: AuthenticatedUser,
  operation: CustomerOperation,
  pin: () => string | null | undefined,
  gate: CashGate<G>,
  work: (tx: DatabaseTransaction, scope: CustomerScope, gateValue: G | undefined) => Promise<T>,
  validate?: () => void): Promise<T> {
  const result = await withCustomerWrite(database, user, operation, async (tx, scope) => {
    const code = pin();
    let gateValue: G | undefined;
    if (code !== undefined) {
      const evaluated = await evaluateCashGate(tx, scope, gate);
      gateValue = evaluated?.value;
      if (evaluated?.applies) {
        const error = await checkCashCode(tx, scope.organizationId, user.id, code);
        if (error) return { ok: false as const, error };
      }
    }
    return { ok: true as const, data: await work(tx, scope, gateValue) };
  }, validate);
  if (!result.ok) throw new CustomerDomainError(result.error);
  return result.data;
}
