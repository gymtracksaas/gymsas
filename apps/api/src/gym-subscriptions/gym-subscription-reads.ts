import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';

const LISTED_SUBSCRIPTIONS = 50;
const LISTED_PAYMENTS = 100;
const LISTED_EXTENSIONS = 100;

export type GymtrackPlan = {
  id: string;
  name: string;
  priceMinor: number;
  durationMonths: number;
  memberLimit: number;
  active: boolean;
};

export type GymSubscriptionState = 'trial' | 'active' | 'ending_soon' | 'expired' | 'scheduled';

type SubscriptionDates = { startsAt: string; endsAt: string | null };

export type CurrentGymSubscription = SubscriptionDates & {
  id: string;
  planName: string;
  state: GymSubscriptionState;
  trial: boolean;
  memberLimit: number | null;
};

export type GymSubscription = SubscriptionDates & {
  id: string;
  planName: string;
  priceMinor: number | null;
  durationMonths: number | null;
  memberLimit: number | null;
  trial: boolean;
  cancelledAt: string | null;
};

export type GymSubscriptionPayment = {
  id: string;
  subscriptionId: string;
  amountMinor: number;
  paidOn: string;
  methodNote: string;
  periodStartsOn: string;
  newEndsOn: string;
  durationMonths: number;
  durationDays: number;
  startedFrom: 'previous_end' | 'payment_date';
  recordedByLabel: string;
  recordedAt: string;
  cancelledAt: string | null;
  cancelledByLabel: string | null;
  cancellationReason: string | null;
};

export type GymSubscriptionExtension = {
  trialPrevious: string | null;
  trialDeadline: string | null;
  id: string;
  subscriptionId: string;
  days: number;
  reason: string;
  createdByLabel: string;
  createdAt: string;
};

export type GymSubscriptionSection = {
  current: CurrentGymSubscription | null;
  items: GymSubscription[];
  plans: GymtrackPlan[];
  payments: GymSubscriptionPayment[];
  extensions: GymSubscriptionExtension[];
  memberCount: number;
  lastActivityAt: string | null;
};

export type AdminWhatsappTarget = {
  organizationId: string;
  organizationName: string;
  ownerName: string | null;
  phone: string | null;
  timezone: string;
  planName: string | null;
  subscriptionState: GymSubscriptionState | null;
  endsAt: string | null;
};

const instant = (value: string) => new Date(value).toISOString();
const optionalInstant = (value: string | null | undefined) => value == null ? null : instant(value);

function dated<T extends SubscriptionDates>(value: T): T {
  return { ...value, startsAt: instant(value.startsAt), endsAt: optionalInstant(value.endsAt) };
}

