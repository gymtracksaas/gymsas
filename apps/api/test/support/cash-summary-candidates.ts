import { summaryRowCandidates, type summaryRows } from '../../src/payments/financial-read.service.js';

type SummaryRows = Awaited<ReturnType<typeof summaryRows>>;

export const allSummaryRowCandidates = summaryRowCandidates;

export type AnySummaryRowCandidate = keyof typeof allSummaryRowCandidates;

export const comparedSummaryRowCandidates = (Object.keys(allSummaryRowCandidates) as AnySummaryRowCandidate[])
  .filter((name) => name !== 'legacy');

export function orderSummaryRows(rows: SummaryRows): SummaryRows {
  return [...rows].sort((left, right) =>
    `${left.siteId}:${left.authUserId}`.localeCompare(`${right.siteId}:${right.authUserId}`));
}
