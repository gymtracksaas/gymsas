import { sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { DatabaseTransaction } from '../database/database.service.js';
import { membershipPeriods } from '../database/schema/membership-periods.schema.js';
import { planQuote, type Quote } from '../payments/quote.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';

export type PlanOffer = { id: string; name: string; endsOn: string | null; priceMinor: string };
export type QuotedOffer = PlanOffer & { quote: Quote };
export type PaidOffer = { name: string; originalMinor: string };

type OfferUser = { organizationId: string; siteId: string; memberId: string | null };

export function planOffersColumn({ organizationId, siteId, memberId }: OfferUser, planId: PgColumn | string) {
  return sql<PlanOffer[] | null>`(
    SELECT jsonb_object_agg(by_plan.membership_plan_id, by_plan.offers) FROM (
      SELECT offered.membership_plan_id, jsonb_agg(jsonb_build_object(
        'id', offered.offer_id, 'name', offered.offer_name, 'endsOn', offered.ends_on,
        'priceMinor', offered.offer_price_minor::text
      ) ORDER BY offered.offer_price_minor, offered.ends_on NULLS LAST, offered.created_at, offered.offer_id) AS offers
      FROM private.member_offers(${organizationId}::uuid, ${siteId}::uuid, ${memberId}::uuid, NULL::uuid) AS offered
      GROUP BY offered.membership_plan_id
    ) AS by_plan
  ) -> ${planId}::text`;
}

export async function readPlanOffers(tx: DatabaseTransaction, user: OfferUser, planId: string): Promise<PlanOffer[]> {
  const [row] = await runObservedDatabaseTransaction('plan_offers_read', async () =>
    tx.execute<{ offers: PlanOffer[] | null }>(sql`SELECT ${planOffersColumn(user, planId)} AS offers`));
  return row?.offers ?? [];
}

export function quotedOffers(
  plan: Parameters<typeof planQuote>[0],
  holder: Parameters<typeof planQuote>[1],
  offers: readonly PlanOffer[] | null | undefined,
): QuotedOffer[] {
  return (offers ?? []).map((offer) => ({ ...offer, quote: planQuote(plan, holder, offer) }));
}

export function paidOfferColumn() {
  return sql<PaidOffer | null>`CASE WHEN ${membershipPeriods}.offer_id IS NOT NULL THEN jsonb_build_object(
    'name', ${membershipPeriods}.offer_name, 'originalMinor', ${membershipPeriods}.normal_price_minor::text
  ) END`;
}

export const offerResult = sql`LATERAL (
  SELECT count(*)::integer AS uses, COALESCE(sum(payment.amount_minor), 0) AS collected_minor
  FROM app.membership_periods AS period
  JOIN app.payments AS payment
    ON payment.organization_id = period.organization_id AND payment.membership_period_id = period.id
  WHERE period.organization_id = offer.organization_id AND period.offer_id = offer.id
    AND NOT EXISTS (
      SELECT 1 FROM app.payment_reversals AS reversal
      WHERE reversal.organization_id = payment.organization_id AND reversal.payment_id = payment.id
    )
) AS result`;
