import { RegisterAndCollectService } from '../../src/members/register-and-collect.service.js';
import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import { newVerifier } from '../../src/payments/cash-code.js';
import {
  customerFixture,
  id,
  type CustomerPostgresHarness,
} from '../support/customer-postgres-harness.js';
import { roundMs, summary } from './perf-stats.js';
import { runtimeDatabase } from './perf-support.js';

const { atlas, atlasOwner, atlasOne } = customerFixture;
const owner = { id: atlasOwner };

export async function measureRegisterWrites(
  harness: CustomerPostgresHarness,
  scale: { warmRuns: number; warmupRuns: number },
) {
  const { admin } = harness;
  await admin`
    INSERT INTO app.organization_cash_settings(organization_id, cash_pin_required) VALUES (${atlas}, true)
    ON CONFLICT (organization_id) DO UPDATE SET cash_pin_required = true`;
  await admin`
    INSERT INTO private.staff_cash_pins(organization_id, auth_user_id) VALUES (${atlas}, ${atlasOwner})
    ON CONFLICT DO NOTHING`;
  await admin`
    INSERT INTO private.staff_cash_pin_verifiers(organization_id, auth_user_id, verifier)
    VALUES (${atlas}, ${atlasOwner}, ${await newVerifier('4321')})
    ON CONFLICT (organization_id, auth_user_id) DO UPDATE SET verifier = excluded.verifier`;
  const database = runtimeDatabase(harness);
  const service = new RegisterAndCollectService(database, RbacRolloutState.disabled());
  const register = (seed: string) => service.registerAndCollect(owner, atlas, `perf-register-${seed}-0000`, {
    siteId: atlasOne, firstName: 'Perf', lastName: `Register ${seed}`, planId: id(60), pin: '4321',
  });
  const walls: number[] = [];
  try {
    for (let run = 0; run < scale.warmupRuns; run += 1) await register(`warmup-${run}`);
    await admin`SELECT pg_stat_statements_reset()`;
    for (let run = 0; run < scale.warmRuns; run += 1) {
      const started = performance.now();
      await register(`measured-${run}`);
      walls.push(performance.now() - started);
    }
  } finally {
    await database.onModuleDestroy();
  }
  const rows = await admin<{ statement: string; calls: number; planning: number; execution: number }[]>`
    SELECT coalesce((regexp_match(query, 'INSERT INTO (app\\.\\w+)'))[1], 'other') AS statement,
      sum(calls)::int AS calls, sum(total_plan_time) AS planning, sum(total_exec_time) AS execution
    FROM pg_stat_statements WHERE userid = 'gymtrack_runtime'::regrole AND toplevel
    GROUP BY 1 ORDER BY 1`;
  const statements = Object.fromEntries(rows.map((row) => [row.statement, {
    calls: row.calls,
    planning_ms_per_call: roundMs(Number(row.planning) / row.calls),
    execution_ms_per_call: roundMs(Number(row.execution) / row.calls),
  }]));
  for (const table of ['app.customers', 'app.memberships', 'app.membership_periods', 'app.payments', 'app.period_settlements']) {
    if (statements[table]?.calls !== scale.warmRuns) throw new Error(`Missing ${table} insert statistics`);
  }
  return { register_and_collect: { wall: summary(walls), statements } };
}
