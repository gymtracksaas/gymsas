import { beforeAll, afterAll, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { startCustomerPostgres } from './support/customer-postgres-harness.js';
import { customerFixture, id } from './support/customer-test-fixtures.js';

type Harness = Awaited<ReturnType<typeof startCustomerPostgres>>;
const ORG = customerFixture.atlas;
const OWNER = customerFixture.atlasOwner;
const SITE1 = customerFixture.atlasOne;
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

// Actual compiled Drizzle SQL captured from FinancialReadService.paymentRows (instrumented builder), not handwritten.

const UNFILTERED_SQL = "select \"app\".\"payments\".\"id\", \"app\".\"payments\".\"organization_id\", \"app\".\"payments\".\"membership_period_id\", \"app\".\"payments\".\"amount_minor\", \"app\".\"payments\".\"currency\", \"app\".\"payments\".\"method\", \"app\".\"payments\".\"received_at\", \"app\".\"payments\".\"recorded_at\", \"app\".\"payments\".\"recorded_by_auth_user_id\", \"app\".\"payments\".\"collected_site_id\", \"app\".\"payments\".\"backdate_reason\", \"app\".\"membership_periods\".\"site_id\", \"app\".\"membership_periods\".\"customer_id\", \"app\".\"membership_periods\".\"membership_id\", CASE\n    WHEN \"app\".\"membership_periods\".\"status\" = 'cancelled' THEN 'cancelled'\n    WHEN \"app\".\"membership_periods\".\"status\" = 'exempt' THEN 'exempt'\n    WHEN \"app\".\"period_settlements\".\"id\" IS NOT NULL THEN 'paid'\n    WHEN \"app\".\"membership_periods\".\"due_date\" < (now() AT TIME ZONE \"app\".\"sites\".\"timezone\")::date THEN 'overdue'\n    ELSE 'unpaid' END, \"app\".\"payment_reversals\".\"id\", \"app\".\"payment_reversals\".\"organization_id\", \"app\".\"payment_reversals\".\"payment_id\", \"app\".\"payment_reversals\".\"reversed_by_auth_user_id\", \"app\".\"payment_reversals\".\"reason\", \"app\".\"payment_reversals\".\"reversed_at\", \"app\".\"staff_memberships\".\"contact_email\" from \"app\".\"payments\" inner join \"app\".\"membership_periods\" on (\"app\".\"membership_periods\".\"organization_id\" = \"app\".\"payments\".\"organization_id\" and \"app\".\"membership_periods\".\"id\" = \"app\".\"payments\".\"membership_period_id\") inner join \"app\".\"sites\" on (\"app\".\"sites\".\"organization_id\" = \"app\".\"membership_periods\".\"organization_id\" and \"app\".\"sites\".\"id\" = \"app\".\"membership_periods\".\"site_id\") inner join \"app\".\"sites\" \"collection_site\" on (\"collection_site\".\"organization_id\" = \"app\".\"payments\".\"organization_id\" and \"collection_site\".\"id\" = \"app\".\"payments\".\"collected_site_id\") left join \"app\".\"period_settlements\" on (\"app\".\"period_settlements\".\"organization_id\" = \"app\".\"membership_periods\".\"organization_id\" and \"app\".\"period_settlements\".\"membership_period_id\" = \"app\".\"membership_periods\".\"id\") left join \"app\".\"payment_reversals\" on (\"app\".\"payment_reversals\".\"organization_id\" = \"app\".\"payments\".\"organization_id\" and \"app\".\"payment_reversals\".\"payment_id\" = \"app\".\"payments\".\"id\") left join \"app\".\"staff_memberships\" on (\"app\".\"staff_memberships\".\"organization_id\" = \"app\".\"payments\".\"organization_id\" and \"app\".\"staff_memberships\".\"auth_user_id\" = \"app\".\"payments\".\"recorded_by_auth_user_id\" and \"app\".\"staff_memberships\".\"revoked_at\" is null) where \"app\".\"membership_periods\".\"organization_id\" = $1 order by \"app\".\"payments\".\"recorded_at\" desc, \"app\".\"payments\".\"id\" desc limit $2";
const UNFILTERED_PARAMS = ["00000000-0000-4000-8000-000000000001", 26];

const PAGINATION_SQL = "select \"app\".\"payments\".\"id\", \"app\".\"payments\".\"organization_id\", \"app\".\"payments\".\"membership_period_id\", \"app\".\"payments\".\"amount_minor\", \"app\".\"payments\".\"currency\", \"app\".\"payments\".\"method\", \"app\".\"payments\".\"received_at\", \"app\".\"payments\".\"recorded_at\", \"app\".\"payments\".\"recorded_by_auth_user_id\", \"app\".\"payments\".\"collected_site_id\", \"app\".\"payments\".\"backdate_reason\", \"app\".\"membership_periods\".\"site_id\", \"app\".\"membership_periods\".\"customer_id\", \"app\".\"membership_periods\".\"membership_id\", CASE\n    WHEN \"app\".\"membership_periods\".\"status\" = 'cancelled' THEN 'cancelled'\n    WHEN \"app\".\"membership_periods\".\"status\" = 'exempt' THEN 'exempt'\n    WHEN \"app\".\"period_settlements\".\"id\" IS NOT NULL THEN 'paid'\n    WHEN \"app\".\"membership_periods\".\"due_date\" < (now() AT TIME ZONE \"app\".\"sites\".\"timezone\")::date THEN 'overdue'\n    ELSE 'unpaid' END, \"app\".\"payment_reversals\".\"id\", \"app\".\"payment_reversals\".\"organization_id\", \"app\".\"payment_reversals\".\"payment_id\", \"app\".\"payment_reversals\".\"reversed_by_auth_user_id\", \"app\".\"payment_reversals\".\"reason\", \"app\".\"payment_reversals\".\"reversed_at\", \"app\".\"staff_memberships\".\"contact_email\" from \"app\".\"payments\" inner join \"app\".\"membership_periods\" on (\"app\".\"membership_periods\".\"organization_id\" = \"app\".\"payments\".\"organization_id\" and \"app\".\"membership_periods\".\"id\" = \"app\".\"payments\".\"membership_period_id\") inner join \"app\".\"sites\" on (\"app\".\"sites\".\"organization_id\" = \"app\".\"membership_periods\".\"organization_id\" and \"app\".\"sites\".\"id\" = \"app\".\"membership_periods\".\"site_id\") inner join \"app\".\"sites\" \"collection_site\" on (\"collection_site\".\"organization_id\" = \"app\".\"payments\".\"organization_id\" and \"collection_site\".\"id\" = \"app\".\"payments\".\"collected_site_id\") left join \"app\".\"period_settlements\" on (\"app\".\"period_settlements\".\"organization_id\" = \"app\".\"membership_periods\".\"organization_id\" and \"app\".\"period_settlements\".\"membership_period_id\" = \"app\".\"membership_periods\".\"id\") left join \"app\".\"payment_reversals\" on (\"app\".\"payment_reversals\".\"organization_id\" = \"app\".\"payments\".\"organization_id\" and \"app\".\"payment_reversals\".\"payment_id\" = \"app\".\"payments\".\"id\") left join \"app\".\"staff_memberships\" on (\"app\".\"staff_memberships\".\"organization_id\" = \"app\".\"payments\".\"organization_id\" and \"app\".\"staff_memberships\".\"auth_user_id\" = \"app\".\"payments\".\"recorded_by_auth_user_id\" and \"app\".\"staff_memberships\".\"revoked_at\" is null) where \"app\".\"membership_periods\".\"organization_id\" = $1 order by \"app\".\"payments\".\"recorded_at\" desc, \"app\".\"payments\".\"id\" desc limit $2 offset $3";
const PAGINATION_PARAMS = ["00000000-0000-4000-8000-000000000001", 26, 1000];

const SELECTIVE_SQL = "select \"app\".\"payments\".\"id\", \"app\".\"payments\".\"organization_id\", \"app\".\"payments\".\"membership_period_id\", \"app\".\"payments\".\"amount_minor\", \"app\".\"payments\".\"currency\", \"app\".\"payments\".\"method\", \"app\".\"payments\".\"received_at\", \"app\".\"payments\".\"recorded_at\", \"app\".\"payments\".\"recorded_by_auth_user_id\", \"app\".\"payments\".\"collected_site_id\", \"app\".\"payments\".\"backdate_reason\", \"app\".\"membership_periods\".\"site_id\", \"app\".\"membership_periods\".\"customer_id\", \"app\".\"membership_periods\".\"membership_id\", CASE\n    WHEN \"app\".\"membership_periods\".\"status\" = 'cancelled' THEN 'cancelled'\n    WHEN \"app\".\"membership_periods\".\"status\" = 'exempt' THEN 'exempt'\n    WHEN \"app\".\"period_settlements\".\"id\" IS NOT NULL THEN 'paid'\n    WHEN \"app\".\"membership_periods\".\"due_date\" < (now() AT TIME ZONE \"app\".\"sites\".\"timezone\")::date THEN 'overdue'\n    ELSE 'unpaid' END, \"app\".\"payment_reversals\".\"id\", \"app\".\"payment_reversals\".\"organization_id\", \"app\".\"payment_reversals\".\"payment_id\", \"app\".\"payment_reversals\".\"reversed_by_auth_user_id\", \"app\".\"payment_reversals\".\"reason\", \"app\".\"payment_reversals\".\"reversed_at\", \"app\".\"staff_memberships\".\"contact_email\" from \"app\".\"payments\" inner join \"app\".\"membership_periods\" on (\"app\".\"membership_periods\".\"organization_id\" = \"app\".\"payments\".\"organization_id\" and \"app\".\"membership_periods\".\"id\" = \"app\".\"payments\".\"membership_period_id\") inner join \"app\".\"sites\" on (\"app\".\"sites\".\"organization_id\" = \"app\".\"membership_periods\".\"organization_id\" and \"app\".\"sites\".\"id\" = \"app\".\"membership_periods\".\"site_id\") inner join \"app\".\"sites\" \"collection_site\" on (\"collection_site\".\"organization_id\" = \"app\".\"payments\".\"organization_id\" and \"collection_site\".\"id\" = \"app\".\"payments\".\"collected_site_id\") left join \"app\".\"period_settlements\" on (\"app\".\"period_settlements\".\"organization_id\" = \"app\".\"membership_periods\".\"organization_id\" and \"app\".\"period_settlements\".\"membership_period_id\" = \"app\".\"membership_periods\".\"id\") left join \"app\".\"payment_reversals\" on (\"app\".\"payment_reversals\".\"organization_id\" = \"app\".\"payments\".\"organization_id\" and \"app\".\"payment_reversals\".\"payment_id\" = \"app\".\"payments\".\"id\") left join \"app\".\"staff_memberships\" on (\"app\".\"staff_memberships\".\"organization_id\" = \"app\".\"payments\".\"organization_id\" and \"app\".\"staff_memberships\".\"auth_user_id\" = \"app\".\"payments\".\"recorded_by_auth_user_id\" and \"app\".\"staff_memberships\".\"revoked_at\" is null) where ((\"app\".\"membership_periods\".\"organization_id\" = $1 and \"app\".\"membership_periods\".\"site_id\" = $2 and CASE\n    WHEN \"app\".\"membership_periods\".\"status\" = 'cancelled' THEN 'cancelled'\n    WHEN \"app\".\"membership_periods\".\"status\" = 'exempt' THEN 'exempt'\n    WHEN \"app\".\"period_settlements\".\"id\" IS NOT NULL THEN 'paid'\n    WHEN \"app\".\"membership_periods\".\"due_date\" < (now() AT TIME ZONE \"app\".\"sites\".\"timezone\")::date THEN 'overdue'\n    ELSE 'unpaid' END = $3) and \"app\".\"payments\".\"recorded_by_auth_user_id\" = $4 and (\"app\".\"payments\".\"received_at\" AT TIME ZONE \"collection_site\".\"timezone\")::date >= $5::date and (\"app\".\"payments\".\"received_at\" AT TIME ZONE \"collection_site\".\"timezone\")::date <= $6::date) order by \"app\".\"payments\".\"recorded_at\" desc, \"app\".\"payments\".\"id\" desc limit $7";
const SELECTIVE_PARAMS = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000020", "paid", "00000000-0000-4000-8000-000000000011", "2020-01-01", "2030-12-31", 26];


async function runExplain(sqlText: string, params: any[] = [], jit: 'on'|'off' = 'off') {
  await harness.admin.unsafe("BEGIN");
  await harness.admin.unsafe(`SET LOCAL ROLE gymtrack_runtime`);
  if (jit === 'off') await harness.admin.unsafe(`SET LOCAL jit = off`);
  else await harness.admin.unsafe(`SET LOCAL jit = on`);
  await harness.admin`SELECT set_config('gymtrack.auth_user_id', ${OWNER}, true)`;
  await harness.admin`SELECT set_config('gymtrack.staff_admin_organization_id', ${ORG}, true)`;
  const rows = await harness.admin.unsafe(`EXPLAIN (ANALYZE, BUFFERS) ${sqlText}`, params);
  await harness.admin.unsafe("ROLLBACK");
  const text = rows.map((r: any) => r['QUERY PLAN']).join('\n');
  const execMatch = text.match(/Execution Time: ([\d.]+) ms/);
  const planningMatch = text.match(/Planning Time: ([\d.]+) ms/);
  const jitMatch = text.match(/JIT:\n([\s\S]*?)(?:\nExecution Time:|$)/);
  const allBuffers = [...text.matchAll(/Buffers: shared hit=(\d+)(?: read=(\d+))?/g)];
  const rootBuf = allBuffers[0];
  return { executionTime: execMatch ? Number(execMatch[1]) : null, planningTime: planningMatch ? Number(planningMatch[1]) : null, rootBuffersHit: rootBuf ? Number(rootBuf[1]) : null, rootBuffersRead: rootBuf ? Number(rootBuf[2] ?? 0) : null, jitBlock: jitMatch ? jitMatch[1].trim() : null, raw: text };
}

it('unfiltered jit off x2', async () => {
  const runs: any[] = [];
  for (let i = 0; i < 2; i++) {
    const r = await runExplain(UNFILTERED_SQL, UNFILTERED_PARAMS, 'off');
    runs.push(r);
    writeFileSync(`/tmp/opencode/unfiltered-plan.txt`, r.raw);
  }
  writeFileSync('/tmp/opencode/unfiltered-runs.json', JSON.stringify(runs.map(r=>({et:r.executionTime,pt:r.planningTime,rootBuf:r.rootBuffersHit,read:r.rootBuffersRead})),null,2));
}, 300000);

it('unfiltered jit on x2', async () => {
  const runs: any[] = [];
  for (let i = 0; i < 2; i++) {
    const r = await runExplain(UNFILTERED_SQL, UNFILTERED_PARAMS, 'on');
    runs.push(r);
    writeFileSync(`/tmp/opencode/unfiltered-jit-on-plan.txt`, r.raw);
  }
  writeFileSync('/tmp/opencode/unfiltered-jit-on-runs.json', JSON.stringify(runs.map(r=>({et:r.executionTime,pt:r.planningTime,rootBuf:r.rootBuffersHit,read:r.rootBuffersRead,jit:r.jitBlock})),null,2));
}, 300000);

it('pagination jit off x2', async () => {
  const runs: any[] = [];
  for (let i = 0; i < 2; i++) {
    const r = await runExplain(PAGINATION_SQL, PAGINATION_PARAMS, 'off');
    runs.push(r);
    writeFileSync(`/tmp/opencode/pagination-plan.txt`, r.raw);
  }
  writeFileSync('/tmp/opencode/pagination-runs.json', JSON.stringify(runs.map(r=>({et:r.executionTime,pt:r.planningTime,rootBuf:r.rootBuffersHit,read:r.rootBuffersRead})),null,2));
}, 300000);

it('selective jit off x2', async () => {
  const runs: any[] = [];
  for (let i = 0; i < 2; i++) {
    const r = await runExplain(SELECTIVE_SQL, SELECTIVE_PARAMS, 'off');
    runs.push(r);
    writeFileSync(`/tmp/opencode/selective-plan.txt`, r.raw);
  }
  writeFileSync('/tmp/opencode/selective-runs.json', JSON.stringify(runs.map(r=>({et:r.executionTime,pt:r.planningTime,rootBuf:r.rootBuffersHit,read:r.rootBuffersRead})),null,2));
}, 300000);
