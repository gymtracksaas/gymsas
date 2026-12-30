import { readFileSync } from 'node:fs';
import { sql, type SQL } from 'drizzle-orm';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { DatabaseService, type DatabaseTransaction } from '../src/database/database.service.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import {
  customerFixture,
  expectDatabaseCode,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const {
  atlas,
  rif,
  suspendedOrg,
  atlasOwner,
  atlasManager,
  suspendedOwner,
  revokedManager,
  atlasOne,
  atlasTwo,
  rifOnly,
  suspendedSite,
} = customerFixture;

const CASABLANCA = 'Africa/Casablanca';
const mechanicsOrg = id(9000);

let nextId = 1000;
function newId(): string {
  const value = id(nextId);
  nextId += 1;
  return value;
}

let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;
let mechanicsOwner: string;

function runtimeConnection(index: number): DatabaseService {
  const connection = harness?.runtimeDatabases[index];
  if (!connection) throw new Error(`Missing runtime connection ${index}`);
  return connection;
}

type SeedPaymentInput = {
  organizationId: string;
  siteId: string;
  collectorAuthUserId: string;
  amountMinor: bigint;
  receivedLocal: string;
  timezone?: string;
  bypassProjectionTrigger?: boolean;
};

type SeedPaymentResult = {
  paymentId: string;
  periodId: string;
  amountMinor: bigint;
};

function planPriceMinor(amountMinor: bigint): bigint {
  if (amountMinor <= 999_999_999_900n && amountMinor % 100n === 0n) {
    return amountMinor;
  }
  return 100n;
}

async function ensureAuthUser(authUserId: string): Promise<void> {
  await admin`INSERT INTO auth.users(id) VALUES (${authUserId}) ON CONFLICT DO NOTHING`;
}

async function seedBillingPeriod(input: {
  organizationId: string;
  siteId: string;
  collectorAuthUserId: string;
  amountMinor: bigint;
}): Promise<{ periodId: string }> {
  const planId = newId();
  const customerId = newId();
  const membershipId = newId();
  const periodId = newId();
  const price = planPriceMinor(input.amountMinor);
  const priceText = `${price / 100n}.${String(price % 100n).padStart(2, '0')}`;

  await ensureAuthUser(input.collectorAuthUserId);
  await admin`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
    VALUES (${planId}, ${input.organizationId}, 'Projection plan', 1, ${priceText}::numeric)`;
  await admin`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
    VALUES (${customerId}, ${input.organizationId}, ${input.siteId}, 'Projection', 'Payer', 'active')`;
  await admin`INSERT INTO app.memberships(
      id, organization_id, site_id, customer_id, membership_plan_id,
      start_date, end_date, status
    ) VALUES (
      ${membershipId}, ${input.organizationId}, ${input.siteId}, ${customerId}, ${planId},
      '2026-12-01', '2027-12-31', 'active'
    )`;
  await admin`INSERT INTO app.membership_periods(
      id, organization_id, site_id, customer_id, membership_id,
      starts_on, ends_on_exclusive, due_date, price_minor, status
    ) VALUES (
      ${periodId}, ${input.organizationId}, ${input.siteId}, ${customerId}, ${membershipId},
      '2026-12-01', '2027-01-01', '2026-12-01', ${price.toString()}::bigint, 'expected'
    )`;
  return { periodId };
}

async function seedPayment(input: SeedPaymentInput): Promise<SeedPaymentResult> {
  const timezone = input.timezone ?? CASABLANCA;
  const { periodId } = await seedBillingPeriod(input);
  const paymentId = newId();

  const insertPayment = input.bypassProjectionTrigger
    ? admin.begin(async (tx) => {
        await tx.unsafe('SET LOCAL session_replication_role = replica');
        await tx`INSERT INTO app.payments(
            id, organization_id, membership_period_id, amount_minor,
            received_at, recorded_by_auth_user_id, collected_site_id
          ) VALUES (
            ${paymentId}, ${input.organizationId}, ${periodId}, ${input.amountMinor.toString()}::bigint,
            (${input.receivedLocal}::timestamp AT TIME ZONE ${timezone}),
            ${input.collectorAuthUserId}, ${input.siteId}
          )`;
      })
    : admin`INSERT INTO app.payments(
          id, organization_id, membership_period_id, amount_minor,
          received_at, recorded_by_auth_user_id, collected_site_id
        ) VALUES (
          ${paymentId}, ${input.organizationId}, ${periodId}, ${input.amountMinor.toString()}::bigint,
          (${input.receivedLocal}::timestamp AT TIME ZONE ${timezone}),
          ${input.collectorAuthUserId}, ${input.siteId}
        )`;
  await insertPayment;

  return { paymentId, periodId, amountMinor: input.amountMinor };
}

async function reversePayment(input: {
  organizationId: string;
  payment: SeedPaymentResult;
  reversedByAuthUserId: string;
  reversedLocal: string;
  timezone?: string;
  bypassProjectionTrigger?: boolean;
}): Promise<{ reversalId: string; settlementId: string }> {
  const timezone = input.timezone ?? CASABLANCA;
  const settlementId = newId();
  const reversalId = newId();
  await admin`INSERT INTO app.period_settlements(
      id, organization_id, membership_period_id, payment_id
    ) VALUES (
      ${settlementId}, ${input.organizationId}, ${input.payment.periodId}, ${input.payment.paymentId}
    )`;
  const insertReversal = input.bypassProjectionTrigger
    ? admin.begin(async (tx) => {
        await tx.unsafe('SET LOCAL session_replication_role = replica');
        await tx`INSERT INTO app.payment_reversals(
            id, organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at
          ) VALUES (
            ${reversalId}, ${input.organizationId}, ${input.payment.paymentId},
            ${input.reversedByAuthUserId}, 'Projection test reversal',
            (${input.reversedLocal}::timestamp AT TIME ZONE ${timezone})
          )`;
      })
    : admin`INSERT INTO app.payment_reversals(
          id, organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at
        ) VALUES (
          ${reversalId}, ${input.organizationId}, ${input.payment.paymentId},
          ${input.reversedByAuthUserId}, 'Projection test reversal',
          (${input.reversedLocal}::timestamp AT TIME ZONE ${timezone})
        )`;
  await insertReversal;
  return { reversalId, settlementId };
}

async function insertRuntimePayment(
  db: DatabaseService,
  input: {
    paymentId: string;
    organizationId: string;
    periodId: string;
    amountMinor: bigint;
    siteId: string;
    actorAuthUserId: string;
    receivedAt?: SQL;
    backdateReason?: string;
  },
): Promise<void> {
  const receivedAt = input.receivedAt ?? sql`now()`;
  const backdateReason = input.backdateReason ?? null;
  await db.withIdentityWrite(input.actorAuthUserId, tx => tx.execute(sql`
    INSERT INTO app.payments(
      id, organization_id, membership_period_id, amount_minor,
      received_at, recorded_by_auth_user_id, collected_site_id, backdate_reason
    ) VALUES (
      ${input.paymentId}, ${input.organizationId}, ${input.periodId},
      ${input.amountMinor.toString()}::bigint, ${receivedAt},
      ${input.actorAuthUserId}, ${input.siteId}, ${backdateReason}
    )`));
}

async function insertRuntimeReversal(
  db: DatabaseService,
  input: {
    organizationId: string;
    paymentId: string;
    actorAuthUserId: string;
  },
): Promise<void> {
  await db.withIdentityWrite(input.actorAuthUserId, tx => tx.execute(sql`
    INSERT INTO app.payment_reversals(
      organization_id, payment_id, reversed_by_auth_user_id, reason
    ) VALUES (
      ${input.organizationId}, ${input.paymentId},
      ${input.actorAuthUserId}, 'Runtime projection reversal'
    )`));
}

function utcBoundaryYesterday(): SQL {
  return sql`((date_trunc('day', now() AT TIME ZONE 'UTC') - interval '1 day') + interval '20 hours') AT TIME ZONE 'UTC'`;
}

