import { beforeAll, afterAll, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { startCustomerPostgres } from './support/customer-postgres-harness.js';
import { seedCustomerScopeFixture, customerFixture, id } from './support/customer-test-fixtures.js';

type Harness = Awaited<ReturnType<typeof startCustomerPostgres>>;
const ORG = customerFixture.atlas;
const OWNER = customerFixture.atlasOwner;
const SITE1 = customerFixture.atlasOne;
const SITE2 = customerFixture.atlasTwo;
const CUSTOMER = id(50);
const MEMBERSHIP = id(75);
let harness: Harness;

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'cluster' });
  await harness.admin`
    INSERT INTO app.memberships (id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
    VALUES (${MEMBERSHIP}::uuid, ${ORG}::uuid, ${SITE1}::uuid, ${CUSTOMER}::uuid, ${id(60)}::uuid, '2020-01-01', '7000-01-01', 'active');
  `;
  await harness.admin`
    INSERT INTO app.membership_periods (id, organization_id, site_id, membership_id, customer_id, starts_on, ends_on_exclusive, due_date, status, price_minor)
    SELECT ('00000000-0000-4000-9000-' || lpad(i::text, 12, '0'))::uuid, ${ORG}::uuid,
      ${SITE1}::uuid, ${MEMBERSHIP}::uuid, ${CUSTOMER}::uuid,
      (date '2020-01-01' + ((i-1) || ' months')::interval)::date,
      (date '2020-01-01' + (i || ' months')::interval)::date,
      (date '2020-01-01' + ((i-1) || ' months')::interval)::date,
      'expected', 25000
    FROM generate_series(1, 5000) AS i;
  `;
  await harness.admin`
    INSERT INTO app.payments (id, organization_id, membership_period_id, amount_minor, currency, collected_site_id, recorded_by_auth_user_id, received_at, recorded_at)
    SELECT ('00000000-0000-4000-9100-' || lpad(i::text, 12, '0'))::uuid, ${ORG}::uuid,
      ('00000000-0000-4000-9000-' || lpad(i::text, 12, '0'))::uuid, 25000, 'MAD',
      ${SITE1}::uuid, ${OWNER}::uuid, now(),
      now() - (i || ' seconds')::interval
    FROM generate_series(1, 5000) AS i;
  `;
  await harness.admin`
    INSERT INTO app.period_settlements (id, organization_id, membership_period_id, payment_id)
    SELECT ('00000000-0000-4000-9200-' || lpad(i::text, 12, '0'))::uuid, ${ORG}::uuid,
      ('00000000-0000-4000-9000-' || lpad(i::text, 12, '0'))::uuid,
      ('00000000-0000-4000-9100-' || lpad(i::text, 12, '0'))::uuid
    FROM generate_series(1, 2500) AS i;
  `;
  await harness.admin`
    INSERT INTO app.payment_reversals (id, organization_id, payment_id, reversed_by_auth_user_id, reversed_at, reason)
    SELECT ('00000000-0000-4000-9300-' || lpad(i::text, 12, '0'))::uuid, ${ORG}::uuid,
      ('00000000-0000-4000-9100-' || lpad(i::text, 12, '0'))::uuid, ${OWNER}::uuid, now(), 'test'
    FROM generate_series(1, 500) AS i;
  `;
  for (const t of ['app.membership_periods','app.payments','app.period_settlements','app.payment_reversals','app.sites','app.staff_memberships']) {
    await harness.admin.unsafe(`ANALYZE ${t}`);
  }
}, 300000);

afterAll(async () => { await harness?.close(); }, 120000);

