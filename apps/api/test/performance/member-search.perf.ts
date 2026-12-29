import { writeFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import type { AuthenticatedUser } from '../../src/auth/auth-user.js';
import type { DatabaseService } from '../../src/database/database.service.js';
import { MembersReadService } from '../../src/members/members-read.service.js';
import { customerFixture, startCustomerPostgres } from '../support/customer-postgres-harness.js';
import { seedSearchMembers } from '../support/member-search-names.js';
import { parsePerfConfig } from './perf-config.js';
import { hostState, summary } from './perf-stats.js';
import { runtimeDatabase } from './perf-support.js';

const { atlas, atlasOne, atlasOwner } = customerFixture;
const owner: AuthenticatedUser = { id: atlasOwner };

const searches = {
  one_letter: 'y',
  start_of_name: 'Youssef',
  full_name: 'Youssef Alami',
  reversed_name: 'alami youssef',
  variant: 'Yousef Alami',
  last_digits: '0042',
  not_found: 'Zakaria Introuvable',
};

const search = (database: DatabaseService, q: string) => new MembersReadService(database)
  .listForRequest(owner, () => ({ organizationId: atlas, query: { limit: 25, offset: 0, q } }));

async function inspectSearch(database: DatabaseService, q: string) {
  const statements: string[] = [];
  Object.assign(database.db.$client.options, { debug: (_connection: number, text: string) => statements.push(text) });
  try {
    const page = await search(database, q);
    return {
      found: page.items.length,
      transactions: statements.filter((text) => /^\s*begin/i.test(text)).length,
      statements: statements.filter((text) => !/^\s*(?:begin|commit)/i.test(text)).length,
    };
  } finally {
    Object.assign(database.db.$client.options, { debug: false });
  }
}

it('measures the member search', async () => {
  const { scale: { members, warmRuns, warmupRuns } } = parsePerfConfig({ GYMTRACK_PERF_WARM_RUNS: '30', ...process.env });
  const harness = await startCustomerPostgres({ isolation: 'cluster' });
  const database = runtimeDatabase(harness);
  try {
    await seedSearchMembers(harness.admin, { organizationId: atlas, siteId: atlasOne, members });
    await harness.admin`ANALYZE`;
    const entries = Object.entries(searches).map(([name, q]) => ({ name, q, timings: [] as number[] }));
    for (let run = -warmupRuns; run < warmRuns; run += 1) {
      for (const { q, timings } of entries) {
        const started = performance.now();
        await search(database, q);
        if (run >= 0) timings.push(performance.now() - started);
      }
    }
    const results: Record<string, unknown> = {};
    for (const { name, q, timings } of entries) {
      const inspected = await inspectSearch(database, q);
      expect(inspected.transactions, name).toBe(1);
      results[name] = { ...summary(timings), ...inspected };
    }
    const report = {
      revision: process.env.GYMTRACK_PERF_REVISION ?? 'working-tree',
      scale: { members, warmRuns, warmupRuns }, host: hostState(), results,
    };
    const output = process.env.GYMTRACK_PERF_OUTPUT;
    if (output) writeFileSync(`${output}.member-search.json`, `${JSON.stringify(report, null, 2)}\n`);
    else process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await database.onModuleDestroy();
    await harness.close();
  }
});
