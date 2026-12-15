import { customerFixture, id, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';

const { atlas, atlasOwner, atlasManager, dualUser, atlasOne, atlasTwo } = customerFixture;

export async function seedPayments(
  admin: CustomerPostgresHarness['admin'],
  anchor: Date,
  scale: { members: number; payments: number },
  windowShare?: number,
) {
  const anchorIso = anchor.toISOString();
  const windowPermille = windowShare === undefined ? undefined : Math.round(windowShare * 1000);
  await admin.begin(async (sql) => {
    await sql`SET LOCAL session_replication_role = replica`;
    await sql`CREATE FUNCTION pg_temp.perf_uuid(seed text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
      SELECT (substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-4' || substr(h, 14, 3)
        || '-a' || substr(h, 18, 3) || '-' || substr(h, 21, 12))::uuid
      FROM (SELECT md5(seed) AS h) hashed
    $$`;
    await sql`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
      SELECT pg_temp.perf_uuid('perf-customer:' || n), ${atlas},
        CASE WHEN n % 2 = 0 THEN ${atlasOne}::uuid ELSE ${atlasTwo}::uuid END,
        'Perf', 'Member ' || n, 'active'
      FROM generate_series(1, ${scale.members}) n`;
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
          WHEN (g % 1000) < ${windowPermille ?? 0}::int THEN ${anchorIso}::timestamptz
            - (g % 12) * interval '1 day' - (g % 600) * interval '1 minute'
          ELSE ${anchorIso}::timestamptz - interval '40 days'
            - (g % 400) * interval '1 day' - (g % 600) * interval '1 minute' END AS received_at,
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
    await sql`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at,
        recorded_at, recorded_by_auth_user_id, collected_site_id)
      SELECT payment_id, ${atlas}, period_id, 25000, received_at, received_at, collector, site_id FROM perf_payments`;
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

export async function seedTinyPayments(admin: CustomerPostgresHarness['admin']) {
  const rows = [
    { key: 1, site: atlasTwo, customer: id(51), membership: id(71), ago: '90 days', collector: atlasManager, amount: 1100, reversedAgo: undefined },
    { key: 2, site: atlasOne, customer: id(50), membership: id(70), ago: '5 minutes', collector: atlasOwner, amount: 3300, reversedAgo: undefined },
    { key: 3, site: atlasOne, customer: id(50), membership: id(70), ago: '90 days', collector: atlasOwner, amount: 2200, reversedAgo: '1 minute' },
    { key: 4, site: atlasOne, customer: id(50), membership: id(70), ago: '10 days', collector: atlasManager, amount: 4400, reversedAgo: undefined },
  ];
  await admin.begin(async (sql) => {
    await sql`SET LOCAL session_replication_role = replica`;
    for (const row of rows) {
      const periodId = id(900 + row.key);
      const paymentId = id(950 + row.key);
      await sql`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
          starts_on, ends_on_exclusive, due_date, price_minor, status)
        VALUES (${periodId}, ${atlas}, ${row.site}, ${row.customer}, ${row.membership},
          date '2019-01-01' + ${row.key * 40}::int, date '2019-01-01' + ${row.key * 40 + 31}::int,
          date '2019-01-01' + ${row.key * 40}::int, ${row.amount}, 'expected')`;
      await sql`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at,
          recorded_at, recorded_by_auth_user_id, collected_site_id)
        VALUES (${paymentId}, ${atlas}, ${periodId}, ${row.amount}, now() - ${row.ago}::interval,
          now() - ${row.ago}::interval, ${row.collector}, ${row.site})`;
      if (row.reversedAgo !== undefined) {
        await sql`INSERT INTO app.payment_reversals(organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at)
          VALUES (${atlas}, ${paymentId}, ${atlasOwner}, 'tiny fixture', now() - ${row.reversedAgo}::interval)`;
      }
    }
  });
}