async function runExplain(sqlText: string, params: any[] = []) {
  await harness.admin.unsafe("BEGIN");
  await harness.admin.unsafe(`SET LOCAL ROLE gymtrack_runtime`);
  await harness.admin`SELECT set_config('gymtrack.auth_user_id', ${OWNER}, true)`;
  await harness.admin`SELECT set_config('gymtrack.staff_admin_organization_id', ${ORG}, true)`;
  const rows = await harness.admin.unsafe(`EXPLAIN (ANALYZE, BUFFERS) ${sqlText}`, params);
  await harness.admin.unsafe("ROLLBACK");
  const text = rows.map((r: any) => r['QUERY PLAN']).join('\n');
  const execMatch = text.match(/Execution Time: ([\d.]+) ms/);
  const planningMatch = text.match(/Planning Time: ([\d.]+) ms/);
  const allBuffers = [...text.matchAll(/Buffers: shared hit=(\d+)(?: read=(\d+))?/g)];
  const lastBuf = allBuffers[allBuffers.length - 1];
  return { executionTime: execMatch ? Number(execMatch[1]) : null, planningTime: planningMatch ? Number(planningMatch[1]) : null, buffersHit: lastBuf ? Number(lastBuf[1]) : null, buffersRead: lastBuf ? Number(lastBuf[2] ?? 0) : null, raw: text };
}

function unfilteredSql(limit: number, offset: number) {
  return `SELECT "payments"."id" FROM "app"."payments"
  INNER JOIN "app"."membership_periods" ON ("app"."membership_periods"."organization_id" = "app"."payments"."organization_id" AND "app"."membership_periods"."id" = "app"."payments"."membership_period_id")
  INNER JOIN "app"."sites" ON ("app"."sites"."organization_id" = "app"."membership_periods"."organization_id" AND "app"."sites"."id" = "app"."membership_periods"."site_id")
  INNER JOIN "app"."sites" "collection_site" ON ("collection_site"."organization_id" = "app"."payments"."organization_id" AND "collection_site"."id" = "app"."payments"."collected_site_id")
  LEFT JOIN "app"."period_settlements" ON ("app"."period_settlements"."organization_id" = "app"."membership_periods"."organization_id" AND "app"."period_settlements"."membership_period_id" = "app"."membership_periods"."id")
  LEFT JOIN "app"."payment_reversals" ON ("app"."payment_reversals"."organization_id" = "app"."payments"."organization_id" AND "app"."payment_reversals"."payment_id" = "app"."payments"."id")
  LEFT JOIN "app"."staff_memberships" ON ("app"."staff_memberships"."organization_id" = "app"."payments"."organization_id" AND "app"."staff_memberships"."auth_user_id" = "app"."payments"."recorded_by_auth_user_id" AND "app"."staff_memberships"."revoked_at" IS NULL)
  WHERE "app"."membership_periods"."organization_id" = $1
  ORDER BY "app"."payments"."recorded_at" DESC, "app"."payments"."id" DESC
  LIMIT ${limit + 1} OFFSET ${offset}`;
}

it('explain unfiltered x3', async () => {
  const runs: any[] = [];
  for (let i = 0; i < 2; i++) {
    const r = await runExplain(unfilteredSql(26, 0), [ORG]);
    runs.push(r);
    console.log('UNFILTERED run', i, r.executionTime, r.buffersHit, r.buffersRead);
  }
  writeFileSync('/tmp/opencode/unfiltered-runs.json', JSON.stringify(runs.map(r => ({et: r.executionTime, buf: r.buffersHit, read: r.buffersRead, plan: r.planningTime})), null, 2));
  writeFileSync('/tmp/opencode/unfiltered-plan.txt', runs[0].raw);
}, 300000);

it('explain pagination x3', async () => {
  const runs: any[] = [];
  for (let i = 0; i < 2; i++) {
    const r = await runExplain(unfilteredSql(26, 1000), [ORG]);
    runs.push(r);
    console.log('PAGINATION run', i, r.executionTime, r.buffersHit, r.buffersRead);
  }
  writeFileSync('/tmp/opencode/pagination-runs.json', JSON.stringify(runs.map(r => ({et: r.executionTime, buf: r.buffersHit, read: r.buffersRead, plan: r.planningTime})), null, 2));
  writeFileSync('/tmp/opencode/pagination-plan.txt', runs[0].raw);
}, 300000);

