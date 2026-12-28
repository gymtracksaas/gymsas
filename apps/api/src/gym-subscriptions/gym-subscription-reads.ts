import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';

const LISTED_SUBSCRIPTIONS = 50;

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

export type GymSubscriptionSection = {
  current: CurrentGymSubscription | null;
  items: GymSubscription[];
  plans: GymtrackPlan[];
};

const instant = (value: string) => new Date(value).toISOString();
const optionalInstant = (value: string | null) => value === null ? null : instant(value);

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
        FROM private.gymtrack_plans AS p WHERE p.is_active), '[]'::jsonb) AS plans
  `);
  if (!row) throw new Error('Missing gym subscription section');
  return {
    current: row.current && dated(row.current),
    items: row.items.map((item) => ({ ...dated(item), cancelledAt: optionalInstant(item.cancelledAt) })),
    plans: row.plans,
  };
}
