import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { resolveScope } from '../src/customer-domain/scope/customer-scope.js';
import { FinancialReadService, summaryRows } from '../src/payments/financial-read.service.js';
import { bindStaffAdminScope } from '../src/staff/staff-scope.js';
import {
  allSummaryRowCandidates,
  comparedSummaryRowCandidates,
  installInvokerSummaryCandidate,
  orderSummaryRows,
} from './support/cash-summary-candidates.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas, atlasOwner, atlasOne, atlasTwo } = customerFixture;
const AHEAD = 'Pacific/Kiritimati';
const BEHIND = 'Pacific/Pago_Pago';
const uScoped = id(330);
const roleScoped = id(331);
const mScoped = id(332);
const aScoped = id(333);

type Bucket = { count: number; netAmountMinor: string; signedNetAmountMinor?: string; reversedCount: number; reversedAmountMinor: string };
type SiteBuckets = { siteId: string; today: Bucket; week: Bucket; month: Bucket };

let harness: CustomerPostgresHarness;
let key = 0;
let straddling: { paymentId: string; since: Date };

async function payment(siteId: string, customerId: string, membershipId: string, receivedAt: Date, reversedAt?: Date) {
  key += 1;
  const periodId = id(2_000 + key);
  const paymentId = id(3_000 + key);
  const amountMinor = 100 * key;
  await harness.admin.begin(async (sql) => {
    await sql`SET LOCAL session_replication_role = replica`;
    await sql`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status)
      VALUES (${periodId}, ${atlas}, ${siteId}, ${customerId}, ${membershipId},
        date '2018-01-01' + ${key * 40}::int, date '2018-01-01' + ${key * 40 + 31}::int,
        date '2018-01-01' + ${key * 40}::int, ${amountMinor}, 'expected')`;
    await sql`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at,
        recorded_at, recorded_by_auth_user_id, collected_site_id)
      VALUES (${paymentId}, ${atlas}, ${periodId}, ${amountMinor}, ${receivedAt}, ${receivedAt}, ${atlasOwner}, ${siteId})`;
    if (reversedAt !== undefined) {
      await sql`INSERT INTO app.payment_reversals(organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at)
        VALUES (${atlas}, ${paymentId}, ${atlasOwner}, 'window fixture', ${reversedAt})`;
    }
  });
}

async function seedAroundBoundaries(siteId: string, customerId: string, membershipId: string, timezone: string) {
  const [row] = await harness.admin<{ now: Date; day: Date; week: Date; month: Date }[]>`
    SELECT now() AS now,
      date_trunc('day', now() AT TIME ZONE ${timezone}) AT TIME ZONE ${timezone} AS day,
      date_trunc('week', now() AT TIME ZONE ${timezone}) AT TIME ZONE ${timezone} AS week,
      date_trunc('month', now() AT TIME ZONE ${timezone}) AT TIME ZONE ${timezone} AS month`;
  const latest = row.now.getTime() - 1_000;
  const old = new Date(row.now.getTime() - 60 * 86_400_000);
  for (const boundary of [row.day, row.week, row.month]) {
    for (const offset of [-60_000, 60_000]) {
      const at = new Date(boundary.getTime() + offset);
      if (at.getTime() > latest) continue;
      await payment(siteId, customerId, membershipId, at);
      await payment(siteId, customerId, membershipId, old, at);
    }
  }
  await payment(siteId, customerId, membershipId, row.month);
  await payment(siteId, customerId, membershipId, old, row.month);
  const lastMinute = new Date(latest - 60_000);
  await payment(siteId, customerId, membershipId, lastMinute, new Date(latest));
  await payment(siteId, customerId, membershipId, new Date(row.now.getTime() - 40 * 86_400_000));
}

async function seedStraddlingReversal(siteId: string, customerId: string, membershipId: string) {
  const [row] = await harness.admin<{ since: Date; now: Date }[]>`
    SELECT now() AS now, min(least(date_trunc('week', now() AT TIME ZONE timezone),
      date_trunc('month', now() AT TIME ZONE timezone)) AT TIME ZONE timezone) AS since
    FROM app.sites WHERE organization_id = ${atlas}`;
  const receivedAt = new Date(Math.max(row.since.getTime(), Math.min(row.since.getTime() + 60_000, row.now.getTime() - 1_000)));
  await payment(siteId, customerId, membershipId, receivedAt, new Date(row.since.getTime() - 3_600_000));
  return { paymentId: id(3_000 + key), since: row.since };
}