export async function gymSubscriptionSection(
  tx: DatabaseTransaction,
  organizationId: string,
): Promise<GymSubscriptionSection> {
  const [row] = await tx.execute<GymSubscriptionSection>(sql`
    SELECT
      (SELECT jsonb_build_object(
          'id', c.subscription_id, 'planName', c.plan_name, 'state', c.state, 'trial', c.is_trial,
          'memberLimit', c.member_limit, 'startsAt', c.starts_at, 'endsAt', c.ends_at)
        FROM private.gym_subscription(${organizationId}::uuid) AS c) AS current,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id', s.id, 'planName', s.plan_name, 'priceMinor', s.price_minor, 'durationMonths', s.duration_months,
          'memberLimit', s.member_limit, 'trial', s.is_trial, 'startsAt', s.starts_at, 'endsAt', s.ends_at,
          'cancelledAt', s.cancelled_at) ORDER BY s.starts_at DESC, s.id)
        FROM (SELECT id, plan_name, price_minor, duration_months, member_limit, is_trial, starts_at, ends_at, cancelled_at
          FROM app.gym_subscriptions WHERE organization_id = ${organizationId}::uuid
          ORDER BY starts_at DESC, id LIMIT ${LISTED_SUBSCRIPTIONS}) AS s), '[]'::jsonb) AS items,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id', p.id, 'name', p.name, 'priceMinor', p.price_minor, 'durationMonths', p.duration_months,
          'memberLimit', p.member_limit, 'active', p.is_active) ORDER BY lower(p.name))
        FROM private.gymtrack_plans AS p WHERE p.is_active), '[]'::jsonb) AS plans,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id', gp.id, 'subscriptionId', gp.subscription_id, 'amountMinor', gp.amount_minor,
          'paidOn', to_char(gp.paid_on, 'YYYY-MM-DD'), 'methodNote', gp.method_note,
          'periodStartsOn', to_char(gp.period_starts_on, 'YYYY-MM-DD'),
          'newEndsOn', to_char(gp.new_ends_on, 'YYYY-MM-DD'),
          'durationMonths', gp.duration_months, 'durationDays', gp.duration_days,
          'startedFrom', gp.started_from, 'recordedByLabel', gp.recorded_by_label,
          'recordedAt', gp.recorded_at, 'cancelledAt', gp.cancelled_at,
          'cancelledByLabel', gp.cancelled_by_label, 'cancellationReason', gp.cancellation_reason)
          ORDER BY gp.recorded_at DESC, gp.id DESC)
        FROM (SELECT id, subscription_id, amount_minor, paid_on, method_note, period_starts_on, new_ends_on,
          duration_months, duration_days, started_from, recorded_by_label, recorded_at,
          cancelled_at, cancelled_by_label, cancellation_reason
          FROM private.gym_subscription_payments WHERE organization_id = ${organizationId}::uuid
          ORDER BY recorded_at DESC, id DESC LIMIT ${LISTED_PAYMENTS}) AS gp), '[]'::jsonb) AS payments,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id', ge.id, 'subscriptionId', ge.subscription_id, 'days', ge.days, 'reason', ge.reason,
          'trialPrevious', ge.trial_previous, 'trialDeadline', ge.trial_deadline,
          'createdByLabel', ge.created_by_label, 'createdAt', ge.created_at)
          ORDER BY ge.created_at DESC, ge.id DESC)
        FROM (SELECT id, subscription_id, days, reason, trial_previous, trial_deadline, created_by_label, created_at
          FROM private.gym_subscription_extensions WHERE organization_id = ${organizationId}::uuid
          ORDER BY created_at DESC, id DESC LIMIT ${LISTED_EXTENSIONS}) AS ge), '[]'::jsonb) AS extensions,
      COALESCE(m.member_count, 0)::int AS "memberCount",
      m.last_activity_at::text AS "lastActivityAt"
    FROM (SELECT 1) AS anchor
    LEFT JOIN LATERAL private.admin_organization_usage_metrics(ARRAY[${organizationId}::uuid]) AS m ON true
  `);
  if (!row) throw new Error('Missing gym subscription section');
  return {
    current: row.current && dated(row.current),
    items: row.items.map((item) => ({ ...dated(item), cancelledAt: optionalInstant(item.cancelledAt) })),
    plans: row.plans,
    payments: (row.payments ?? []).map((payment) => ({
      ...payment,
      amountMinor: Number(payment.amountMinor),
      recordedAt: instant(payment.recordedAt),
      cancelledAt: optionalInstant(payment.cancelledAt),
    })),
    extensions: (row.extensions ?? []).map((ext) => ({
      ...ext,
      days: Number(ext.days),
      trialPrevious: optionalInstant(ext.trialPrevious),
      trialDeadline: optionalInstant(ext.trialDeadline),
      createdAt: instant(ext.createdAt),
    })),
    memberCount: Number(row.memberCount ?? 0),
    lastActivityAt: optionalInstant(row.lastActivityAt),
  };
}

export async function adminWhatsappTarget(
  tx: DatabaseTransaction,
  organizationId: string,
): Promise<AdminWhatsappTarget | null> {
  await tx.execute(
    sql`SELECT set_config('gymtrack.admin_active_owner_organization_id', ${organizationId}, true)`,
  );
  const [row] = await tx.execute<{
    organizationId: string;
    organizationName: string;
    ownerName: string | null;
    phone: string | null;
    timezone: string;
    planName: string | null;
    subscriptionState: GymSubscriptionState | null;
    endsAt: string | null;
  }>(sql`
    SELECT
      o.id AS "organizationId",
      o.name AS "organizationName",
      (SELECT m.display_name
        FROM app.staff_memberships AS m
        WHERE m.organization_id = o.id
          AND m.role = 'owner'
          AND m.revoked_at IS NULL
        ORDER BY m.created_at ASC, m.id ASC
        LIMIT 1) AS "ownerName",
      o.phone AS phone,
      o.timezone AS timezone,
      sub.plan_name AS "planName",
      sub.state AS "subscriptionState",
      sub.ends_at::text AS "endsAt"
    FROM app.organizations AS o
    LEFT JOIN LATERAL private.gym_subscription(o.id) AS sub ON true
    WHERE o.id = ${organizationId}::uuid
  `);
  if (!row) return null;
  return {
    ...row,
    endsAt: optionalInstant(row.endsAt),
  };
}