async function expectedProjectionFromSource(organizationId: string, siteId: string) {
  const payments = await admin`
    SELECT payment.recorded_by_auth_user_id,
      payment.amount_minor::text AS amount_minor,
      (payment.received_at AT TIME ZONE site.timezone)::date::text AS received_day,
      EXISTS (
        SELECT 1
        FROM app.payment_reversals reversal
        WHERE reversal.organization_id = payment.organization_id
          AND reversal.payment_id = payment.id
      ) AS reversed
    FROM app.payments payment
    JOIN app.sites site
      ON site.organization_id = payment.organization_id
     AND site.id = payment.collected_site_id
    WHERE payment.organization_id = ${organizationId}
      AND payment.collected_site_id = ${siteId}`;
  const reversals = await admin`
    SELECT payment.recorded_by_auth_user_id,
      payment.amount_minor::text AS amount_minor,
      (reversal.reversed_at AT TIME ZONE site.timezone)::date::text AS reversal_day
    FROM app.payment_reversals reversal
    JOIN app.payments payment
      ON payment.organization_id = reversal.organization_id
     AND payment.id = reversal.payment_id
    JOIN app.sites site
      ON site.organization_id = payment.organization_id
     AND site.id = payment.collected_site_id
    WHERE payment.organization_id = ${organizationId}
      AND payment.collected_site_id = ${siteId}`;
  const buckets = new Map<string, {
    eventDay: string;
    collector: string;
    netCount: bigint;
    netAmount: bigint;
    reversedCount: bigint;
    reversedAmount: bigint;
  }>();
  const bucket = (eventDay: string, collector: string) => {
    const key = `${eventDay}|${collector}`;
    let entry = buckets.get(key);
    if (!entry) {
      entry = {
        eventDay,
        collector,
        netCount: 0n,
        netAmount: 0n,
        reversedCount: 0n,
        reversedAmount: 0n,
      };
      buckets.set(key, entry);
    }
    return entry;
  };
  for (const payment of payments) {
    const entry = bucket(String(payment.received_day), String(payment.recorded_by_auth_user_id));
    if (!payment.reversed) {
      entry.netCount += 1n;
      entry.netAmount += BigInt(String(payment.amount_minor));
    }
  }
  for (const reversal of reversals) {
    const entry = bucket(String(reversal.reversal_day), String(reversal.recorded_by_auth_user_id));
    entry.reversedCount += 1n;
    entry.reversedAmount += BigInt(String(reversal.amount_minor));
  }
  return [...buckets.values()]
    .sort((left, right) => left.eventDay.localeCompare(right.eventDay)
      || left.collector.localeCompare(right.collector))
    .map(entry => ({
      eventDay: entry.eventDay,
      collector: entry.collector,
      netCount: entry.netCount.toString(),
      netAmount: entry.netAmount.toString(),
      reversedCount: entry.reversedCount.toString(),
      reversedAmount: entry.reversedAmount.toString(),
    }));
}

async function createSite(organizationId: string, siteId: string, timezone = CASABLANCA): Promise<void> {
  await admin`INSERT INTO app.sites(id, organization_id, name, timezone)
    VALUES (${siteId}, ${organizationId}, 'Projection site', ${timezone})`;
}

async function projectionDaily(organizationId: string, siteId: string) {
  const rows = await admin`
    SELECT event_day::text AS event_day,
      collector_auth_user_id,
      net_count::text AS net_count,
      net_amount_minor::text AS net_amount_minor,
      reversed_count::text AS reversed_count,
      reversed_amount_minor::text AS reversed_amount_minor
    FROM app.dashboard_cash_daily
    WHERE organization_id = ${organizationId}
      AND site_id = ${siteId}
    ORDER BY event_day, collector_auth_user_id`;
  return rows.map(row => ({
    eventDay: row.event_day as string,
    collector: row.collector_auth_user_id as string,
    netCount: row.net_count as string,
    netAmount: row.net_amount_minor as string,
    reversedCount: row.reversed_count as string,
    reversedAmount: row.reversed_amount_minor as string,
  }));
}

async function cancellationDays(organizationId: string, siteId: string) {
  return (await admin`
    SELECT event_day::text AS day, collector_auth_user_id AS collector,
      cancelled_later_count::text AS "laterCount", cancelled_later_amount_minor::text AS "laterAmount",
      prior_reversed_amount_minor::text AS "priorAmount"
    FROM app.dashboard_cash_daily
    WHERE organization_id = ${organizationId} AND site_id = ${siteId}
      AND (cancelled_later_count > 0 OR cancelled_later_amount_minor > 0 OR prior_reversed_amount_minor > 0)
    ORDER BY event_day, collector_auth_user_id`).map(row => ({ ...row }));
}

async function expectedCancellationDays(organizationId: string, siteId: string) {
  return (await admin`
    WITH cancelled AS (
      SELECT payment.recorded_by_auth_user_id AS collector, payment.amount_minor AS amount,
        (payment.received_at AT TIME ZONE site.timezone)::date AS received_day,
        (reversal.reversed_at AT TIME ZONE site.timezone)::date AS reversal_day
      FROM app.payment_reversals reversal
      JOIN app.payments payment ON payment.id = reversal.payment_id
      JOIN app.sites site ON site.id = payment.collected_site_id
      WHERE payment.organization_id = ${organizationId} AND payment.collected_site_id = ${siteId}
    ), days AS (
      SELECT received_day AS day, collector, 1 AS later, amount AS later_amount, 0 AS prior_amount
      FROM cancelled WHERE received_day <> reversal_day
      UNION ALL
      SELECT reversal_day, collector, 0, 0, amount FROM cancelled WHERE received_day <> reversal_day
    )
    SELECT day::text, collector, sum(later)::text AS "laterCount", sum(later_amount)::text AS "laterAmount",
      sum(prior_amount)::text AS "priorAmount"
    FROM days GROUP BY days.day, collector ORDER BY days.day, collector`).map(row => ({ ...row }));
}

async function projectionCollectors(organizationId: string, siteId: string): Promise<string[]> {
  const rows = await admin`
    SELECT collector_auth_user_id
    FROM app.dashboard_cash_collectors
    WHERE organization_id = ${organizationId}
      AND site_id = ${siteId}
    ORDER BY collector_auth_user_id`;
  return rows.map(row => row.collector_auth_user_id as string);
}

async function siteState(organizationId: string, siteId: string) {
  const [row] = await admin`
    SELECT ready, rebuilt_at
    FROM app.dashboard_cash_site_state
    WHERE organization_id = ${organizationId}
      AND site_id = ${siteId}`;
  return row as { ready: boolean; rebuilt_at: Date } | undefined;
}

