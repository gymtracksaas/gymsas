export type ReportSource =
  'archives' | 'departures' | 'cash_returns' | 'cash_sessions' | 'unpaid' | 'offers' | 'insurance' | 'fees';

export type ReportRow = {
  siteId: string;
  metric: string;
  id: string | null;
  label: string | null;
  count: number;
  amountMinor: string;
};

export type MonthlyReportData = {
  sites: { id: string; name: string; started: boolean; finished: boolean; missing: ReportSource[] }[];
  rows: ReportRow[];
};

type Sum = { count: number; amount: bigint };
type Item = Sum & { id: string; name: string };

function total(rows: readonly ReportRow[], metric: string): Sum {
  const sum: Sum = { count: 0, amount: 0n };
  for (const row of rows) {
    if (row.metric !== metric) continue;
    sum.count += row.count;
    sum.amount += BigInt(row.amountMinor);
  }
  return sum;
}

function items(rows: readonly ReportRow[], metric: string): Item[] {
  const found = new Map<string, Item>();
  for (const row of rows) {
    if (row.metric !== metric || row.id === null) continue;
    const item = found.get(row.id) ?? { id: row.id, name: row.label ?? '', count: 0, amount: 0n };
    item.count += row.count;
    item.amount += BigInt(row.amountMinor);
    found.set(row.id, item);
  }
  return [...found.values()].sort(mostUsed);
}

function mostUsed(left: Item, right: Item): number {
  if (left.count !== right.count) return right.count - left.count;
  if (left.amount !== right.amount) return left.amount > right.amount ? -1 : 1;
  return left.name.localeCompare(right.name, 'fr') || left.id.localeCompare(right.id);
}

const money = ({ count, amount }: Sum) => ({ count, amountMinor: amount.toString() });
const namedMoney = (item: Item) => ({ id: item.id, name: item.name, ...money(item) });

function plans(rows: readonly ReportRow[]) {
  const sold = rows
    .filter((row) => row.metric === 'plan' || row.metric === 'membership_money')
    .map((row) => ({ ...row, count: row.metric === 'plan' ? row.count : 0, metric: 'plan' }));
  return items(sold, 'plan').map(namedMoney);
}

function report(rows: readonly ReportRow[], missing: ReadonlySet<ReportSource>) {
  const known = <T>(sources: ReportSource | ReportSource[], value: () => T): T | null =>
    [sources].flat().some((source) => missing.has(source)) ? null : value();
  const paid = total(rows, 'paid');
  const cancelled = total(rows, 'cancelled');
  const departures = total(rows, 'departure').count;
  return {
    collected: {
      amountMinor: (paid.amount + cancelled.amount).toString(),
      paid: money(paid),
      cancelled: money({ count: cancelled.count, amount: -cancelled.amount }),
    },
    membershipsMinor: total(rows, 'membership_money').amount.toString(),
    insurance: known('insurance', () => money(total(rows, 'insurance'))),
    fees: known('fees', () => ({
      amountMinor: total(rows, 'fee').amount.toString(), items: items(rows, 'fee').map(namedMoney),
    })),
    offers: known('offers', () => items(rows, 'offer').map(namedMoney)),
    cashReturned: known('cash_returns', () => money(total(rows, 'cash_returned'))),
    cashToReturn: known('cash_returns', () => money(total(rows, 'cash_due'))),
    unpaid: known('unpaid', () => money(total(rows, 'unpaid'))),
    unpaidArchived: known(['unpaid', 'archives'], () => money(total(rows, 'unpaid_archived'))),
    registrations: total(rows, 'registration').count,
    importedMembers: total(rows, 'registration_imported').count,
    renewals: total(rows, 'renewal').count,
    plans: plans(rows),
    returns: known('archives', () => total(rows, 'return').count),
    departures: known('departures', () => ({
      count: departures,
      reasons: items(rows, 'departure').map(({ id, count }) => ({ reason: id, count })),
    })),
    automaticArchives: known('archives', () => total(rows, 'archive_automatic').count),
    cashDifferences: known('cash_sessions', () => money(total(rows, 'cash_difference'))),
  };
}

export function monthlyReport({ sites, rows }: MonthlyReportData) {
  return {
    finished: sites.every((site) => site.finished),
    sites: sites.map((site) => ({
      id: site.id,
      name: site.name,
      report: report(rows.filter((row) => row.siteId === site.id), new Set(site.missing)),
    })),
    total: report(rows, new Set(sites.flatMap((site) => site.missing))),
  };
}