it('explain selective x3', async () => {
  const sqlText = `SELECT "payments"."id" FROM "app"."payments"
  INNER JOIN "app"."membership_periods" ON ("app"."membership_periods"."organization_id" = "app"."payments"."organization_id" AND "app"."membership_periods"."id" = "app"."payments"."membership_period_id")
  INNER JOIN "app"."sites" ON ("app"."sites"."organization_id" = "app"."membership_periods"."organization_id" AND "app"."sites"."id" = "app"."membership_periods"."site_id")
  INNER JOIN "app"."sites" "collection_site" ON ("collection_site"."organization_id" = "app"."payments"."organization_id" AND "collection_site"."id" = "app"."payments"."collected_site_id")
  LEFT JOIN "app"."period_settlements" ON ("app"."period_settlements"."organization_id" = "app"."membership_periods"."organization_id" AND "app"."period_settlements"."membership_period_id" = "app"."membership_periods"."id")
  LEFT JOIN "app"."payment_reversals" ON ("app"."payment_reversals"."organization_id" = "app"."payments"."organization_id" AND "app"."payment_reversals"."payment_id" = "app"."payments"."id")
  LEFT JOIN "app"."staff_memberships" ON ("app"."staff_memberships"."organization_id" = "app"."payments"."organization_id" AND "app"."staff_memberships"."auth_user_id" = "app"."payments"."recorded_by_auth_user_id" AND "app"."staff_memberships"."revoked_at" IS NULL)
  WHERE "app"."membership_periods"."organization_id" = $1
    AND "app"."membership_periods"."site_id" = $2
    AND (CASE WHEN "app"."membership_periods"."status" = 'cancelled' THEN 'cancelled' WHEN "app"."membership_periods"."status" = 'exempt' THEN 'exempt' WHEN "app"."period_settlements"."id" IS NOT NULL THEN 'paid' WHEN "app"."membership_periods"."due_date" < (now() AT TIME ZONE "app"."sites"."timezone")::date THEN 'overdue' ELSE 'unpaid' END) = 'paid'
    AND "app"."payments"."recorded_by_auth_user_id" = $3
    AND ("app"."payments"."received_at" AT TIME ZONE "collection_site"."timezone")::date >= $4::date
    AND ("app"."payments"."received_at" AT TIME ZONE "collection_site"."timezone")::date <= $5::date
  ORDER BY "app"."payments"."recorded_at" DESC, "app"."payments"."id" DESC
  LIMIT ${27} OFFSET ${0}`;
  const runs: any[] = [];
  for (let i = 0; i < 2; i++) {
    const r = await runExplain(sqlText, [ORG, SITE1, OWNER, '2026-01-01', '2026-12-31']);
    runs.push(r);
    console.log('SELECTIVE run', i, r.executionTime, r.buffersHit, r.buffersRead);
  }
  writeFileSync('/tmp/opencode/selective-runs.json', JSON.stringify(runs.map(r => ({et: r.executionTime, buf: r.buffersHit, read: r.buffersRead, plan: r.planningTime})), null, 2));
  writeFileSync('/tmp/opencode/selective-plan.txt', runs[0].raw);
}, 300000);

it('explain scope binding x3', async () => {
  const runs: any[] = [];
  for (let i = 0; i < 2; i++) {
    await harness.admin.unsafe("BEGIN");
    await harness.admin.unsafe(`SET LOCAL ROLE gymtrack_runtime`);
    const start = Date.now();
    await harness.admin`SELECT set_config('gymtrack.staff_admin_organization_id', ${ORG}, true)`;
    const elapsed = Date.now() - start;
    await harness.admin.unsafe("ROLLBACK");
    runs.push(elapsed);
    console.log('SCOPE run', i, elapsed);
  }
  writeFileSync('/tmp/opencode/scope-runs.json', JSON.stringify(runs));
}, 60000);