function bucketOf(count: number, net: bigint, reversedCount: number, reversedAmountMinor: string): Bucket {
  return {
    count,
    netAmountMinor: net < 0n ? '0' : net.toString(),
    ...(net < 0n ? { signedNetAmountMinor: net.toString() } : {}),
    reversedCount,
    reversedAmountMinor,
  };
}

async function oracle(siteIds: string[]): Promise<SiteBuckets[]> {
  const rows = await harness.admin<{
    site_id: string; bucket: 'today' | 'week' | 'month';
    count: number; net: string; reversed_count: number; reversed_amount: string;
  }[]>`
    WITH events AS (
      SELECT p.collected_site_id AS site_id, p.received_at AS event_time, r.reversed_at AS other_time,
        false AS reversed, p.amount_minor AS amount
      FROM app.payments p
      LEFT JOIN app.payment_reversals r ON r.organization_id = p.organization_id AND r.payment_id = p.id
      WHERE p.organization_id = ${atlas} AND p.received_at >= now() - interval '32 days'
      UNION ALL
      SELECT p.collected_site_id, r.reversed_at, p.received_at, true, p.amount_minor
      FROM app.payment_reversals r
      JOIN app.payments p ON p.organization_id = r.organization_id AND p.id = r.payment_id
      WHERE r.organization_id = ${atlas} AND r.reversed_at >= now() - interval '32 days'
    ), local AS (
      SELECT events.*, (events.event_time AT TIME ZONE s.timezone)::date AS event_day,
        (events.event_time AT TIME ZONE s.timezone)::date
          IS NOT DISTINCT FROM (events.other_time AT TIME ZONE s.timezone)::date AS same_day,
        now() AT TIME ZONE s.timezone AS local_now
      FROM events JOIN app.sites s ON s.organization_id = ${atlas} AND s.id = events.site_id
    ), buckets(bucket, unit) AS (VALUES ('today', 'day'), ('week', 'week'), ('month', 'month'))
    SELECT s.site_id, b.bucket,
      count(l.*) FILTER (WHERE NOT l.reversed AND NOT l.same_day)::int AS count,
      (COALESCE(sum(l.amount) FILTER (WHERE NOT l.reversed AND NOT l.same_day), 0)
        - COALESCE(sum(l.amount) FILTER (WHERE l.reversed AND NOT l.same_day), 0))::text AS net,
      count(l.*) FILTER (WHERE l.reversed)::int AS reversed_count,
      COALESCE(sum(l.amount) FILTER (WHERE l.reversed), 0)::text AS reversed_amount
    FROM unnest(${siteIds}::uuid[]) AS s(site_id)
    CROSS JOIN buckets b
    LEFT JOIN local l ON l.site_id = s.site_id AND l.event_day >= date_trunc(b.unit, l.local_now)
    GROUP BY s.site_id, b.bucket`;
  return siteIds.map((siteId) => {
    const bucket = (name: 'today' | 'week' | 'month'): Bucket => {
      const found = rows.find((row) => row.site_id === siteId && row.bucket === name)!;
      return bucketOf(found.count, BigInt(found.net), found.reversed_count, found.reversed_amount);
    };
    return { siteId, today: bucket('today'), week: bucket('week'), month: bucket('month') };
  });
}

function total(sites: SiteBuckets[], name: 'today' | 'week' | 'month'): Bucket {
  const net = ({ netAmountMinor, signedNetAmountMinor }: Bucket) => BigInt(signedNetAmountMinor ?? netAmountMinor);
  return sites.reduce<Bucket>((sum, site) => bucketOf(
    sum.count + site[name].count,
    net(sum) + net(site[name]),
    sum.reversedCount + site[name].reversedCount,
    (BigInt(sum.reversedAmountMinor) + BigInt(site[name].reversedAmountMinor)).toString(),
  ), bucketOf(0, 0n, 0, '0'));
}

