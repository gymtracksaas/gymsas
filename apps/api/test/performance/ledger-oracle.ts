import type { CustomerPostgresHarness } from '../support/customer-postgres-harness.js';
import type { ExpectedLedgerItem, ExpectedLedgerPage } from './ledger-fixture.js';

type Admin = CustomerPostgresHarness['admin'];

export type LedgerOracleQuery = {
  organizationId: string;
  visibleSiteIds: readonly string[] | null;
  siteId?: string;
  recordedByAuthUserId?: string;
  receivedFrom?: string;
  receivedTo?: string;
  state?: 'paid' | 'unpaid' | 'overdue' | 'exempt' | 'cancelled';
  memberId?: string;
  membershipId?: string;
  periodId?: string;
  limit: number;
  offset: number;
};

type OracleRow = {
  id: string;
  membership_id: string | null;
  site_id: string;
  amount_minor: string;
  received_at: Date | string;
  recorded_at: Date | string;
  recorded_by_auth_user_id: string;
  reversal_reason: string | null;
  reversal_at: Date | string | null;
};

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

export async function loadLedgerOracle(
  admin: Admin,
  query: LedgerOracleQuery,
): Promise<ExpectedLedgerPage> {
  const visible = query.visibleSiteIds === null ? null : [...query.visibleSiteIds];
  const periodScoped = [query.memberId, query.membershipId, query.periodId, query.state].some((value) => value !== undefined);
  const rows = await admin<OracleRow[]>`
    WITH period_rows AS (
      SELECT p.id, p.collected_site_id AS site_id,
        CASE WHEN ${visible}::uuid[] IS NULL OR mp.site_id = ANY(${visible}::uuid[]) THEN mp.membership_id END AS membership_id, p.amount_minor::text AS amount_minor,
        p.received_at, p.recorded_at, p.recorded_by_auth_user_id,
        r.reason AS reversal_reason, r.reversed_at AS reversal_at,
        CASE
          WHEN mp.status = 'cancelled' THEN 'cancelled'
          WHEN mp.status = 'exempt' THEN 'exempt'
          WHEN ps.id IS NOT NULL THEN 'paid'
          WHEN mp.due_date < (now() AT TIME ZONE ms.timezone)::date THEN 'overdue'
          ELSE 'unpaid'
        END AS period_state
      FROM app.payments p
      JOIN app.membership_periods mp
        ON mp.organization_id = p.organization_id AND mp.id = p.membership_period_id
      JOIN app.sites ms
        ON ms.organization_id = mp.organization_id AND ms.id = mp.site_id
      JOIN app.sites cs
        ON cs.organization_id = p.organization_id AND cs.id = p.collected_site_id
      LEFT JOIN app.period_settlements ps
        ON ps.organization_id = p.organization_id AND ps.membership_period_id = mp.id
      LEFT JOIN app.payment_reversals r
        ON r.organization_id = p.organization_id AND r.payment_id = p.id
      WHERE p.organization_id = ${query.organizationId}
        AND (${visible}::uuid[] IS NULL
          OR CASE WHEN ${periodScoped}::boolean THEN mp.site_id ELSE p.collected_site_id END = ANY(${visible}::uuid[]))
        AND (${query.siteId ?? null}::uuid IS NULL OR p.collected_site_id = ${query.siteId ?? null}::uuid)
        AND (${query.memberId ?? null}::uuid IS NULL OR mp.customer_id = ${query.memberId ?? null}::uuid)
        AND (${query.membershipId ?? null}::uuid IS NULL OR mp.membership_id = ${query.membershipId ?? null}::uuid)
        AND (${query.periodId ?? null}::uuid IS NULL OR mp.id = ${query.periodId ?? null}::uuid)
        AND (${query.recordedByAuthUserId ?? null}::uuid IS NULL
          OR p.recorded_by_auth_user_id = ${query.recordedByAuthUserId ?? null}::uuid)
        AND (${query.receivedFrom ?? null}::date IS NULL
          OR (p.received_at AT TIME ZONE cs.timezone)::date >= ${query.receivedFrom ?? null}::date)
        AND (${query.receivedTo ?? null}::date IS NULL
          OR (p.received_at AT TIME ZONE cs.timezone)::date <= ${query.receivedTo ?? null}::date)
    )
    SELECT id, membership_id, site_id, amount_minor, received_at, recorded_at,
      recorded_by_auth_user_id, reversal_reason, reversal_at
    FROM period_rows
    WHERE (${query.state ?? null}::text IS NULL OR period_state = ${query.state ?? null}::text)
    ORDER BY recorded_at DESC, id DESC
    LIMIT ${query.limit + 1}
    OFFSET ${query.offset}`;
  const pageRows = rows.slice(0, query.limit);
  const items: ExpectedLedgerItem[] = pageRows.map((row) => ({
    id: row.id,
    membershipId: row.membership_id,
    siteId: row.site_id,
    amountMinor: row.amount_minor,
    receivedAt: iso(row.received_at),
    recordedAt: iso(row.recorded_at),
    recordedByAuthUserId: row.recorded_by_auth_user_id,
    reversal: row.reversal_reason === null || row.reversal_at === null
      ? null
      : { reason: row.reversal_reason, reversedAt: iso(row.reversal_at) },
  }));
  return {
    items,
    hasMore: rows.length > query.limit,
    limit: query.limit,
    offset: query.offset,
    matchingIds: items.map((item) => item.id),
  };
}
