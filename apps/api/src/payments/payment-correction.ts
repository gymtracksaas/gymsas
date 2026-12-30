import { sql } from 'drizzle-orm';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import type { CustomerScope } from '../customer-domain/scope/customer-scope.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { membershipEndDate } from '../memberships/membership-creation.js';

const CHOICE_LIMIT = 200;

type CorrectionTerms = {
  planId: string;
  planName: string;
  startDate: string;
  endDate: string;
  priceMinor: string;
};
type CorrectionPlan = { id: string; name: string; price: string; months: number };
type CashPerson = { staffMembershipId: string; name: string | null; role: 'owner' | 'manager' | null; self: boolean };
type ReplacementOption = {
  terms: 'same' | 'new';
  blocked: 'paid_again' | 'member_inactive' | 'has_amount' | 'dates_changed' | 'return_first' | null;
  plans: CorrectionPlan[];
};

export type PaymentCorrection = {
  effect: 'membership_cancelled' | 'period_cancelled' | 'unpaid_again' | null;
  terms: CorrectionTerms | null;
  replacement: ReplacementOption | null;
  people: CashPerson[];
};

type CorrectionSource = {
  id: string;
  membershipPeriodId: string | null;
  insuranceAmountMinor?: string;
  fees?: readonly unknown[];
  collectedSiteId: string;
  reversal: object | null;
  replacedByPaymentId: string | null;
  cashReturn: { heldMinor: string; dueMinor: string } | null;
};

type CorrectionRow = Omit<PaymentCorrection, 'replacement'> & {
  replacementTerms: ReplacementOption['terms'] | null;
  blocked: 'paid_again' | 'member_inactive' | 'has_amount' | null;
  replacementSiteId: string | null;
  keptMembership: { startDate: string; endDate: string; months: number } | null;
  plans: CorrectionPlan[];
};