function project(summary: { sites: Array<SiteBuckets & { siteName: string }> }): SiteBuckets[] {
  return summary.sites.map(({ siteId, today, week, month }) => ({ siteId, today, week, month }));
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  await installInvokerSummaryCandidate(harness.admin);
  await harness.admin`UPDATE app.sites SET timezone = ${AHEAD} WHERE organization_id = ${atlas} AND id = ${atlasOne}`;
  await harness.admin`UPDATE app.sites SET timezone = ${BEHIND} WHERE organization_id = ${atlas} AND id = ${atlasTwo}`;
  await harness.admin`INSERT INTO auth.users VALUES (${uScoped})`;
  await harness.admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
    VALUES (${roleScoped}, ${atlas}, 'Window summary desk', 1)`;
  await harness.admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
    VALUES (${roleScoped}, 'payments.summary.read')`;
  await harness.admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id, contact_email)
    VALUES (${mScoped}, ${atlas}, ${uScoped}, NULL, ${roleScoped}, 'window@atlas.test')`;
  await harness.admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
    VALUES (${aScoped}, ${atlas}, ${mScoped}, ${atlasOne})`;
  await seedAroundBoundaries(atlasOne, id(50), id(70), AHEAD);
  await seedAroundBoundaries(atlasTwo, id(51), id(71), BEHIND);
  straddling = await seedStraddlingReversal(atlasOne, id(50), id(70));
  await harness.admin`SELECT private.rebuild_dashboard_cash_site(s.organization_id, s.id)
    FROM app.sites s WHERE s.organization_id = ${atlas}`;
});

afterAll(async () => {
  await harness?.close();
});

describe('cash summary window boundaries', () => {
  it('matches the 32-day reference buckets one minute either side of every site-local boundary', async () => {
    const summary = await new FinancialReadService(harness.database, RbacRolloutState.disabled())
      .summary({ id: atlasOwner }, atlas);
    const expected = await oracle([atlasOne, atlasTwo]);

    expect(project(summary)).toEqual(expected);
    for (const name of ['today', 'week', 'month'] as const) {
      expect(summary[name]).toEqual(total(expected, name));
    }
    for (const site of expected) {
      expect(site.month.count).toBeGreaterThan(0);
      expect(site.month.reversedCount).toBeGreaterThan(0);
    }
  });

  it('counts a receipt on its own day when its cancellation is dated before the window starts', async () => {
    const [fixture] = await harness.admin<{ received_at: Date; reversed_at: Date }[]>`
      SELECT p.received_at, r.reversed_at FROM app.payments p
      JOIN app.payment_reversals r ON r.organization_id = p.organization_id AND r.payment_id = p.id
      WHERE p.organization_id = ${atlas} AND p.id = ${straddling.paymentId}`;
    expect(fixture.reversed_at.getTime()).toBeLessThan(straddling.since.getTime());
    expect(fixture.received_at.getTime()).toBeGreaterThanOrEqual(straddling.since.getTime());

    const summary = await new FinancialReadService(harness.database, RbacRolloutState.disabled())
      .summary({ id: atlasOwner }, atlas);
    const expected = await oracle([atlasOne, atlasTwo]);

    expect(project(summary)).toEqual(expected);
    expect(summary.month).toEqual(total(expected, 'month'));
  });

  it('keeps a site-scoped summary role on its own site, without the other site reversals', async () => {
    const summary = await new FinancialReadService(harness.database, new RbacRolloutState(['payments.summary.read']))
      .summary({ id: uScoped }, atlas);
    const [atlasOneExpected, atlasTwoExpected] = await oracle([atlasOne, atlasTwo]);

    expect(atlasTwoExpected.month.reversedCount).toBeGreaterThan(0);
    expect(project(summary)).toEqual([atlasOneExpected]);
    for (const name of ['today', 'week', 'month'] as const) {
      expect(summary[name]).toEqual(atlasOneExpected[name]);
    }
  });
});

describe('cash summary candidate parity', () => {
  describe.each(comparedSummaryRowCandidates)('%s candidate', (candidateName) => {
    it.each([
      ['the Owner', atlasOwner],
      ['the site-scoped summary role', uScoped],
    ])('returns exactly the legacy rows for %s in the same snapshot', async (_name, actor) => {
      const { legacy, candidate } = await new CredentialGateService(harness.database).withAllowedIdentityRead({ id: actor }, async (tx) => {
        const scope = await resolveScope(tx, actor, atlas);
        if (scope.role === 'owner') await bindStaffAdminScope(tx, scope);
        return { legacy: await summaryRows(tx, scope), candidate: await allSummaryRowCandidates[candidateName](tx, scope) };
      }, undefined, 'repeatable read');

      expect(legacy.length).toBeGreaterThan(0);
      expect(orderSummaryRows(candidate)).toEqual(orderSummaryRows(legacy));
    });
  });
});
