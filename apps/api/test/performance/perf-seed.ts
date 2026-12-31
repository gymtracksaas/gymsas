import { localDate } from './dashboard-calendar.js';
import { customerFixture, id, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';

const { atlas, atlasOwner, atlasManager, dualUser, atlasOne, atlasTwo } = customerFixture;

export async function seedPayments(
  admin: CustomerPostgresHarness['admin'],
  anchor: Date,
  scale: { members: number; payments: number },
  windowShare?: number,
  numberedReceipts = false,
) {
  const windowPermille = windowShare === undefined ? undefined : Math.round(windowShare * 1000);
  const anchorIso = anchor.toISOString();
  let windowStartIso = anchorIso;
  if (windowPermille !== undefined) {
    const [clock] = await admin<{ window_start: string }[]>`
      SELECT to_char(min(least(date_trunc('week', ${anchorIso}::timestamptz AT TIME ZONE s.timezone),
          date_trunc('month', ${anchorIso}::timestamptz AT TIME ZONE s.timezone))
          AT TIME ZONE s.timezone) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS window_start
      FROM app.sites s WHERE s.organization_id = ${atlas}`;
    if (!clock) throw new Error('The primary organization has no sites');
    windowStartIso = clock.window_start;
  }
  await admin.begin(async (sql) => {
    await sql`SET LOCAL session_replication_role = replica`;
    await sql`CREATE FUNCTION pg_temp.perf_uuid(seed text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
      SELECT (substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-4' || substr(h, 14, 3)
        || '-a' || substr(h, 18, 3) || '-' || substr(h, 21, 12))::uuid
      FROM (SELECT md5(seed) AS h) hashed
    $$`;
    await sql`INSERT INTO app.customers(id, organization_id, site_id, full_name, first_name, last_name, status, member_code)
      SELECT pg_temp.perf_uuid('perf-customer:' || n), ${atlas},
        CASE WHEN n % 2 = 0 THEN ${atlasOne}::uuid ELSE ${atlasTwo}::uuid END,
        'Perf Member ' || n, 'Perf', 'Member ' || n, 'active',
        n + (SELECT coalesce(max(member_code), 99) FROM app.customers WHERE organization_id = ${atlas})
      FROM generate_series(1, ${scale.members}) n`;
    await sql`INSERT INTO private.member_code_counters(organization_id, last_code)
      SELECT organization_id, max(member_code) FROM app.customers
      WHERE organization_id = ${atlas} GROUP BY organization_id
      ON CONFLICT (organization_id) DO UPDATE SET last_code = EXCLUDED.last_code`;
    await sql`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id,
        start_date, end_date, status, price_minor, interval_months, currency, calendar_rule_id)
      SELECT pg_temp.perf_uuid('perf-membership:' || c.id::text), c.organization_id, c.site_id, c.id, ${id(60)}::uuid,
        (${anchorIso}::timestamptz)::date - 400 + (n % 5)::int, (${anchorIso}::timestamptz)::date + (n % 60)::int - 20,
        'active', 25000, 1, 'MAD', 'calendar_anniversary_v1'
      FROM (SELECT id, organization_id, site_id, row_number() OVER (ORDER BY id) AS n
        FROM app.customers WHERE organization_id = ${atlas}) c`;
    await sql`CREATE TEMP TABLE perf_memberships ON COMMIT DROP AS
      SELECT row_number() OVER (ORDER BY m.id) AS n, m.id, m.site_id, m.customer_id
      FROM app.memberships m
      JOIN app.customers c ON c.id = m.customer_id
      WHERE m.organization_id = ${atlas} AND c.first_name = 'Perf'`;
    await sql`CREATE TEMP TABLE perf_payments ON COMMIT DROP AS
      SELECT pg_temp.perf_uuid('perf-period:' || g) AS period_id, pg_temp.perf_uuid('perf-payment:' || g) AS payment_id,
        m.id AS membership_id, m.site_id, m.customer_id,
        CASE WHEN ${windowPermille ?? null}::int IS NULL THEN ${anchorIso}::timestamptz
            - (row_number() OVER (PARTITION BY m.id ORDER BY g DESC) - 1) * interval '31 days'
            - (g % 14) * interval '1 day' - (g % 60) * interval '1 minute'
          WHEN (g % 1000) < ${windowPermille ?? 0}::int THEN ${windowStartIso}::timestamptz
            + (${anchorIso}::timestamptz - ${windowStartIso}::timestamptz) * (((g % 997) + 0.5) / 997.0)::float8
          ELSE ${windowStartIso}::timestamptz - (1 + g % 400) * interval '1 day' - (g % 600) * interval '1 minute' END AS received_at,
        (ARRAY[${atlasOwner}::uuid, ${atlasManager}::uuid, ${dualUser}::uuid])[1 + (g % 3)] AS collector,
        g, (${anchorIso}::timestamptz AT TIME ZONE 'UTC')::date
          + CASE WHEN m.n % 2 = 0 THEN 7 ELSE -7 END
          - 31 * (row_number() OVER (PARTITION BY m.id ORDER BY g DESC) - 1)::int AS due_date
      FROM generate_series(1, ${scale.payments}) g
      JOIN perf_memberships m ON m.n = 1 + (g % (SELECT count(*) FROM perf_memberships))`;
    await sql`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status)
      SELECT period_id, ${atlas}, site_id, customer_id, membership_id, due_date,
        due_date + 31, due_date, 25000, 'expected'
      FROM perf_payments`;
    if (numberedReceipts) await sql`ALTER TABLE app.payments ENABLE ALWAYS TRIGGER assign_payment_receipts`;
    await sql`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at,
        recorded_at, recorded_by_auth_user_id, collected_site_id)
      SELECT payment_id, ${atlas}, period_id, 25000, received_at, received_at, collector, site_id FROM perf_payments`;
    if (numberedReceipts) await sql`ALTER TABLE app.payments ENABLE TRIGGER assign_payment_receipts`;
    await sql`INSERT INTO app.payment_lines(organization_id, payment_id, position, kind, label, amount_minor, membership_period_id)
      SELECT ${atlas}, payment_id, 1, 'membership', 'Atlas Monthly', 25000, period_id FROM perf_payments`;
    await sql`INSERT INTO app.cash_movements(organization_id, site_id, payment_id, kind, amount_minor,
        person_auth_user_id, recorded_by_auth_user_id, occurred_at, recorded_at)
      SELECT ${atlas}, site_id, payment_id, 'received', 25000, collector, collector, received_at, received_at FROM perf_payments`;
    await sql`INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
      SELECT ${atlas}, period_id, payment_id FROM perf_payments WHERE g % 33 <> 0`;
    await sql`INSERT INTO app.payment_reversals(organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at)
      SELECT ${atlas}, payment_id, ${atlasOwner}, 'perf reversal',
        CASE WHEN g % 300 = 0
          THEN greatest(received_at, ${anchorIso}::timestamptz - ((g / 300) % 6) * interval '1 day')
          ELSE least(${anchorIso}::timestamptz, received_at + ((g % 20) || ' days')::interval) END
      FROM perf_payments WHERE g % 33 = 0`;
  });
}

export function windowedPaymentCount(payments: number, permille: number): number {
  if (permille <= 0) return 0;
  return Math.floor(payments / 1000) * permille + Math.min(payments % 1000, permille - 1);
}

export type FixtureEvent = {
  key: number;
  tier: 'profile' | 'fixture';
  collectedSite: string;
  periodSite: string;
  collector: string;
  amount: number;
  receivedDaysAgo: number;
  reversedDaysAgo?: number;
};

const siteOneRecords = { customer: id(50), membership: id(70) };
const siteTwoRecords = { customer: id(51), membership: id(71) };

export const profileEvents: readonly FixtureEvent[] = [
  { key: 1, tier: 'profile', collectedSite: atlasTwo, periodSite: atlasTwo, collector: atlasManager, amount: 1100, receivedDaysAgo: 90 },
  { key: 2, tier: 'profile', collectedSite: atlasOne, periodSite: atlasOne, collector: atlasOwner, amount: 3300, receivedDaysAgo: 0 },
  { key: 3, tier: 'profile', collectedSite: atlasOne, periodSite: atlasOne, collector: atlasOwner, amount: 2200, receivedDaysAgo: 90, reversedDaysAgo: 0 },
  { key: 4, tier: 'profile', collectedSite: atlasOne, periodSite: atlasOne, collector: atlasManager, amount: 4400, receivedDaysAgo: 10 },
];

export const authorizationEvents: readonly FixtureEvent[] = [
  { key: 5, tier: 'fixture', collectedSite: atlasOne, periodSite: atlasTwo, collector: atlasManager, amount: 1300, receivedDaysAgo: 0 },
  { key: 6, tier: 'fixture', collectedSite: atlasTwo, periodSite: atlasOne, collector: atlasOwner, amount: 1700, receivedDaysAgo: 0 },
  { key: 7, tier: 'fixture', collectedSite: atlasOne, periodSite: atlasOne, collector: atlasManager, amount: 500, receivedDaysAgo: 3 },
  { key: 8, tier: 'fixture', collectedSite: atlasOne, periodSite: atlasOne, collector: atlasOwner, amount: 700, receivedDaysAgo: 20, reversedDaysAgo: 2 },
];

export const fixturePaymentIds = authorizationEvents.map((event) => id(950 + event.key));

export type SiteClock = { timezone: string; local_date: string; at: Date; since_midnight: number; until_midnight: number };
export type ClockVerdict = { safe: true } | { safe: false; reason: string; retryInSeconds?: number };

const clockMarginSeconds = { after: 300, before: 900 };

async function readSiteClocks(admin: CustomerPostgresHarness['admin']) {
  return admin<SiteClock[]>`
    SELECT timezone, to_char(local, 'YYYY-MM-DD') AS local_date, at,
      extract(epoch FROM local - date_trunc('day', local))::float8 AS since_midnight,
      extract(epoch FROM date_trunc('day', local) + interval '1 day' - local)::float8 AS until_midnight
    FROM (SELECT timezone, now() AS at, now() AT TIME ZONE timezone AS local FROM (SELECT DISTINCT timezone FROM app.sites) zones) clocks
    ORDER BY timezone`;
}

export function assessSiteClocks(sites: readonly SiteClock[]): ClockVerdict {
  const disagreeing = sites.flatMap((site) => {
    const nodeDate = localDate(site.at, site.timezone);
    return nodeDate === site.local_date ? [] : [`${site.timezone}: PostgreSQL ${site.local_date}, Node ${nodeDate}`];
  });
  if (disagreeing.length > 0) {
    return {
      safe: false,
      reason: `site-local dates disagree (${disagreeing.join('; ')}); the time-zone data of PostgreSQL and Node give different UTC offsets, so the oracle and the database would bucket receipts on different days. Rerun once both report the same site-local date, or align their tzdata versions`,
    };
  }
  const untilMidnight = Math.min(...sites.map((site) => site.until_midnight));
  if (untilMidnight < clockMarginSeconds.before) {
    return { safe: false, reason: `site-local midnight is ${Math.round(untilMidnight)} s away; rerun after 00:05 site-local time so the date boundary cannot move during the measurement` };
  }
  const sinceMidnight = Math.min(...sites.map((site) => site.since_midnight));
  if (sinceMidnight < clockMarginSeconds.after) {
    return {
      safe: false,
      reason: `site-local time is ${Math.round(sinceMidnight)} s after site-local midnight; the run needs ${clockMarginSeconds.after} s`,
      retryInSeconds: Math.ceil(clockMarginSeconds.after - sinceMidnight),
    };
  }
  return { safe: true };
}

export async function siteClockVerdict(admin: CustomerPostgresHarness['admin']) {
  return assessSiteClocks(await readSiteClocks(admin));
}

export async function waitForSafeLocalTime(
  admin: CustomerPostgresHarness['admin'],
  sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
) {
  let verdict = await siteClockVerdict(admin);
  if (!verdict.safe && verdict.retryInSeconds !== undefined) {
    await sleep(verdict.retryInSeconds * 1000 + 500);
    verdict = await siteClockVerdict(admin);
  }
  if (!verdict.safe) throw new Error(`Refusing to seed clock-bound fixtures: ${verdict.reason}`);
}

async function seedEvents(
  admin: CustomerPostgresHarness['admin'],
  events: readonly FixtureEvent[],
  anchor: Date,
  guardClock: boolean,
) {
  if (guardClock) await waitForSafeLocalTime(admin);
  const anchorIso = anchor.toISOString();
  await admin.begin(async (sql) => {
    await sql`SET LOCAL session_replication_role = replica`;
    for (const event of events) {
      const records = event.periodSite === atlasOne ? siteOneRecords : siteTwoRecords;
      const periodId = id(900 + event.key);
      const paymentId = id(950 + event.key);
      await sql`CREATE TEMP TABLE IF NOT EXISTS perf_event_clock(key int, received timestamptz, reversed timestamptz) ON COMMIT DROP`;
      await sql`INSERT INTO perf_event_clock
        SELECT ${event.key},
          CASE WHEN ${event.receivedDaysAgo}::int = 0 THEN ${anchorIso}::timestamptz - interval '2 minutes'
            ELSE ((((${anchorIso}::timestamptz AT TIME ZONE s.timezone)::date - ${event.receivedDaysAgo}::int) + time '12:00') AT TIME ZONE s.timezone) END,
          CASE WHEN ${event.reversedDaysAgo ?? null}::int IS NULL THEN NULL
            WHEN ${event.reversedDaysAgo ?? null}::int = 0 THEN ${anchorIso}::timestamptz - interval '1 minute'
            ELSE ((((${anchorIso}::timestamptz AT TIME ZONE s.timezone)::date - ${event.reversedDaysAgo ?? 0}::int) + time '12:00') AT TIME ZONE s.timezone) END
        FROM app.sites s WHERE s.id = ${event.collectedSite}`;
      await sql`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
          starts_on, ends_on_exclusive, due_date, price_minor, status)
        VALUES (${periodId}, ${atlas}, ${event.periodSite}, ${records.customer}, ${records.membership},
          date '2019-01-01' + ${event.key * 40}::int, date '2019-01-01' + ${event.key * 40 + 31}::int,
          date '2019-01-01' + ${event.key * 40}::int, ${event.amount}, 'expected')`;
      await sql`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at,
          recorded_at, recorded_by_auth_user_id, collected_site_id)
        SELECT ${paymentId}, ${atlas}, ${periodId}, ${event.amount}, received, received, ${event.collector}, ${event.collectedSite}
        FROM perf_event_clock WHERE key = ${event.key}`;
      if (event.reversedDaysAgo !== undefined) {
        await sql`INSERT INTO app.payment_reversals(organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at)
          SELECT ${atlas}, ${paymentId}, ${atlasOwner}, 'fixture reversal', reversed FROM perf_event_clock WHERE key = ${event.key}`;
      }
    }
  });
}

export async function seedTinyPayments(
  admin: CustomerPostgresHarness['admin'],
  anchor: Date,
  guardClock = true,
) {
  await seedEvents(admin, profileEvents, anchor, guardClock);
}

export async function seedAuthorizationPayments(
  admin: CustomerPostgresHarness['admin'],
  anchor: Date,
  guardClock = true,
) {
  await seedEvents(admin, authorizationEvents, anchor, guardClock);
}

export async function hasDashboardCashProjection(admin: CustomerPostgresHarness['admin']): Promise<boolean> {
  const [row] = await admin<{ present: boolean }[]>`
    SELECT to_regprocedure('private.rebuild_dashboard_cash_site(uuid,uuid)') IS NOT NULL
      AND to_regclass('app.dashboard_cash_collectors') IS NOT NULL
      AND to_regclass('app.dashboard_cash_daily') IS NOT NULL
      AND to_regclass('app.dashboard_cash_site_state') IS NOT NULL AS present`;
  return row?.present === true;
}

export async function rebuildDashboardCashProjection(admin: CustomerPostgresHarness['admin']): Promise<void> {
  if (!(await hasDashboardCashProjection(admin))) return;
  await admin.begin(async (sql) => {
    await sql`SELECT private.rebuild_dashboard_cash_site(s.organization_id, s.id)
      FROM app.sites s
      ORDER BY s.organization_id, s.id`;
  });
}
