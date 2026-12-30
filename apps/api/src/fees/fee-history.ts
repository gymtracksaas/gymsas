import { sql, type SQL } from 'drizzle-orm';

export type FeeHistoryItem = { id: string; name: string; quantity: number; unitMinor: string; amountMinor: string; recordedAt: string; cancelled: boolean };
export type FeeHistory = { items: FeeHistoryItem[]; nextAfterId: string | null };

export function feeHistoryColumn(afterId: string | undefined): SQL<FeeHistory> {
  return sql<FeeHistory>`(
    SELECT jsonb_build_object('items', COALESCE(jsonb_agg(jsonb_build_object(
      'id',fee.id,'name',fee.name,'quantity',fee.quantity,'unitMinor',fee.unit_minor::text,
      'amountMinor',fee.amount_minor::text,'recordedAt',fee.recorded_at,'cancelled',fee.cancelled_at IS NOT NULL)
      ORDER BY fee.recorded_at DESC,fee.id DESC) FILTER (WHERE fee.row_number <= 20),'[]'::jsonb),
      'nextAfterId', CASE WHEN count(*) > 20 THEN (array_agg(fee.id ORDER BY fee.recorded_at DESC,fee.id DESC))[20] ELSE NULL END)
    FROM (SELECT f.id,f.name,f.quantity,f.unit_minor,f.amount_minor,f.recorded_at,f.cancelled_at,
      row_number() OVER (ORDER BY f.recorded_at DESC,f.id DESC) AS row_number
      FROM app.member_fee_payments f WHERE f.organization_id = customers.organization_id AND f.customer_id = customers.id
      AND (${afterId ?? null}::uuid IS NULL OR (f.recorded_at,f.id) < (
        SELECT anchor.recorded_at,anchor.id FROM app.member_fee_payments anchor
        WHERE anchor.organization_id = f.organization_id AND anchor.customer_id = f.customer_id AND anchor.id = ${afterId ?? null}::uuid))
      ORDER BY f.recorded_at DESC,f.id DESC LIMIT 21) fee)`;
}
