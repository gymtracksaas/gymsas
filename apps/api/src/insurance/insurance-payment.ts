import { readReceiptSnapshot } from '../payments/receipt-snapshot.js';
import { randomUUID } from 'node:crypto';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { assertCustomerPermission, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import type { RbacRolloutState } from '../authorization/rbac-rollout.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { defaultInsuranceSettings, type InsuranceSettings } from '../gym-details/gym-details.validation.js';
import type { RecordedCashPayment } from '../payments/cash-code.js';
import type { PriceChange } from '../payments/price-change.js';
import { minorUnits } from '../payments/quote.js';
import type { PaidFee } from '../fees/fee-collection.js';
import { insuranceCollection, type InsuranceCollection } from './insurance-collection.js';

type Coverage = { startsOn: string; endsOn: string | null; cancelled: boolean };
type DecisionRow = { settings: InsuranceSettings | null; paidOn: string; coverage: Coverage[] };
type DueInsurance = Extract<InsuranceCollection, { status: 'due' }>;

type InsuranceDecisionInput = {
  memberId: string | SQLWrapper | null; siteId: string | SQLWrapper; membershipStartsOn: string | null;
};

export function insuranceDecisionColumn(organizationId: string | SQLWrapper, input: InsuranceDecisionInput): SQL<DecisionRow | null> {
  const { memberId, siteId, membershipStartsOn } = input;
  return sql<DecisionRow | null>`(
    SELECT jsonb_build_object('settings', CASE WHEN settings.organization_id IS NULL THEN NULL ELSE jsonb_build_object(
      'enabled', settings.enabled, 'kind', settings.kind, 'required', settings.required, 'priceMinor', settings.price_minor::text
    ) END, 'paidOn', clock.today::text, 'coverage', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('startsOn', covered.starts_on::text, 'endsOn', covered.ends_on::text, 'cancelled', false))
      FROM (
        (SELECT starts_on, ends_on FROM app.member_insurance_periods insurance
          WHERE insurance.organization_id = insurance_site.organization_id AND insurance.customer_id = ${memberId}::uuid
            AND insurance.cancelled_at IS NULL AND insurance.starts_on <= COALESCE(${membershipStartsOn}::date, clock.today)
          ORDER BY starts_on DESC, id DESC LIMIT 1)
        UNION ALL
        (SELECT starts_on, ends_on FROM app.member_insurance_periods insurance
          WHERE insurance.organization_id = insurance_site.organization_id AND insurance.customer_id = ${memberId}::uuid
            AND insurance.cancelled_at IS NULL AND insurance.starts_on > COALESCE(${membershipStartsOn}::date, clock.today)
          ORDER BY starts_on, id LIMIT 1)
      ) covered
    ), '[]'::jsonb))
    FROM app.sites insurance_site
    CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE insurance_site.timezone)::date AS today) clock
    LEFT JOIN app.organization_insurance_settings settings ON settings.organization_id = insurance_site.organization_id
    WHERE insurance_site.organization_id = ${organizationId}::uuid AND insurance_site.id = ${siteId}::uuid
  )`;
}

export function decideInsuranceCollection(row: DecisionRow | null, input: {
  membershipStartsOn: string | null; selected: boolean;
}): InsuranceCollection {
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  return insuranceCollection(row.settings ?? defaultInsuranceSettings, {
    paidOn: row.paidOn, membershipStartsOn: input.membershipStartsOn, coverage: row.coverage, selected: input.selected,
  });
}

export function requireInsuranceCollector(scope: CustomerScope, siteId: string, rollout: RbacRolloutState) {
  assertCustomerPermission(scope, { resource: 'memberships', permission: 'payments.collect', siteId }, true, rollout);
}

export type InsurancePayment = RecordedCashPayment & { insurance?: DueInsurance; fees?: PaidFee[]; membershipPaid: boolean };

export async function recordCollectedInsurance(tx: DatabaseTransaction, scope: CustomerScope, input: {
  memberId: string; siteId: string; periodId: string | null; membershipId: string | null;
  membershipMinor: string; payMembership: boolean; insurance: DueInsurance | null; fees?: PaidFee[]; mode?: 'membership' | 'debt' | 'standalone';
  actorId: string; priceChange?: PriceChange | undefined;
}): Promise<InsurancePayment> {
  const { memberId, membershipId, siteId, periodId, membershipMinor, payMembership, insurance, actorId, priceChange, fees = [], mode = 'membership' } = input;
  const id = randomUUID();
  const changedMinor = priceChange ? minorUnits(priceChange.price).toString() : null;
  const termArgs = sql`${scope.organizationId}::uuid, ${memberId}::uuid, ${siteId}::uuid, ${id}::uuid,
      ${periodId}::uuid, ${payMembership}::boolean, ${insurance?.kind ?? null}::text, ${insurance?.priceMinor ?? null}::bigint,
      ${insurance?.startsOn ?? null}::date, ${insurance?.endsOn ?? null}::date, ${changedMinor}::bigint, ${priceChange?.reason ?? null}::text`;
  const collect = fees.length
    ? sql`private.record_fee_collection(${termArgs}, ${JSON.stringify(fees)}::jsonb,${mode}::text)`
    : sql`private.record_insurance_collection(${termArgs})`;
  const [result] = await tx.execute<{ state: 'recorded' | 'denied' | 'conflict'; recordedAt: string | Date }>(sql`
    SELECT ${collect} AS state, now() AS "recordedAt"`);
  if (result?.state !== 'recorded') {
    throw new CustomerDomainError(result?.state === 'denied' ? 'FORBIDDEN' : result?.state === 'conflict' ? 'BUSINESS_CONFLICT' : 'INTERNAL_ERROR');
  }
  if (priceChange && changedMinor !== null) {
    await recordAuditEvent(tx, {
      actorAuthUserId: actorId, organizationId: scope.organizationId, eventType: 'payment.price_changed',
      resourceType: 'payment', resourceId: id,
      metadata: { amountMinor: changedMinor, membershipId, changes: {
        price: { from: `${BigInt(membershipMinor) / 100n}.${(BigInt(membershipMinor) % 100n).toString().padStart(2, '0')}`, to: priceChange.price },
      } },
      history: { category: 'payment', siteId, memberId, personal: { reason: priceChange.reason } },
    });
  }
  const snapshot = await readReceiptSnapshot(tx, scope.organizationId, id);
  const recorded = result.recordedAt instanceof Date ? result.recordedAt : new Date(result.recordedAt);
  return {
    id, receivedAt: recorded, recordedAt: recorded, ...(snapshot ? { snapshot } : {}), ...(insurance ? { insurance } : {}), ...(fees.length ? { fees } : {}), membershipPaid: payMembership,
    amountMinor: (BigInt(insurance?.priceMinor ?? '0') + fees.reduce((sum, fee) => sum + BigInt(fee.amountMinor), 0n) + (payMembership ? BigInt(changedMinor ?? membershipMinor) : 0n)).toString(),
    ...(changedMinor === null ? {} : { priceChange: { originalMinor: membershipMinor, finalMinor: changedMinor } }),
  };
}