function siteIds(rows: Array<Record<string, unknown>>): string[] {
  return rows.map(row => String(row['site_id'])).sort();
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template', observer: true, runtimeConnections: 4 });
  admin = harness.admin;
  database = harness.database;
  await admin`INSERT INTO app.organizations(id, name, slug, status)
    VALUES (${mechanicsOrg}, 'Mechanics', 'mechanics-scope', 'active')`;
  mechanicsOwner = newId();
  await ensureAuthUser(mechanicsOwner);
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role)
    VALUES (${newId()}, ${mechanicsOrg}, ${mechanicsOwner}, 'owner')`;
}, 180000);

afterAll(async () => {
  if (harness) await harness.close();
});

it('maintains exact daily counters through payments, same-day reversals and cross-day reversals', async () => {
  const site = newId();
  const collectorA = newId();
  const collectorB = newId();
  const collectorC = newId();
  await createSite(mechanicsOrg, site);

  const crossDay = await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collectorA,
    amountMinor: 35000n, receivedLocal: '2026-12-10 12:00:00',
  });
  await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collectorA,
    amountMinor: 45000n, receivedLocal: '2026-12-10 14:00:00',
  });
  await reversePayment({
    organizationId: mechanicsOrg, payment: crossDay, reversedByAuthUserId: collectorA,
    reversedLocal: '2026-12-12 09:00:00',
  });

  const sameDay = await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collectorA,
    amountMinor: 25000n, receivedLocal: '2026-12-15 10:00:00',
  });
  await reversePayment({
    organizationId: mechanicsOrg, payment: sameDay, reversedByAuthUserId: collectorA,
    reversedLocal: '2026-12-15 18:00:00',
  });

  const fullyReversed = await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collectorC,
    amountMinor: 15000n, receivedLocal: '2026-12-11 08:00:00',
  });
  await reversePayment({
    organizationId: mechanicsOrg, payment: fullyReversed, reversedByAuthUserId: collectorC,
    reversedLocal: '2026-12-13 08:00:00',
  });

  const largeOne = 9007199254740993n;
  const largeTwo = 9223372036854775807n;
  await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collectorB,
    amountMinor: largeOne, receivedLocal: '2026-12-10 08:00:00',
  });
  await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collectorB,
    amountMinor: largeTwo, receivedLocal: '2026-12-10 09:00:00',
  });

  expect(await projectionDaily(mechanicsOrg, site)).toEqual([
    {
      eventDay: '2026-12-10', collector: collectorA,
      netCount: '1', netAmount: '45000',
      reversedCount: '0', reversedAmount: '0',
    },
    {
      eventDay: '2026-12-10', collector: collectorB,
      netCount: '2', netAmount: (largeOne + largeTwo).toString(),
      reversedCount: '0', reversedAmount: '0',
    },
    {
      eventDay: '2026-12-11', collector: collectorC,
      netCount: '0', netAmount: '0',
      reversedCount: '0', reversedAmount: '0',
    },
    {
      eventDay: '2026-12-12', collector: collectorA,
      netCount: '0', netAmount: '0',
      reversedCount: '1', reversedAmount: '35000',
    },
    {
      eventDay: '2026-12-13', collector: collectorC,
      netCount: '0', netAmount: '0',
      reversedCount: '1', reversedAmount: '15000',
    },
    {
      eventDay: '2026-12-15', collector: collectorA,
      netCount: '0', netAmount: '0',
      reversedCount: '1', reversedAmount: '25000',
    },
  ]);
  const days = [
    { day: '2026-12-10', collector: collectorA, laterCount: '1', laterAmount: '35000', priorAmount: '0' },
    { day: '2026-12-11', collector: collectorC, laterCount: '1', laterAmount: '15000', priorAmount: '0' },
    { day: '2026-12-12', collector: collectorA, laterCount: '0', laterAmount: '0', priorAmount: '35000' },
    { day: '2026-12-13', collector: collectorC, laterCount: '0', laterAmount: '0', priorAmount: '15000' },
  ];
  expect(await cancellationDays(mechanicsOrg, site)).toEqual(days);
  expect(await expectedCancellationDays(mechanicsOrg, site)).toEqual(days);
  await admin`SELECT private.rebuild_dashboard_cash_site(${mechanicsOrg}, ${site})`;
  expect(await cancellationDays(mechanicsOrg, site)).toEqual(days);
  expect(await projectionCollectors(mechanicsOrg, site)).toEqual(
    [collectorA, collectorB, collectorC].sort(),
  );
  expect((await siteState(mechanicsOrg, site))?.ready).toBe(true);
});

it('does not mutate projection counters for unready sites or a missing state row', async () => {
  const site = newId();
  const collector = newId();
  const newCollector = newId();
  const missingStateCollector = newId();
  await createSite(mechanicsOrg, site);

  const first = await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collector,
    amountMinor: 10000n, receivedLocal: '2026-12-01 12:00:00',
  });
  await admin`UPDATE app.dashboard_cash_site_state
    SET ready = false
    WHERE organization_id = ${mechanicsOrg} AND site_id = ${site}`;

  await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: newCollector,
    amountMinor: 20000n, receivedLocal: '2026-12-01 13:00:00',
  });
  await reversePayment({
    organizationId: mechanicsOrg, payment: first, reversedByAuthUserId: collector,
    reversedLocal: '2026-12-01 15:00:00',
  });
  await admin`DELETE FROM app.dashboard_cash_site_state
    WHERE organization_id = ${mechanicsOrg} AND site_id = ${site}`;
  await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: missingStateCollector,
    amountMinor: 30000n, receivedLocal: '2026-12-01 16:00:00',
  });

  expect(await projectionDaily(mechanicsOrg, site)).toEqual([{
    eventDay: '2026-12-01', collector,
    netCount: '1', netAmount: '10000',
    reversedCount: '0', reversedAmount: '0',
  }]);
  expect(await projectionCollectors(mechanicsOrg, site)).toEqual([collector]);
  expect(await siteState(mechanicsOrg, site)).toBeUndefined();
});

it('rebuilds idempotently, reconciles seeded rows, and rejects a missing site', async () => {
  const site = newId();
  const collectorOne = newId();
  const collectorTwo = newId();
  const collectorThree = newId();
  await createSite(mechanicsOrg, site);
  await admin`UPDATE app.dashboard_cash_site_state
    SET ready = false
    WHERE organization_id = ${mechanicsOrg} AND site_id = ${site}`;

  await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collectorOne,
    amountMinor: 10000n, receivedLocal: '2026-12-10 10:00:00',
  });
  const crossDay = await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collectorOne,
    amountMinor: 20000n, receivedLocal: '2026-12-10 11:00:00',
  });
  await reversePayment({
    organizationId: mechanicsOrg, payment: crossDay, reversedByAuthUserId: collectorOne,
    reversedLocal: '2026-12-12 11:00:00',
  });
  const zeroOriginalDay = await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collectorThree,
    amountMinor: 40000n, receivedLocal: '2026-12-11 10:00:00',
  });
  await reversePayment({
    organizationId: mechanicsOrg, payment: zeroOriginalDay, reversedByAuthUserId: collectorThree,
    reversedLocal: '2026-12-13 10:00:00',
  });
  const sameDay = await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collectorTwo,
    amountMinor: 30000n, receivedLocal: '2026-12-15 10:00:00',
  });
  await reversePayment({
    organizationId: mechanicsOrg, payment: sameDay, reversedByAuthUserId: collectorTwo,
    reversedLocal: '2026-12-15 12:00:00',
  });

  expect(await projectionDaily(mechanicsOrg, site)).toEqual([]);
  expect((await siteState(mechanicsOrg, site))?.ready).toBe(false);

  await admin`SELECT private.rebuild_dashboard_cash_site(${mechanicsOrg}, ${site})`;
  const expected = [
    {
      eventDay: '2026-12-10', collector: collectorOne,
      netCount: '1', netAmount: '10000',
      reversedCount: '0', reversedAmount: '0',
    },
    {
      eventDay: '2026-12-11', collector: collectorThree,
      netCount: '0', netAmount: '0',
      reversedCount: '0', reversedAmount: '0',
    },
    {
      eventDay: '2026-12-12', collector: collectorOne,
      netCount: '0', netAmount: '0',
      reversedCount: '1', reversedAmount: '20000',
    },
    {
      eventDay: '2026-12-13', collector: collectorThree,
      netCount: '0', netAmount: '0',
      reversedCount: '1', reversedAmount: '40000',
    },
    {
      eventDay: '2026-12-15', collector: collectorTwo,
      netCount: '0', netAmount: '0',
      reversedCount: '1', reversedAmount: '30000',
    },
  ];
  expect(await projectionDaily(mechanicsOrg, site)).toEqual(expected);
  const firstState = await siteState(mechanicsOrg, site);
  expect(firstState?.ready).toBe(true);
  expect(firstState?.rebuilt_at).toBeInstanceOf(Date);

  await admin`SELECT private.rebuild_dashboard_cash_site(${mechanicsOrg}, ${site})`;
  expect(await projectionDaily(mechanicsOrg, site)).toEqual(expected);
  const secondState = await siteState(mechanicsOrg, site);
  expect(secondState?.ready).toBe(true);
  expect(secondState!.rebuilt_at.getTime()).toBeGreaterThanOrEqual(firstState!.rebuilt_at.getTime());

  await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collectorOne,
    amountMinor: 50000n, receivedLocal: '2026-12-10 12:00:00', bypassProjectionTrigger: true,
  });
  expect(await projectionDaily(mechanicsOrg, site)).toEqual(expected);

  await admin`SELECT private.rebuild_dashboard_cash_site(${mechanicsOrg}, ${site})`;
  expect(await projectionDaily(mechanicsOrg, site)).toEqual([
    {
      eventDay: '2026-12-10', collector: collectorOne,
      netCount: '2', netAmount: '60000',
      reversedCount: '0', reversedAmount: '0',
    },
    ...expected.slice(1),
  ]);

  const missingSite = await admin`SELECT private.rebuild_dashboard_cash_site(${mechanicsOrg}, ${newId()})`
    .then(() => undefined, (error: unknown) => error);
  expectDatabaseCode(missingSite, '23503');
});

it('rebuilds the projection for the site-local dates when the site timezone changes', async () => {
  const site = newId();
  const collector = newId();
  await createSite(mechanicsOrg, site, 'UTC');

  await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collector,
    amountMinor: 10000n, receivedLocal: '2026-12-10 20:00:00', timezone: 'UTC',
  });
  expect(await projectionDaily(mechanicsOrg, site)).toEqual([{
    eventDay: '2026-12-10', collector,
    netCount: '1', netAmount: '10000',
    reversedCount: '0', reversedAmount: '0',
  }]);

  await admin`UPDATE app.sites
    SET timezone = 'Asia/Tokyo'
    WHERE organization_id = ${mechanicsOrg} AND id = ${site}`;
  expect(await projectionDaily(mechanicsOrg, site)).toEqual([{
    eventDay: '2026-12-11', collector,
    netCount: '1', netAmount: '10000',
    reversedCount: '0', reversedAmount: '0',
  }]);
  expect((await siteState(mechanicsOrg, site))?.ready).toBe(true);
});

it('preserves unready rollback state across a timezone rebuild while updating site-local buckets', async () => {
  const site = newId();
  const collector = newId();
  await createSite(mechanicsOrg, site, 'UTC');

  await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collector,
    amountMinor: 10000n, receivedLocal: '2026-12-10 20:00:00', timezone: 'UTC',
  });
  await admin`UPDATE app.dashboard_cash_site_state
    SET ready = false
    WHERE organization_id = ${mechanicsOrg} AND site_id = ${site}`;

  await admin`UPDATE app.sites
    SET timezone = 'Asia/Tokyo'
    WHERE organization_id = ${mechanicsOrg} AND id = ${site}`;

  expect((await siteState(mechanicsOrg, site))?.ready).toBe(false);
  expect(await projectionDaily(mechanicsOrg, site)).toEqual([{
    eventDay: '2026-12-11', collector,
    netCount: '1', netAmount: '10000',
    reversedCount: '0', reversedAmount: '0',
  }]);

  const missingStateSite = newId();
  const missingStateCollector = newId();
  await createSite(mechanicsOrg, missingStateSite, 'UTC');
  await seedPayment({
    organizationId: mechanicsOrg, siteId: missingStateSite, collectorAuthUserId: missingStateCollector,
    amountMinor: 20000n, receivedLocal: '2026-12-10 20:00:00', timezone: 'UTC',
  });
  await admin`DELETE FROM app.dashboard_cash_site_state
    WHERE organization_id = ${mechanicsOrg} AND site_id = ${missingStateSite}`;
  await admin`UPDATE app.sites
    SET timezone = 'Asia/Tokyo'
    WHERE organization_id = ${mechanicsOrg} AND id = ${missingStateSite}`;

  expect((await siteState(mechanicsOrg, missingStateSite))?.ready).toBe(false);
  expect(await projectionDaily(mechanicsOrg, missingStateSite)).toEqual([{
    eventDay: '2026-12-11', collector: missingStateCollector,
    netCount: '1', netAmount: '20000',
    reversedCount: '0', reversedAmount: '0',
  }]);
});

it('serializes payment projection writes behind the per-site advisory lock until the site is ready', async () => {
  if (!harness?.observer) throw new Error('Missing observer connection');
  const observer = harness.observer;
  const site = newId();
  await createSite(mechanicsOrg, site);
  const { periodId } = await seedBillingPeriod({
    organizationId: mechanicsOrg,
    siteId: site,
    collectorAuthUserId: mechanicsOwner,
    amountMinor: 50000n,
  });
  await admin`UPDATE app.dashboard_cash_site_state
    SET ready = false
    WHERE organization_id = ${mechanicsOrg} AND site_id = ${site}`;

  const lockKey = `gymtrack:dashboard_cash:${mechanicsOrg}:${site}`;
  let announceLocked!: () => void;
  let releaseLock!: () => void;
  const locked = new Promise<void>((resolve) => { announceLocked = resolve; });
  const released = new Promise<void>((resolve) => { releaseLock = resolve; });
  const lockHolder = observer.begin(async (tx) => {
    await tx`SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${lockKey}, 0))`;
    announceLocked();
    await released;
    await tx`UPDATE app.dashboard_cash_site_state
      SET ready = true, rebuilt_at = pg_catalog.now()
      WHERE organization_id = ${mechanicsOrg} AND site_id = ${site}`;
  });
  await locked;

  const paymentId = newId();
  let completed = false;
  const pendingInsert = database.withIdentityWrite(mechanicsOwner, tx => tx.execute(sql`
    INSERT INTO app.payments(
      id, organization_id, membership_period_id, amount_minor,
      received_at, recorded_by_auth_user_id, collected_site_id
    ) VALUES (
      ${paymentId}, ${mechanicsOrg}, ${periodId}, ${50000n.toString()}::bigint,
      now(), ${mechanicsOwner}, ${site}
    )`)).then((result) => {
      completed = true;
      return result;
    });
  let waiting = false;
  let completedWhileBlocked = false;
  let insertFailure: unknown;
  let holderFailure: unknown;
  try {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !waiting) {
      const [row] = await admin`SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE datname = current_database()
          AND usename = 'gymtrack_runtime'
          AND wait_event_type = 'Lock'
          AND wait_event = 'advisory'`;
      waiting = Number(row.count) > 0;
    }
    completedWhileBlocked = completed;
  } finally {
    releaseLock();
    const [insertOutcome, holderOutcome] = await Promise.allSettled([pendingInsert, lockHolder]);
    if (insertOutcome.status === 'rejected') insertFailure = insertOutcome.reason;
    if (holderOutcome.status === 'rejected') holderFailure = holderOutcome.reason;
  }
  if (holderFailure !== undefined) throw holderFailure;
  if (insertFailure !== undefined) throw insertFailure;
  expect(waiting).toBe(true);
  expect(completedWhileBlocked).toBe(false);

  const [payment] = await admin`SELECT (received_at AT TIME ZONE ${CASABLANCA})::date::text AS day
    FROM app.payments WHERE id = ${paymentId}`;
  expect(await projectionDaily(mechanicsOrg, site)).toEqual([{
    eventDay: payment.day as string,
    collector: mechanicsOwner,
    netCount: '1',
    netAmount: '50000',
    reversedCount: '0',
    reversedAmount: '0',
  }]);
  expect((await siteState(mechanicsOrg, site))?.ready).toBe(true);
});

it('serializes a payment behind an in-flight timezone rebuild until the rebuild commits', async () => {
  if (!harness?.observer) throw new Error('Missing observer connection');
  const observer = harness.observer;
  const site = newId();
  await createSite(mechanicsOrg, site, 'UTC');
  await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: mechanicsOwner,
    amountMinor: 10000n, receivedLocal: '2026-12-10 20:00:00', timezone: 'UTC',
  });
  const { periodId } = await seedBillingPeriod({
    organizationId: mechanicsOrg,
    siteId: site,
    collectorAuthUserId: mechanicsOwner,
    amountMinor: 20000n,
  });

  let announceUpdated!: () => void;
  let releaseUpdate!: () => void;
  const updated = new Promise<void>((resolve) => { announceUpdated = resolve; });
  const released = new Promise<void>((resolve) => { releaseUpdate = resolve; });
  const timezoneUpdate = observer.begin(async (tx) => {
    await tx`UPDATE app.sites
      SET timezone = 'Asia/Tokyo'
      WHERE organization_id = ${mechanicsOrg} AND id = ${site}`;
    announceUpdated();
    await released;
  });
  await updated;

  const paymentId = newId();
  let completed = false;
  const pendingInsert = insertRuntimePayment(runtimeConnection(1), {
    paymentId,
    organizationId: mechanicsOrg,
    periodId,
    amountMinor: 20000n,
    siteId: site,
    actorAuthUserId: mechanicsOwner,
    receivedAt: utcBoundaryYesterday(),
    backdateReason: 'Projection timezone concurrency test',
  }).then(() => { completed = true; });
  let waiting = false;
  let completedWhileBlocked = false;
  let insertFailure: unknown;
  let updateFailure: unknown;
  try {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !waiting) {
      const [row] = await admin`SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE datname = current_database()
          AND usename = 'gymtrack_runtime'
          AND wait_event_type = 'Lock'
          AND wait_event = 'advisory'`;
      waiting = Number(row.count) > 0;
    }
    completedWhileBlocked = completed;
  } finally {
    releaseUpdate();
    const [insertOutcome, updateOutcome] = await Promise.allSettled([
      pendingInsert, timezoneUpdate,
    ]);
    if (insertOutcome.status === 'rejected') insertFailure = insertOutcome.reason;
    if (updateOutcome.status === 'rejected') updateFailure = updateOutcome.reason;
  }
  if (updateFailure !== undefined) throw updateFailure;
  if (insertFailure !== undefined) throw insertFailure;
  expect(waiting).toBe(true);
  expect(completedWhileBlocked).toBe(false);

  const expected = await expectedProjectionFromSource(mechanicsOrg, site);
  expect(await projectionDaily(mechanicsOrg, site)).toEqual(expected);
  expect(expected).toContainEqual({
    eventDay: '2026-12-11', collector: mechanicsOwner,
    netCount: '1', netAmount: '10000',
    reversedCount: '0', reversedAmount: '0',
  });
  const [inserted] = await admin`SELECT (received_at AT TIME ZONE 'Asia/Tokyo')::date::text AS day
    FROM app.payments WHERE id = ${paymentId}`;
  expect(expected).toContainEqual({
    eventDay: inserted.day as string, collector: mechanicsOwner,
    netCount: '1', netAmount: '20000',
    reversedCount: '0', reversedAmount: '0',
  });
  expect((await siteState(mechanicsOrg, site))?.ready).toBe(true);
});

it('serializes a timezone rebuild behind an in-flight payment until the payment commits', async () => {
  if (!harness?.observer) throw new Error('Missing observer connection');
  const observer = harness.observer;
  const site = newId();
  await createSite(mechanicsOrg, site, 'UTC');
  const { periodId } = await seedBillingPeriod({
    organizationId: mechanicsOrg,
    siteId: site,
    collectorAuthUserId: mechanicsOwner,
    amountMinor: 20000n,
  });

  let announceInserted!: () => void;
  let releasePayment!: () => void;
  const inserted = new Promise<void>((resolve) => { announceInserted = resolve; });
  const released = new Promise<void>((resolve) => { releasePayment = resolve; });
  const paymentId = newId();
  const paymentTx = runtimeConnection(1).withIdentityWrite(mechanicsOwner, async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.payments(
        id, organization_id, membership_period_id, amount_minor,
        received_at, recorded_by_auth_user_id, collected_site_id, backdate_reason
      ) VALUES (
        ${paymentId}, ${mechanicsOrg}, ${periodId}, ${20000n.toString()}::bigint,
        ${utcBoundaryYesterday()}, ${mechanicsOwner}, ${site}, 'Projection timezone concurrency test'
      )`);
    announceInserted();
    await released;
  });
  await inserted;

  let completed = false;
  const timezoneUpdate = observer`UPDATE app.sites
    SET timezone = 'Asia/Tokyo'
    WHERE organization_id = ${mechanicsOrg} AND id = ${site}`.then(() => { completed = true; });
  let waiting = false;
  let completedWhileBlocked = false;
  let paymentFailure: unknown;
  let updateFailure: unknown;
  try {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !waiting) {
      const [row] = await admin`SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE datname = current_database()
          AND usename = 'postgres'
          AND wait_event_type = 'Lock'
          AND wait_event = 'advisory'
          AND query ILIKE '%UPDATE app.sites%'`;
      waiting = Number(row.count) > 0;
    }
    completedWhileBlocked = completed;
  } finally {
    releasePayment();
    const [paymentOutcome, updateOutcome] = await Promise.allSettled([
      paymentTx, timezoneUpdate,
    ]);
    if (paymentOutcome.status === 'rejected') paymentFailure = paymentOutcome.reason;
    if (updateOutcome.status === 'rejected') updateFailure = updateOutcome.reason;
  }
  if (paymentFailure !== undefined) throw paymentFailure;
  if (updateFailure !== undefined) throw updateFailure;
  expect(waiting).toBe(true);
  expect(completedWhileBlocked).toBe(false);

  const expected = await expectedProjectionFromSource(mechanicsOrg, site);
  expect(await projectionDaily(mechanicsOrg, site)).toEqual(expected);
  const [payment] = await admin`SELECT (received_at AT TIME ZONE 'Asia/Tokyo')::date::text AS day
    FROM app.payments WHERE id = ${paymentId}`;
  expect(expected).toEqual([{
    eventDay: payment.day as string, collector: mechanicsOwner,
    netCount: '1', netAmount: '20000',
    reversedCount: '0', reversedAmount: '0',
  }]);
  expect((await siteState(mechanicsOrg, site))?.ready).toBe(true);
});

