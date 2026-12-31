import { receiptNumberColumn } from '../payments/receipt-snapshot.js';
import { sql, type SQL } from 'drizzle-orm';
import { INSURANCE_RENEWAL_DAYS } from './insurance-collection.js';

export type InsuranceSummary = { status: 'paid' | 'unpaid' | 'expired' | 'lifetime'; endsOn: string | null; nextStartsOn: string | null };
export type InsuranceHistoryRow = {
  id: string; kind: 'once' | 'yearly' | 'calendar'; startsOn: string; endsOn: string | null;
  cancelled: boolean; paymentId: string | null; receiptNumber: string | null; priceMinor: string | null;
};
export type InsuranceHistory = { items: InsuranceHistoryRow[]; nextAfterId: string | null };
export type WithInsuranceSummary = { insuranceSummary?: InsuranceSummary };
const HISTORY_LIMIT = 20;

export function insuranceEnabledColumn(): SQL<boolean> {
  return sql<boolean>`EXISTS (SELECT 1 FROM app.organization_insurance_settings AS settings
    WHERE settings.organization_id = customers.organization_id AND settings.enabled)`;
}

export function insuranceSummaryColumn(): SQL<InsuranceSummary | null> {
  return sql<InsuranceSummary | null>`(
    SELECT jsonb_build_object('status', CASE WHEN started.starts_on IS NULL THEN 'unpaid'
      WHEN started.ends_on IS NULL THEN 'lifetime'
      WHEN started.ends_on < clock.today THEN 'expired' ELSE 'paid' END,
      'endsOn', started.ends_on::text,
      'nextStartsOn', (SELECT min(insurance.starts_on)::text FROM app.member_insurance_periods AS insurance
        WHERE insurance.organization_id = customers.organization_id AND insurance.customer_id = customers.id
          AND insurance.cancelled_at IS NULL AND insurance.starts_on > clock.today))
    FROM (SELECT (now() AT TIME ZONE site.timezone)::date AS today FROM app.sites AS site
      WHERE site.organization_id = customers.organization_id AND site.id = customers.site_id) AS clock
    LEFT JOIN LATERAL (SELECT insurance.starts_on, insurance.ends_on FROM app.member_insurance_periods AS insurance
      WHERE insurance.organization_id = customers.organization_id AND insurance.customer_id = customers.id
        AND insurance.cancelled_at IS NULL AND insurance.starts_on <= clock.today
      ORDER BY insurance.starts_on DESC, insurance.id DESC LIMIT 1) AS started ON true
    WHERE ${insuranceEnabledColumn()} OR EXISTS (SELECT 1 FROM app.member_insurance_periods AS insurance
      WHERE insurance.organization_id = customers.organization_id AND insurance.customer_id = customers.id)
  )`;
}

export function insuranceHistoryColumn(afterId: string | undefined, showPayment: boolean): SQL<InsuranceHistory> {
  const after = afterId === undefined ? sql`true` : sql`(insurance.starts_on, insurance.id) < (
    SELECT anchor.starts_on, anchor.id FROM app.member_insurance_periods AS anchor
    WHERE anchor.organization_id = customers.organization_id AND anchor.customer_id = customers.id AND anchor.id = ${afterId})`;
  return sql<InsuranceHistory>`(
    SELECT jsonb_build_object('items', COALESCE(jsonb_agg(jsonb_build_object(
      'id', page.id, 'kind', page.kind, 'startsOn', page.starts_on::text, 'endsOn', page.ends_on::text,
      'cancelled', page.cancelled_at IS NOT NULL, 'paymentId', ${showPayment ? sql`page.payment_id` : sql`NULL::uuid`},
      'receiptNumber', ${showPayment ? receiptNumberColumn(sql`page.organization_id`, sql`page.payment_id`) : sql`NULL::text`},
      'priceMinor', ${showPayment ? sql`page.price_minor::text` : sql`NULL::text`}
    ) ORDER BY page.starts_on DESC, page.id DESC) FILTER (WHERE page.row_number <= ${HISTORY_LIMIT}), '[]'::jsonb),
      'nextAfterId', CASE WHEN count(*) > ${HISTORY_LIMIT} THEN max(page.id::text) FILTER (WHERE page.row_number = ${HISTORY_LIMIT}) ELSE NULL END)
    FROM (SELECT insurance.organization_id, insurance.id, insurance.kind, insurance.starts_on, insurance.ends_on, insurance.cancelled_at,
      insurance.payment_id, insurance.price_minor, row_number() OVER (ORDER BY insurance.starts_on DESC, insurance.id DESC) AS row_number
      FROM app.member_insurance_periods AS insurance
      WHERE insurance.organization_id = customers.organization_id AND insurance.customer_id = customers.id AND ${after}
      ORDER BY insurance.starts_on DESC, insurance.id DESC LIMIT ${HISTORY_LIMIT + 1}) AS page
  )`;
}

export function insuranceDuePredicate(): SQL<boolean> {
  return sql<boolean>`${insuranceEnabledColumn()}
    AND customers.status = 'active' AND customers.archived_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM app.member_insurance_periods insurance
      JOIN app.sites site ON site.organization_id = insurance.organization_id AND site.id = customers.site_id
      WHERE insurance.organization_id = customers.organization_id AND insurance.customer_id = customers.id
        AND insurance.cancelled_at IS NULL AND insurance.starts_on <= (now() AT TIME ZONE site.timezone)::date + ${INSURANCE_RENEWAL_DAYS}::integer
        AND (insurance.ends_on IS NULL OR insurance.ends_on > (now() AT TIME ZONE site.timezone)::date + ${INSURANCE_RENEWAL_DAYS}::integer)
    )`;
}