export async function readCorrection(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  actorAuthUserId: string,
  payment: CorrectionSource,
): Promise<PaymentCorrection> {
  const { organizationId } = scope;
  const replaceable = !payment.insuranceAmountMinor && !payment.fees?.length && payment.reversal !== null && payment.replacedByPaymentId === null && payment.membershipPeriodId !== null;
  const [row] = await tx.execute<CorrectionRow>(sql`
    WITH target AS (
      SELECT period.id, period.site_id, period.status, period.starts_on, period.ends_on_exclusive, period.price_minor,
        membership.id AS membership_id, membership.status AS membership_status, membership.membership_plan_id,
        membership.start_date, membership.end_date, membership.interval_months, plan.name AS plan_name, member.site_id AS member_site_id,
        member.archived_at IS NULL AND member.status = 'active' AS member_active,
        CASE
          WHEN reversal.id IS NOT NULL THEN CASE
            WHEN period.status <> 'cancelled' OR period.cancelled_at IS DISTINCT FROM reversal.reversed_at THEN 'unpaid_again'
            WHEN membership.status = 'cancelled' THEN 'membership_cancelled'
            ELSE 'period_cancelled' END
          WHEN period.origin <> 'collected' OR EXISTS (
            SELECT 1 FROM app.payments AS earlier
            WHERE earlier.organization_id = payment.organization_id AND earlier.membership_period_id = period.id
              AND (earlier.recorded_at, earlier.id) < (payment.recorded_at, payment.id)
          ) THEN 'unpaid_again'
          WHEN membership.created_at = period.created_at AND NOT EXISTS (
            SELECT 1 FROM app.membership_periods AS other
            WHERE other.organization_id = period.organization_id AND other.membership_id = membership.id
              AND other.id <> period.id AND other.status <> 'cancelled'
          ) THEN 'membership_cancelled'
          ELSE 'period_cancelled' END AS effect,
        CASE WHEN period.status = 'cancelled' AND membership.status = 'cancelled' THEN 'new' ELSE 'same' END AS replacement_terms
      FROM app.payments AS payment
      JOIN app.membership_periods AS period
        ON period.organization_id = payment.organization_id AND period.id = payment.membership_period_id
      JOIN app.memberships AS membership
        ON membership.organization_id = period.organization_id AND membership.id = period.membership_id
      JOIN app.membership_plans AS plan
        ON plan.organization_id = membership.organization_id AND plan.id = membership.membership_plan_id
      JOIN app.customers AS member
        ON member.organization_id = period.organization_id AND member.id = period.customer_id
      LEFT JOIN app.payment_reversals AS reversal
        ON reversal.organization_id = payment.organization_id AND reversal.payment_id = payment.id
      WHERE payment.organization_id = ${organizationId}::uuid AND payment.id = ${payment.id}::uuid
    )
    SELECT target.effect,
      CASE WHEN target.id IS NOT NULL THEN jsonb_build_object(
        'planId', target.membership_plan_id,
        'planName', target.plan_name,
        'startDate', target.starts_on,
        'endDate', target.ends_on_exclusive - 1,
        'priceMinor', target.price_minor::text
      ) END AS terms,
      target.replacement_terms AS "replacementTerms",
      CASE WHEN target.replacement_terms = 'new' THEN target.member_site_id ELSE target.site_id END AS "replacementSiteId",
      CASE
        WHEN target.status <> 'cancelled' AND EXISTS (
          SELECT 1 FROM app.period_settlements AS settlement
          WHERE settlement.organization_id = ${organizationId}::uuid AND settlement.membership_period_id = target.id
        ) THEN 'paid_again'
        WHEN target.status = 'cancelled' AND NOT target.member_active THEN 'member_inactive'
        WHEN target.status = 'cancelled' AND target.membership_status <> 'cancelled' AND EXISTS (
          SELECT 1 FROM app.membership_periods AS other
          WHERE other.organization_id = ${organizationId}::uuid AND other.membership_id = target.membership_id
            AND other.status <> 'cancelled'
        ) THEN 'has_amount'
      END AS blocked,
      CASE WHEN target.status = 'cancelled' AND target.membership_status <> 'cancelled' THEN jsonb_build_object(
        'startDate', target.start_date, 'endDate', target.end_date, 'months', target.interval_months
      ) END AS "keptMembership",
      CASE WHEN ${replaceable}::boolean AND target.replacement_terms = 'new' THEN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', choice.id, 'name', choice.name, 'price', choice.price::text, 'months', choice.duration_months)
          ORDER BY choice.name, choice.id)
        FROM (
          SELECT plan.id, plan.name, plan.price, plan.duration_months FROM app.membership_plans AS plan
          WHERE plan.organization_id = ${organizationId}::uuid AND plan.is_active AND plan.price > 0
          ORDER BY plan.name, plan.id LIMIT ${CHOICE_LIMIT}
        ) AS choice
      ), '[]'::jsonb) ELSE '[]'::jsonb END AS plans,
      CASE WHEN ${payment.cashReturn !== null && payment.cashReturn.dueMinor !== '0'}::boolean THEN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('staffMembershipId', person.id, 'name', person.display_name, 'role', person.role, 'self', person.self)
          ORDER BY person.self DESC, person.display_name, person.id)
        FROM (
          SELECT staff.id, staff.display_name, staff.role, staff.auth_user_id = ${actorAuthUserId}::uuid AS self
          FROM app.staff_memberships AS staff
          WHERE staff.organization_id = ${organizationId}::uuid AND staff.revoked_at IS NULL
            AND (staff.role = 'owner' OR EXISTS (
              SELECT 1 FROM app.site_assignments AS assignment
              WHERE assignment.organization_id = staff.organization_id AND assignment.staff_membership_id = staff.id
                AND assignment.site_id = ${payment.collectedSiteId}::uuid AND assignment.revoked_at IS NULL
            ))
          ORDER BY self DESC, staff.display_name, staff.id LIMIT ${CHOICE_LIMIT}
        ) AS person
      ), '[]'::jsonb) ELSE '[]'::jsonb END AS people
    FROM (SELECT 1) AS always
    LEFT JOIN target ON true
  `);
  if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
  const { effect, terms, replacementTerms, replacementSiteId, blocked, keptMembership, plans, people } = row;
  if (!replaceable || replacementTerms === null) return { effect, terms, replacement: null, people };
  const datesChanged = keptMembership !== null
    && keptMembership.endDate !== membershipEndDate(keptMembership.startDate, keptMembership.months);
  const heldElsewhere = payment.cashReturn?.heldMinor !== '0' && replacementSiteId !== payment.collectedSiteId;
  return {
    effect,
    terms,
    replacement: {
      terms: replacementTerms,
      blocked: blocked ?? (datesChanged ? 'dates_changed' : heldElsewhere ? 'return_first' : null),
      plans,
    },
    people,
  };
}
