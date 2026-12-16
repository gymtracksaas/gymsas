import { customerFixture, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';
import { addDays, boundaries } from './dashboard-calendar.js';
import { fixturePaymentIds, profileEvents, windowedPaymentCount } from './perf-seed.js';

type Admin = CustomerPostgresHarness['admin'];

export const profiles = {
  tiny: { members: 0, payments: 4, windowShare: undefined },
  standard: { members: 10_000, payments: 10_000, windowShare: 0.2 },
  large: { members: 10_000, payments: 100_000, windowShare: 0.1 },
  history_heavy: { members: 10_000, payments: 100_000, windowShare: 0.005 },
  recent_heavy: { members: 10_000, payments: 50_000, windowShare: 0.8 },
} as const;

export type ProfileDefinition = { members: number; payments: number; windowShare: number | undefined };

export type SiteFacts = {
  organization_id: string;
  site_id: string;
  timezone: string;
  site_local_date: string;
  window_start: string;
  payments: number;
  fixture_payments: number;
  profile_payments: number;
  window_payments: number;
  profile_window_payments: number;
  profile_historical_payments: number;
  today_bucket_payments: number;
  week_bucket_payments: number;
  month_bucket_payments: number;
  reversals: number;
  window_reversals: number;
  window_reversals_of_window_receipts: number;
  window_reversals_of_historical_receipts: number;
};

export type DatasetFacts = {
  reference_time: string;
  total_payments: number;
  total_reversals: number;
  organizations: Record<string, Omit<SiteFacts, 'site_id' | 'timezone' | 'site_local_date' | 'window_start' | 'organization_id'> & { window_start: string }>;
  sites: SiteFacts[];
};

type Row = Record<string, string | number | null>;

const additive = [
  'payments', 'fixture_payments', 'profile_payments', 'window_payments', 'profile_window_payments', 'profile_historical_payments',
  'today_bucket_payments', 'week_bucket_payments', 'month_bucket_payments', 'reversals', 'window_reversals',
  'window_reversals_of_window_receipts', 'window_reversals_of_historical_receipts',
] as const;

export async function datasetFacts(admin: Admin, reference?: Date): Promise<DatasetFacts> {
  const referenceIso = reference?.toISOString() ?? null;
  const fixtures = admin.array([...fixturePaymentIds]);
  const rows = await admin<Row[]>`
    WITH ref AS (SELECT COALESCE(${referenceIso}::timestamptz, now()) AS t),
    site AS (
      SELECT s.id, s.organization_id, s.timezone,
        date_trunc('day', ref.t AT TIME ZONE s.timezone)::date AS day_start,
        date_trunc('week', ref.t AT TIME ZONE s.timezone)::date AS week_start,
        date_trunc('month', ref.t AT TIME ZONE s.timezone)::date AS month_start,
        least(date_trunc('week', ref.t AT TIME ZONE s.timezone), date_trunc('month', ref.t AT TIME ZONE s.timezone))
          AT TIME ZONE s.timezone AS window_start,
        to_char(ref.t AT TIME ZONE s.timezone, 'YYYY-MM-DD') AS local_date
      FROM app.sites s CROSS JOIN ref
    ),
    pay AS (
      SELECT p.id, p.collected_site_id AS site_id, p.received_at, p.id = ANY(${fixtures}::uuid[]) AS fixture,
        s.timezone, s.day_start, s.week_start, s.month_start, s.window_start
      FROM app.payments p JOIN site s ON s.id = p.collected_site_id
    ),
    pay_facts AS (
      SELECT site_id,
        count(*) AS payments,
        count(*) FILTER (WHERE fixture) AS fixture_payments,
        count(*) FILTER (WHERE NOT fixture) AS profile_payments,
        count(*) FILTER (WHERE received_at >= window_start) AS window_payments,
        count(*) FILTER (WHERE received_at >= window_start AND NOT fixture) AS profile_window_payments,
        count(*) FILTER (WHERE received_at < window_start AND NOT fixture) AS profile_historical_payments,
        count(*) FILTER (WHERE (received_at AT TIME ZONE timezone)::date >= day_start) AS today_bucket_payments,
        count(*) FILTER (WHERE (received_at AT TIME ZONE timezone)::date >= week_start) AS week_bucket_payments,
        count(*) FILTER (WHERE (received_at AT TIME ZONE timezone)::date >= month_start) AS month_bucket_payments
      FROM pay GROUP BY site_id
    ),
    reversal_facts AS (
      SELECT p.collected_site_id AS site_id, count(*) AS reversals,
        count(*) FILTER (WHERE r.reversed_at >= s.window_start) AS window_reversals,
        count(*) FILTER (WHERE r.reversed_at >= s.window_start AND p.received_at >= s.window_start) AS window_reversals_of_window_receipts,
        count(*) FILTER (WHERE r.reversed_at >= s.window_start AND p.received_at < s.window_start) AS window_reversals_of_historical_receipts
      FROM app.payment_reversals r JOIN app.payments p ON p.id = r.payment_id JOIN site s ON s.id = p.collected_site_id
      GROUP BY p.collected_site_id
    )
    SELECT s.organization_id, s.id AS site_id, s.timezone, s.local_date AS site_local_date,
      to_char(s.window_start AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS window_start,
      COALESCE(f.payments, 0)::int AS payments, COALESCE(f.fixture_payments, 0)::int AS fixture_payments,
      COALESCE(f.profile_payments, 0)::int AS profile_payments, COALESCE(f.window_payments, 0)::int AS window_payments,
      COALESCE(f.profile_window_payments, 0)::int AS profile_window_payments,
      COALESCE(f.profile_historical_payments, 0)::int AS profile_historical_payments,
      COALESCE(f.today_bucket_payments, 0)::int AS today_bucket_payments, COALESCE(f.week_bucket_payments, 0)::int AS week_bucket_payments,
      COALESCE(f.month_bucket_payments, 0)::int AS month_bucket_payments,
      COALESCE(r.reversals, 0)::int AS reversals, COALESCE(r.window_reversals, 0)::int AS window_reversals,
      COALESCE(r.window_reversals_of_window_receipts, 0)::int AS window_reversals_of_window_receipts,
      COALESCE(r.window_reversals_of_historical_receipts, 0)::int AS window_reversals_of_historical_receipts
    FROM site s LEFT JOIN pay_facts f ON f.site_id = s.id LEFT JOIN reversal_facts r ON r.site_id = s.id
    ORDER BY s.organization_id, s.id`;
  const [clock] = await admin<{ now: string }[]>`SELECT to_char(COALESCE(${referenceIso}::timestamptz, now()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS now`;
  const sites = rows as unknown as SiteFacts[];
  const organizations: DatasetFacts['organizations'] = {};
  for (const site of sites) {
    const current = organizations[site.organization_id] ?? { window_start: site.window_start, ...Object.fromEntries(additive.map((key) => [key, 0])) } as DatasetFacts['organizations'][string];
    for (const key of additive) current[key] += site[key];
    if (site.window_start < current.window_start) current.window_start = site.window_start;
    organizations[site.organization_id] = current;
  }
  return {
    reference_time: clock?.now ?? '',
    total_payments: sites.reduce((sum, site) => sum + site.payments, 0),
    total_reversals: sites.reduce((sum, site) => sum + site.reversals, 0),
    organizations,
    sites,
  };
}

export function profileDistributionFailures(
  name: string,
  profile: ProfileDefinition,
  facts: DatasetFacts,
  options: { timeZone?: string; checkWindow?: boolean } = {},
): string[] {
  const { timeZone = 'Africa/Casablanca', checkWindow = true } = options;
  const atlas = facts.organizations[customerFixture.atlas];
  if (!atlas) return [`${name}: the primary organization is missing from the dataset facts`];
  const failures: string[] = [];
  const expectProfile = (label: string, actual: number, expected: number) => {
    if (actual !== expected) failures.push(`${name}: ${label} is ${actual}, declared ${expected}`);
  };
  expectProfile('primary-tenant profile payments', atlas.profile_payments, profile.payments);
  expectProfile('authorization fixture payments', atlas.fixture_payments, fixturePaymentIds.length);
  if (!checkWindow) return failures;
  if (profile.windowShare === undefined) {
    const now = new Date(facts.reference_time);
    const edges = boundaries(now, timeZone);
    const windowDay = edges.week < edges.month ? edges.week : edges.month;
    const expectedWindow = profileEvents.filter((event) => {
      const received = addDays(edges.today, -event.receivedDaysAgo);
      return received >= windowDay;
    }).length;
    expectProfile('profile payments inside the reporting window', atlas.profile_window_payments, expectedWindow);
  } else {
    expectProfile('profile payments inside the reporting window', atlas.profile_window_payments, windowedPaymentCount(profile.payments, Math.round(profile.windowShare * 1000)));
  }
  expectProfile('profile historical payments', atlas.profile_historical_payments, atlas.profile_payments - atlas.profile_window_payments);
  return failures;
}