it('settles concurrent payment, reversal, rebuild and timezone operations with exact buckets', async () => {
  if (!harness?.observer) throw new Error('Missing observer connection');
  const observer = harness.observer;
  const site = newId();
  await createSite(mechanicsOrg, site, 'UTC');
  const rounds = 3;
  const expectedNetAmount = 33000n * BigInt(rounds);
  let expectedReversedAmount = 0n;

  for (let round = 0; round < rounds; round += 1) {
    const targetAmount = 30000n + BigInt(round) * 1000n;
    expectedReversedAmount += targetAmount;
    const target = await seedPayment({
      organizationId: mechanicsOrg,
      siteId: site,
      collectorAuthUserId: mechanicsOwner,
      amountMinor: targetAmount,
      receivedLocal: '2026-12-10 20:00:00',
      timezone: 'UTC',
    });
    await admin`INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
      VALUES (${mechanicsOrg}, ${target.periodId}, ${target.paymentId})`;
    const firstPeriod = await seedBillingPeriod({
      organizationId: mechanicsOrg,
      siteId: site,
      collectorAuthUserId: mechanicsOwner,
      amountMinor: 11000n,
    });
    const secondPeriod = await seedBillingPeriod({
      organizationId: mechanicsOrg,
      siteId: site,
      collectorAuthUserId: mechanicsOwner,
      amountMinor: 22000n,
    });
    const firstPaymentId = newId();
    const secondPaymentId = newId();
    const targetTimezone = round % 2 === 0 ? 'Asia/Tokyo' : 'UTC';

    let start!: () => void;
    const startGate = new Promise<void>((resolve) => { start = resolve; });
    const tasks = [
      async () => {
        await startGate;
        await insertRuntimePayment(runtimeConnection(1), {
          paymentId: firstPaymentId,
          organizationId: mechanicsOrg,
          periodId: firstPeriod.periodId,
          amountMinor: 11000n,
          siteId: site,
          actorAuthUserId: mechanicsOwner,
          receivedAt: utcBoundaryYesterday(),
          backdateReason: 'Projection concurrency test',
        });
      },
      async () => {
        await startGate;
        await insertRuntimePayment(runtimeConnection(2), {
          paymentId: secondPaymentId,
          organizationId: mechanicsOrg,
          periodId: secondPeriod.periodId,
          amountMinor: 22000n,
          siteId: site,
          actorAuthUserId: mechanicsOwner,
          receivedAt: utcBoundaryYesterday(),
          backdateReason: 'Projection concurrency test',
        });
      },
      async () => {
        await startGate;
        await insertRuntimeReversal(runtimeConnection(3), {
          organizationId: mechanicsOrg,
          paymentId: target.paymentId,
          actorAuthUserId: mechanicsOwner,
        });
      },
      async () => {
        await startGate;
        await admin`SELECT private.rebuild_dashboard_cash_site(${mechanicsOrg}, ${site})`;
      },
      async () => {
        await startGate;
        await observer`UPDATE app.sites
          SET timezone = ${targetTimezone}
          WHERE organization_id = ${mechanicsOrg} AND id = ${site}`;
      },
    ];
    const pending = tasks.map(task => task());
    start();
    await Promise.all(pending);
  }

  const expected = await expectedProjectionFromSource(mechanicsOrg, site);
  expect(await projectionDaily(mechanicsOrg, site)).toEqual(expected);
  const projected = await projectionDaily(mechanicsOrg, site);
  expect(projected.reduce((total, row) => total + BigInt(row.netCount), 0n))
    .toBe(BigInt(rounds * 2));
  expect(projected.reduce((total, row) => total + BigInt(row.netAmount), 0n))
    .toBe(expectedNetAmount);
  expect(projected.reduce((total, row) => total + BigInt(row.reversedCount), 0n))
    .toBe(BigInt(rounds));
  expect(projected.reduce((total, row) => total + BigInt(row.reversedAmount), 0n))
    .toBe(expectedReversedAmount);
  const days = await cancellationDays(mechanicsOrg, site);
  expect(days).not.toEqual([]);
  expect(days).toEqual(await expectedCancellationDays(mechanicsOrg, site));
  expect(await projectionCollectors(mechanicsOrg, site)).toEqual([mechanicsOwner]);

  await admin`SELECT private.rebuild_dashboard_cash_site(${mechanicsOrg}, ${site})`;
  expect(await projectionDaily(mechanicsOrg, site)).toEqual(expected);
});

