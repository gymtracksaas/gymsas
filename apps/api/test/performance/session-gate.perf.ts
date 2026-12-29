import { writeFileSync } from 'node:fs';

import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';

import type { AuthenticatedUser } from '../../src/auth/auth-user.js';
import { CredentialGateService } from '../../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import { DashboardOverviewService } from '../../src/dashboard-overview/dashboard-overview.service.js';
import type { DatabaseService } from '../../src/database/database.service.js';
import { MembersReadService } from '../../src/members/members-read.service.js';
import { MembershipDeadlinesService } from '../../src/membership-deadlines/membership-deadlines.service.js';
import { FinancialReadService } from '../../src/payments/financial-read.service.js';
import { customerFixture, startCustomerPostgres } from '../support/customer-postgres-harness.js';
import { parsePerfConfig } from './perf-config.js';
import { rebuildDashboardCashProjection, seedPayments, waitForSafeLocalTime } from './perf-seed.js';
import { hostState, summary } from './perf-stats.js';
import { perfAnchor, runtimeDatabase } from './perf-support.js';

const { atlas, atlasOwner } = customerFixture;
const sessionId = '77900000-0000-4000-8000-000000000001';
const owner: AuthenticatedUser = { id: atlasOwner, sessionId };

const scenarios: Record<string, (database: DatabaseService) => Promise<unknown>> = {
  gate_only: (database) => new CredentialGateService(database).evaluate(owner),
  gated_read: (database) => new CredentialGateService(database)
    .withAllowedIdentityRead(owner, (tx) => tx.execute(sql`SELECT 1`)),
  gated_write: (database) => new CredentialGateService(database)
    .withAllowedIdentityWrite(owner, (tx) => tx.execute(sql`SELECT 1`)),
  members_page: (database) => new MembersReadService(database)
    .listForRequest(owner, () => ({ organizationId: atlas, query: { limit: 25, offset: 0 } })),
  dashboard: (database) => {
    const rollout = RbacRolloutState.disabled();
    const gate = new CredentialGateService(database);
    return new DashboardOverviewService(
      gate, rollout,
      new MembershipDeadlinesService(database, rollout, gate),
      new FinancialReadService(database, rollout, gate),
    ).read(owner, atlas, '/dashboard-overview', new AbortController().signal, () => undefined, () => Promise.resolve());
  },
};

async function countStatements(database: DatabaseService, run: (database: DatabaseService) => Promise<unknown>) {
  const statements: string[] = [];
  Object.assign(database.db.$client.options, { debug: (_connection: number, text: string) => statements.push(text) });
  try {
    await run(database);
  } finally {
    Object.assign(database.db.$client.options, { debug: false });
  }
  return {
    statements: statements.length,
    transactions: statements.filter((text) => /^\s*begin/i.test(text)).length,
    writes: statements.filter((text) => /\b(?:insert into|update|delete from)\s/i.test(text)).length,
  };
}

it('measures the credential and session gate on normal reads and writes', async () => {
  const { scale } = parsePerfConfig(process.env);
  const harness = await startCustomerPostgres({ isolation: 'cluster' });
  const { admin } = harness;
  const database = runtimeDatabase(harness);
  try {
    await waitForSafeLocalTime(admin);
    await seedPayments(admin, perfAnchor(), scale);
    await rebuildDashboardCashProjection(admin);
    await admin`INSERT INTO auth.sessions(id, user_id, created_at) VALUES (${sessionId}, ${atlasOwner}, now())`;
    await admin`ANALYZE`;
    const timings = Object.fromEntries(Object.keys(scenarios).map((name) => [name, [] as number[]]));
    for (let run = -scale.warmupRuns; run < scale.warmRuns; run += 1) {
      for (const [name, scenario] of Object.entries(scenarios)) {
        const started = performance.now();
        await scenario(database);
        if (run >= 0) timings[name].push(performance.now() - started);
      }
    }
    const results: Record<string, unknown> = {};
    for (const [name, scenario] of Object.entries(scenarios)) {
      const counts = await countStatements(database, scenario);
      expect(counts, name).toMatchObject({ transactions: 1, writes: 0 });
      results[name] = { ...summary(timings[name]), ...counts };
    }
    const report = { revision: process.env.GYMTRACK_PERF_REVISION ?? 'working-tree', scale, host: hostState(), results };
    const output = process.env.GYMTRACK_PERF_OUTPUT;
    if (output) writeFileSync(`${output}.session-gate.json`, `${JSON.stringify({ ...report, timings })}\n`);
    else process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await database.onModuleDestroy();
    await harness.close();
  }
});
