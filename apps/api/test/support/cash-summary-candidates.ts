import { readFile } from 'node:fs/promises';

import { sql } from 'drizzle-orm';
import type postgres from 'postgres';

import type { CustomerScope } from '../../src/customer-domain/scope/customer-scope.js';
import type { DatabaseTransaction } from '../../src/database/database.service.js';
import { summaryRows } from '../../src/payments/financial-read.service.js';

type SummaryRows = Awaited<ReturnType<typeof summaryRows>>;

const invokerSource = new URL('../performance/cash-summary-invoker-candidate.sql', import.meta.url);

export async function installInvokerSummaryCandidate(admin: ReturnType<typeof postgres>): Promise<void> {
  await admin.unsafe(await readFile(invokerSource, 'utf8'));
}

export async function invokerSummaryRows(tx: DatabaseTransaction, scope: CustomerScope): Promise<SummaryRows> {
  const siteIds = scope.role === 'owner'
    ? sql`NULL::uuid[]`
    : scope.siteIds.length === 0
      ? sql`ARRAY[]::uuid[]`
      : sql`ARRAY[${sql.join(scope.siteIds.map((siteId) => sql`${siteId}`), sql`, `)}]::uuid[]`;
  const rows = await tx.execute<SummaryRows[number]>(
    sql`SELECT * FROM app.cash_summary_rows_candidate(${scope.organizationId}::uuid, ${siteIds})`,
  );
  return [...rows];
}

export const allSummaryRowCandidates = {
  legacy: summaryRows,
  invoker: invokerSummaryRows,
} as const;

export type AnySummaryRowCandidate = keyof typeof allSummaryRowCandidates;

export const comparedSummaryRowCandidates = (Object.keys(allSummaryRowCandidates) as AnySummaryRowCandidate[])
  .filter((name) => name !== 'legacy');

export function orderSummaryRows(rows: SummaryRows) {
  return [...rows]
    .map(({
      displayName: _displayName,
      role: _role,
      deactivated: _deactivated,
      collectorFound: _collectorFound,
      ...common
    }) => common)
    .sort((left, right) =>
      `${left.siteId}:${left.authUserId}`.localeCompare(`${right.siteId}:${right.authUserId}`));
}