it('buckets payment and reversal days correctly across a DST transition and matches rebuild', async () => {
  const site = newId();
  const newYork = 'America/New_York';
  await createSite(mechanicsOrg, site, newYork);

  const beforeTransition = await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: mechanicsOwner,
    amountMinor: 10000n, receivedLocal: '2026-11-01 03:30:00', timezone: 'UTC',
  });
  await reversePayment({
    organizationId: mechanicsOrg, payment: beforeTransition, reversedByAuthUserId: mechanicsOwner,
    reversedLocal: '2026-11-01 05:30:00', timezone: 'UTC',
  });
  await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: mechanicsOwner,
    amountMinor: 20000n, receivedLocal: '2026-11-01 06:30:00', timezone: 'UTC',
  });
  await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: mechanicsOwner,
    amountMinor: 30000n, receivedLocal: '2026-11-01 04:30:00', timezone: 'UTC',
  });

  const expected = [
    {
      eventDay: '2026-10-31', collector: mechanicsOwner,
      netCount: '0', netAmount: '0',
      reversedCount: '0', reversedAmount: '0',
    },
    {
      eventDay: '2026-11-01', collector: mechanicsOwner,
      netCount: '2', netAmount: '50000',
      reversedCount: '1', reversedAmount: '10000',
    },
  ];
  expect(await projectionDaily(mechanicsOrg, site)).toEqual(expected);
  expect(await expectedProjectionFromSource(mechanicsOrg, site)).toEqual(expected);
  const days = [
    { day: '2026-10-31', collector: mechanicsOwner, laterCount: '1', laterAmount: '10000', priorAmount: '0' },
    { day: '2026-11-01', collector: mechanicsOwner, laterCount: '0', laterAmount: '0', priorAmount: '10000' },
  ];
  expect(await cancellationDays(mechanicsOrg, site)).toEqual(days);
  expect(await expectedCancellationDays(mechanicsOrg, site)).toEqual(days);

  await admin`SELECT private.rebuild_dashboard_cash_site(${mechanicsOrg}, ${site})`;
  expect(await projectionDaily(mechanicsOrg, site)).toEqual(expected);
});

it('does not leak identity or rows across sequential requests on one reused runtime connection', async () => {
  const pooledOrg = id(9100);
  await admin`INSERT INTO app.organizations(id, name, slug, status)
    VALUES (${pooledOrg}, 'Pooled', 'pooled-identity-scope', 'active')`;
  const pooledOwner = newId();
  await ensureAuthUser(pooledOwner);
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role)
    VALUES (${newId()}, ${pooledOrg}, ${pooledOwner}, 'owner')`;
  const mechanicsSite = newId();
  const pooledSite = newId();
  await createSite(mechanicsOrg, mechanicsSite);
  await createSite(pooledOrg, pooledSite);
  const mechanicsPeriod = await seedBillingPeriod({
    organizationId: mechanicsOrg,
    siteId: mechanicsSite,
    collectorAuthUserId: mechanicsOwner,
    amountMinor: 10000n,
  });
  const pooledPeriod = await seedBillingPeriod({
    organizationId: pooledOrg,
    siteId: pooledSite,
    collectorAuthUserId: pooledOwner,
    amountMinor: 20000n,
  });

  const observedPids = new Set<number>();
  const selectSites = (tx: DatabaseTransaction) => tx.execute(sql`
    SELECT site_id
    FROM app.dashboard_cash_daily
    WHERE site_id IN (${mechanicsSite}, ${pooledSite})
    ORDER BY site_id`);
  const actorState = async (tx: DatabaseTransaction) => {
    const rows = await tx.execute(sql`
      SELECT pg_backend_pid()::int AS pid,
        current_setting('gymtrack.auth_user_id', true) AS actor`);
    const row = rows[0] as Record<string, unknown> | undefined;
    const pid = Number(row?.['pid']);
    observedPids.add(pid);
    return { pid, actor: String(row?.['actor']) };
  };

  const mechanicsInsert = newId();
  const first = await database.withIdentityWrite(mechanicsOwner, async (tx) => {
    const state = await actorState(tx);
    await tx.execute(sql`
      INSERT INTO app.payments(
        id, organization_id, membership_period_id, amount_minor,
        received_at, recorded_by_auth_user_id, collected_site_id
      ) VALUES (
        ${mechanicsInsert}, ${mechanicsOrg}, ${mechanicsPeriod.periodId},
        ${10000n.toString()}::bigint, now(), ${mechanicsOwner}, ${mechanicsSite}
      )`);
    return { ...state, sites: siteIds(await selectSites(tx)) };
  });
  expect(first.actor).toBe(mechanicsOwner);
  expect(first.sites).toEqual([mechanicsSite]);

  const pooledInsert = newId();
  const second = await database.withIdentityWrite(pooledOwner, async (tx) => {
    const state = await actorState(tx);
    await tx.execute(sql`
      INSERT INTO app.payments(
        id, organization_id, membership_period_id, amount_minor,
        received_at, recorded_by_auth_user_id, collected_site_id
      ) VALUES (
        ${pooledInsert}, ${pooledOrg}, ${pooledPeriod.periodId},
        ${20000n.toString()}::bigint, now(), ${pooledOwner}, ${pooledSite}
      )`);
    return { ...state, sites: siteIds(await selectSites(tx)) };
  });
  expect(second.actor).toBe(pooledOwner);
  expect(second.sites).toEqual([pooledSite]);

  const readAs = async (identity: string, expectedSites: string[]) => {
    const result = await database.withIdentity(identity, async (tx) => {
      const state = await actorState(tx);
      return { ...state, sites: siteIds(await selectSites(tx)) };
    });
    expect(result.actor).toBe(identity);
    expect(result.sites).toEqual(expectedSites);
    return result;
  };

  await readAs(atlasOwner, []);
  await readAs(atlasManager, []);
  await readAs(mechanicsOwner, [mechanicsSite]);
  await readAs(pooledOwner, [pooledSite]);
  await readAs(mechanicsOwner, [mechanicsSite]);
  expect(observedPids.size).toBe(1);
});

it('rolls back reversal and settlement removal when projection counters are missing or corrupted', async () => {
  const site = newId();
  const collector = newId();
  const secondCollector = newId();
  await createSite(mechanicsOrg, site);

  const missingProjection = await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collector,
    amountMinor: 50000n, receivedLocal: '2026-12-10 10:00:00',
  });
  await admin`INSERT INTO app.period_settlements(
      organization_id, membership_period_id, payment_id
    ) VALUES (
      ${mechanicsOrg}, ${missingProjection.periodId}, ${missingProjection.paymentId}
    )`;
  await admin`DELETE FROM app.dashboard_cash_daily
    WHERE organization_id = ${mechanicsOrg} AND site_id = ${site}
      AND collector_auth_user_id = ${collector}`;
  const missingFail = await admin`INSERT INTO app.payment_reversals(
      organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at
    ) VALUES (
      ${mechanicsOrg}, ${missingProjection.paymentId}, ${collector}, 'Missing projection failure',
      (${'2026-12-12 10:00:00'}::timestamp AT TIME ZONE ${CASABLANCA})
    )`.then(() => undefined, (error: unknown) => error);
  expectDatabaseCode(missingFail, '23514');
  const missingReversals = await admin`SELECT id FROM app.payment_reversals
    WHERE organization_id = ${mechanicsOrg} AND payment_id = ${missingProjection.paymentId}`;
  expect(missingReversals).toHaveLength(0);
  const missingSettlement = await admin`SELECT id FROM app.period_settlements
    WHERE organization_id = ${mechanicsOrg} AND payment_id = ${missingProjection.paymentId}`;
  expect(missingSettlement).toHaveLength(1);
  expect(await projectionDaily(mechanicsOrg, site)).toEqual([]);

  const corrupted = await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: secondCollector,
    amountMinor: 60000n, receivedLocal: '2026-12-11 10:00:00',
  });
  await admin`UPDATE app.dashboard_cash_daily
    SET net_count = 0
    WHERE organization_id = ${mechanicsOrg} AND site_id = ${site}
      AND event_day = '2026-12-11'
      AND collector_auth_user_id = ${secondCollector}`;
  await admin`INSERT INTO app.period_settlements(
      organization_id, membership_period_id, payment_id
    ) VALUES (
      ${mechanicsOrg}, ${corrupted.periodId}, ${corrupted.paymentId}
    )`;
  const corruptedFail = await admin`INSERT INTO app.payment_reversals(
      organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at
    ) VALUES (
      ${mechanicsOrg}, ${corrupted.paymentId}, ${secondCollector}, 'Corrupted projection failure',
      (${'2026-12-12 10:00:00'}::timestamp AT TIME ZONE ${CASABLANCA})
    )`.then(() => undefined, (error: unknown) => error);
  expectDatabaseCode(corruptedFail, '23514');
  const corruptedReversals = await admin`SELECT id FROM app.payment_reversals
    WHERE organization_id = ${mechanicsOrg} AND payment_id = ${corrupted.paymentId}`;
  expect(corruptedReversals).toHaveLength(0);
  const corruptedSettlement = await admin`SELECT id FROM app.period_settlements
    WHERE organization_id = ${mechanicsOrg} AND payment_id = ${corrupted.paymentId}`;
  expect(corruptedSettlement).toHaveLength(1);
  expect(await projectionDaily(mechanicsOrg, site)).toEqual([{
    eventDay: '2026-12-11', collector: secondCollector,
    netCount: '0', netAmount: '60000',
    reversedCount: '0', reversedAmount: '0',
  }]);
});

it('marks pre-existing sites unready and initializes newly inserted sites ready', async () => {
  const isolated = await startCustomerPostgres({ throughVersion: '20261218193644' });
  try {
    const migration = readFileSync(
      new URL('../../../supabase/migrations/20261219090000_dashboard_cash_projection.sql', import.meta.url),
      'utf8',
    );
    await isolated.admin.unsafe(migration);
    const existing = await isolated.admin`
      SELECT site_id, ready
      FROM app.dashboard_cash_site_state
      WHERE organization_id = ${atlas}
      ORDER BY site_id`;
    expect(existing.map(row => ({ site_id: row.site_id, ready: row.ready }))).toEqual(
      [atlasOne, atlasTwo].sort().map(siteId => ({ site_id: siteId, ready: false })),
    );
    const newSite = newId();
    await isolated.admin`INSERT INTO app.sites(id, organization_id, name)
      VALUES (${newSite}, ${atlas}, 'New site')`;
    const [created] = await isolated.admin`
      SELECT ready FROM app.dashboard_cash_site_state
      WHERE organization_id = ${atlas} AND site_id = ${newSite}`;
    expect(created?.ready).toBe(true);
  } finally {
    await isolated.close();
  }
});

it('enforces summary-read RLS and SELECT-only grants under the restricted runtime', async () => {
  const collectorAtlasOne = newId();
  const collectorAtlasTwo = newId();
  const collectorRif = newId();
  const collectorSuspended = newId();
  await seedPayment({
    organizationId: atlas, siteId: atlasOne, collectorAuthUserId: collectorAtlasOne,
    amountMinor: 10000n, receivedLocal: '2026-12-10 12:00:00',
  });
  await seedPayment({
    organizationId: atlas, siteId: atlasTwo, collectorAuthUserId: collectorAtlasTwo,
    amountMinor: 20000n, receivedLocal: '2026-12-10 12:00:00',
  });
  await seedPayment({
    organizationId: rif, siteId: rifOnly, collectorAuthUserId: collectorRif,
    amountMinor: 30000n, receivedLocal: '2026-12-10 12:00:00',
  });
  await seedPayment({
    organizationId: suspendedOrg, siteId: suspendedSite, collectorAuthUserId: collectorSuspended,
    amountMinor: 40000n, receivedLocal: '2026-12-10 12:00:00',
  });

  const summaryRole = newId();
  const noGrantRole = newId();
  const uSummary = newId();
  const uNoGrant = newId();
  const uRevokedMembership = newId();
  const uRevokedAssignment = newId();
  const uGate = newId();
  const uRifOwner = newId();
  await admin`INSERT INTO auth.users(id) VALUES
    (${uSummary}), (${uNoGrant}), (${uRevokedMembership}),
    (${uRevokedAssignment}), (${uGate}), (${uRifOwner})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name) VALUES
    (${summaryRole}, ${atlas}, 'Summary desk'),
    (${noGrantRole}, ${atlas}, 'Collection desk')`;
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
    (${summaryRole}, 'payments.summary.read'),
    (${noGrantRole}, 'payments.collect')`;

  const memberships: Array<{ userId: string; roleId: string | null; legacyRole: string | null }> = [
    { userId: uSummary, roleId: summaryRole, legacyRole: null },
    { userId: uNoGrant, roleId: noGrantRole, legacyRole: null },
    { userId: uRevokedMembership, roleId: summaryRole, legacyRole: null },
    { userId: uRevokedAssignment, roleId: summaryRole, legacyRole: null },
    { userId: uGate, roleId: summaryRole, legacyRole: null },
    { userId: uRifOwner, roleId: null, legacyRole: 'owner' },
  ];
  for (const member of memberships) {
    const organizationId = member.userId === uRifOwner ? rif : atlas;
    const membershipId = newId();
    await admin`INSERT INTO app.staff_memberships(
        id, organization_id, auth_user_id, role, custom_role_id
      ) VALUES (
        ${membershipId}, ${organizationId}, ${member.userId},
        ${member.legacyRole}, ${member.roleId}
      )`;
    if (member.userId !== uRifOwner) {
      await admin`INSERT INTO app.site_assignments(
          id, organization_id, staff_membership_id, site_id
        ) VALUES (
          ${newId()}, ${atlas}, ${membershipId}, ${atlasOne}
        )`;
    }
    if (member.userId === uRevokedMembership) {
      await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${membershipId}`;
    }
    if (member.userId === uRevokedAssignment) {
      await admin`UPDATE app.site_assignments SET revoked_at = now()
        WHERE staff_membership_id = ${membershipId}`;
    }
  }
  await admin`INSERT INTO private.credential_gates(
      auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before
    ) VALUES (
      ${uGate}, 1, 'change_required', ${atlas}, now(), now() + interval '72 hours', now()
    )`;

  const selectCollectors = (identity: string) => database.withIdentity(identity, tx => tx.execute(sql`
    SELECT organization_id, site_id, collector_auth_user_id
    FROM app.dashboard_cash_collectors
    ORDER BY organization_id, site_id, collector_auth_user_id`));
  const selectDaily = (identity: string) => database.withIdentity(identity, tx => tx.execute(sql`
    SELECT organization_id, site_id, event_day, collector_auth_user_id
    FROM app.dashboard_cash_daily
    ORDER BY organization_id, site_id, event_day, collector_auth_user_id`));
  const selectState = (identity: string) => database.withIdentity(identity, tx => tx.execute(sql`
    SELECT organization_id, site_id, ready
    FROM app.dashboard_cash_site_state
    ORDER BY organization_id, site_id`));

  const expectSites = async (identity: string, expected: string[]) => {
    expect(siteIds(await selectCollectors(identity))).toEqual([...expected].sort());
    expect(siteIds(await selectDaily(identity))).toEqual([...expected].sort());
    expect(siteIds(await selectState(identity))).toEqual([...expected].sort());
  };

  await expectSites(atlasOwner, [atlasOne, atlasTwo]);
  await expectSites(uSummary, [atlasOne]);
  await expectSites(uRifOwner, [rifOnly]);
  await expectSites(suspendedOwner, [suspendedSite]);
  for (const denied of [
    atlasManager,
    revokedManager,
    uNoGrant,
    uRevokedMembership,
    uRevokedAssignment,
    uGate,
  ]) {
    await expectSites(denied, []);
  }

  const privileges = await admin`SELECT
    has_table_privilege('gymtrack_runtime', 'app.dashboard_cash_collectors', 'SELECT') AS collectors_select,
    has_table_privilege('gymtrack_runtime', 'app.dashboard_cash_collectors', 'INSERT,UPDATE,DELETE') AS collectors_write,
    has_table_privilege('gymtrack_runtime', 'app.dashboard_cash_daily', 'SELECT') AS daily_select,
    has_table_privilege('gymtrack_runtime', 'app.dashboard_cash_daily', 'INSERT,UPDATE,DELETE') AS daily_write,
    has_table_privilege('gymtrack_runtime', 'app.dashboard_cash_site_state', 'SELECT') AS state_select,
    has_table_privilege('gymtrack_runtime', 'app.dashboard_cash_site_state', 'INSERT,UPDATE,DELETE') AS state_write`;
  expect(privileges).toEqual([{
    collectors_select: true, collectors_write: false,
    daily_select: true, daily_write: false,
    state_select: true, state_write: false,
  }]);

  const deniedStatements = [
    `INSERT INTO app.dashboard_cash_collectors(organization_id, site_id, collector_auth_user_id)
      VALUES ('${atlas}', '${atlasOne}', '${collectorAtlasOne}')`,
    `UPDATE app.dashboard_cash_collectors SET collector_auth_user_id = collector_auth_user_id`,
    'DELETE FROM app.dashboard_cash_collectors',
    `INSERT INTO app.dashboard_cash_daily(organization_id, site_id, event_day, collector_auth_user_id)
      VALUES ('${atlas}', '${atlasOne}', '2026-12-01', '${collectorAtlasOne}')`,
    'UPDATE app.dashboard_cash_daily SET net_count = net_count',
    'DELETE FROM app.dashboard_cash_daily',
    `INSERT INTO app.dashboard_cash_site_state(organization_id, site_id, ready, rebuilt_at)
      VALUES ('${atlas}', '${atlasOne}', true, now())`,
    'UPDATE app.dashboard_cash_site_state SET ready = ready',
    'DELETE FROM app.dashboard_cash_site_state',
  ];
  for (const statement of deniedStatements) {
    const rejected = await database.withIdentityWrite(atlasOwner, tx =>
      tx.execute(sql.raw(statement)),
    ).then(() => undefined, (error: unknown) => error);
    expectDatabaseCode(rejected, '42501');
  }
});

async function netCountsByDay(siteId: string) {
  return (await projectionDaily(mechanicsOrg, siteId)).map(row => [row.eventDay, row.netCount]);
}

async function seedInstants(siteId: string, instants: string[]) {
  const collector = newId();
  const paymentIds: string[] = [];
  for (const instant of instants) {
    const { paymentId } = await seedPayment({
      organizationId: mechanicsOrg, siteId, collectorAuthUserId: collector,
      amountMinor: 10000n, receivedLocal: instant, timezone: 'UTC',
    });
    paymentIds.push(paymentId);
  }
  return paymentIds;
}

it('runs on PostgreSQL time zone data with the current, earlier and unaffected rules', async () => {
  const clock = await import(new URL('../../../scripts/db/morocco-clock.mjs', import.meta.url).href);
  expect(clock.clockMismatches(await clock.postgresLocalTimes(admin))).toEqual([]);
});

it('counts each Casablanca payment on its own day around midnight in stored totals and the Caisse filter', async () => {
  const site = newId();
  await createSite(mechanicsOrg, site);
  await seedInstants(site, [
    '2026-11-30 23:30:00', '2026-12-01 00:30:00',
    '2026-12-13 23:30:00', '2026-12-14 00:30:00',
    '2026-12-21 22:59:00', '2026-12-21 23:00:00', '2026-12-21 23:59:00',
    '2026-12-22 00:00:00', '2026-12-22 00:59:00',
    '2026-12-31 23:30:00', '2027-01-01 00:30:00',
  ]);

  expect(await netCountsByDay(site)).toEqual([
    ['2026-11-30', '1'], ['2026-12-01', '1'],
    ['2026-12-13', '1'], ['2026-12-14', '1'],
    ['2026-12-21', '3'], ['2026-12-22', '2'],
    ['2026-12-31', '1'], ['2027-01-01', '1'],
  ]);
  const caisse = new FinancialReadService(database, RbacRolloutState.disabled());
  for (const [day, count] of [['2026-12-21', 3], ['2026-12-31', 1], ['2027-01-01', 1]] as const) {
    const ledger = await caisse.payments({ id: mechanicsOwner }, mechanicsOrg, {
      limit: 20, offset: 0, siteId: site, receivedFrom: day, receivedTo: day,
    });
    expect(ledger.items).toHaveLength(count);
  }
});

it('moves the Dashboard week and month at Casablanca midnight, not an hour earlier', async () => {
  const [weekSite, monthSite] = [newId(), newId()];
  await createSite(mechanicsOrg, weekSite);
  await createSite(mechanicsOrg, monthSite);
  const [edge] = await admin<{ week: string; weekBefore: string; month: string; monthBefore: string }[]>`
    SELECT to_char(week, 'YYYY-MM-DD HH24:MI:SS') AS week,
      to_char(week - interval '30 minutes', 'YYYY-MM-DD HH24:MI:SS') AS "weekBefore",
      to_char(month, 'YYYY-MM-DD HH24:MI:SS') AS month,
      to_char(month - interval '30 minutes', 'YYYY-MM-DD HH24:MI:SS') AS "monthBefore"
    FROM (SELECT date_trunc('week', now() AT TIME ZONE 'UTC') AS week,
      date_trunc('month', now() AT TIME ZONE 'UTC') AS month) AS starts`;
  await seedInstants(weekSite, [edge.weekBefore, edge.week]);
  await seedInstants(monthSite, [edge.monthBefore, edge.month]);

  const summary = await new FinancialReadService(database, RbacRolloutState.disabled())
    .summary({ id: mechanicsOwner }, mechanicsOrg);
  const totals = (siteId: string) => summary.sites.find(site => site.siteId === siteId);
  expect(totals(weekSite)?.week.count).toBe(1);
  expect(totals(monthSite)?.month.count).toBe(1);
});

it('keeps historical days and the order of the hour repeated on 20 September 2026', async () => {
  const site = newId();
  await createSite(mechanicsOrg, site);
  const seeded = await seedInstants(site, [
    '2018-01-15 23:30:00', '2018-07-15 23:30:00', '2026-02-20 23:30:00', '2026-07-01 23:30:00',
    '2026-09-19 22:59:00', '2026-09-19 23:00:00',
    '2026-09-20 00:30:00', '2026-09-20 01:30:00', '2026-09-20 02:30:00',
  ]);

  expect(await netCountsByDay(site)).toEqual([
    ['2018-01-15', '1'], ['2018-07-16', '1'], ['2026-02-20', '1'], ['2026-07-02', '1'],
    ['2026-09-19', '1'], ['2026-09-20', '4'],
  ]);
  const local = await admin`
    SELECT id, to_char(received_at AT TIME ZONE ${CASABLANCA}, 'HH24:MI') AS time
    FROM app.payments
    WHERE organization_id = ${mechanicsOrg} AND collected_site_id = ${site}
      AND received_at >= '2026-09-20T00:00:00Z'
    ORDER BY received_at`;
  const repeated = seeded.slice(-3);
  expect(local.map(row => [row.id, row.time]))
    .toEqual([[repeated[0], '01:30'], [repeated[1], '01:30'], [repeated[2], '02:30']]);
  const caisse = new FinancialReadService(database, RbacRolloutState.disabled());
  const ledger = await caisse.payments({ id: mechanicsOwner }, mechanicsOrg, {
    limit: 20, offset: 0, siteId: site, receivedFrom: '2026-09-20', receivedTo: '2026-09-20',
  });
  expect(ledger.items.slice(0, 3).map(item => item.id)).toEqual(repeated.toReversed());
});

it('counts a next-day reversal on its own day and gives each site its own day', async () => {
  const casablancaSite = newId();
  const parisSite = newId();
  const collector = newId();
  await createSite(mechanicsOrg, casablancaSite);
  await createSite(mechanicsOrg, parisSite, 'Europe/Paris');

  const monday = await seedPayment({
    organizationId: mechanicsOrg, siteId: casablancaSite, collectorAuthUserId: collector,
    amountMinor: 30000n, receivedLocal: '2026-12-14 23:30:00', timezone: 'UTC',
  });
  await reversePayment({
    organizationId: mechanicsOrg, payment: monday, reversedByAuthUserId: collector,
    reversedLocal: '2026-12-15 23:30:00', timezone: 'UTC',
  });
  await seedInstants(casablancaSite, ['2026-12-31 23:30:00']);
  await seedInstants(parisSite, ['2026-12-31 23:30:00']);

  expect((await projectionDaily(mechanicsOrg, casablancaSite))
    .map(row => [row.eventDay, row.netCount, row.reversedCount])).toEqual([
    ['2026-12-14', '0', '0'], ['2026-12-15', '0', '1'], ['2026-12-31', '1', '0'],
  ]);
  expect(await netCountsByDay(parisSite)).toEqual([['2027-01-01', '1']]);
});

it('finds a late payment stored on the next day, rebuilds its site and then accepts the reversal', async () => {
  const site = newId();
  const collector = newId();
  await createSite(mechanicsOrg, site);
  const late = await seedPayment({
    organizationId: mechanicsOrg, siteId: site, collectorAuthUserId: collector,
    amountMinor: 30000n, receivedLocal: '2026-12-21 23:30:00', timezone: 'UTC',
  });
  await admin`UPDATE app.dashboard_cash_daily SET event_day = '2026-12-22'
    WHERE organization_id = ${mechanicsOrg} AND site_id = ${site}`;
  expect(await projectionDaily(mechanicsOrg, site)).not.toEqual(await expectedProjectionFromSource(mechanicsOrg, site));

  await admin`INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
    VALUES (${mechanicsOrg}, ${late.periodId}, ${late.paymentId})`;
  const reverse = () => admin`INSERT INTO app.payment_reversals(
      organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at
    ) VALUES (
      ${mechanicsOrg}, ${late.paymentId}, ${collector}, 'Late evening correction', '2026-12-22T10:00:00Z'
    )`;
  expectDatabaseCode(await reverse().then(() => undefined, (error: unknown) => error), '23514');

  await admin`SELECT private.rebuild_dashboard_cash_site(${mechanicsOrg}, ${site})`;
  expect(await projectionDaily(mechanicsOrg, site)).toEqual(await expectedProjectionFromSource(mechanicsOrg, site));
  await reverse();
  expect((await projectionDaily(mechanicsOrg, site))
    .map(row => [row.eventDay, row.netCount, row.reversedCount])).toEqual([
    ['2026-12-21', '0', '0'], ['2026-12-22', '0', '1'],
  ]);
});
