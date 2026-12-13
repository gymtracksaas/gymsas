import { deepStrictEqual } from 'node:assert';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle as nodePg } from 'drizzle-orm/node-postgres';
import type { PgTransactionConfig } from 'drizzle-orm/pg-core';
import pg from 'pg';
import postgres from 'postgres';

import { ConfigService } from '@nestjs/config';
import { CredentialGateService } from '../../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import { DashboardOverviewService } from '../../src/dashboard-overview/dashboard-overview.service.js';
import { DatabaseService, type DatabaseTransaction, RUNTIME_DATABASE_CLIENT_OPTIONS } from '../../src/database/database.service.js';
import { MeService } from '../../src/me/me.service.js';
import { MembersWriteService } from '../../src/members/members-write.service.js';
import { MembershipDeadlinesService } from '../../src/membership-deadlines/membership-deadlines.service.js';
import { FinancialReadService } from '../../src/payments/financial-read.service.js';
import { customerFixture, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';
import { countProtocol } from './protocol-counts.js';

type Scale = { warmRuns: number; warmupRuns: number; concurrency: number };
type Execute = (query: SQL) => Promise<Record<string, unknown>[]>;
type Work = (execute: Execute) => Promise<unknown>;
type Transactional = { transaction: <T>(work: (tx: DatabaseTransaction) => Promise<T>) => Promise<T> };
type Databases = Record<'db' | 'readDb' | 'snapshotDb', Transactional>;
type Adapter = { run: (work: Work) => Promise<unknown>; scenario: (name: Scenario) => Promise<unknown>; close: () => Promise<void> };

const { atlas, atlasOwner } = customerFixture;
const scenarios = ['context', 'ledger', 'dashboard', 'write'] as const;
type Scenario = typeof scenarios[number];

const createPgDatabase = (pool: pg.Pool) => nodePg(pool);
type PgTransaction = Parameters<Parameters<ReturnType<typeof createPgDatabase>['transaction']>[0]>[0];

function pgTransaction(tx: PgTransaction): DatabaseTransaction {
  return new Proxy(tx, {
    get(target, key) {
      if (key === 'execute') return async (query: SQL) => (await target.execute(query)).rows;
      if (key === 'transaction') return (work: (nested: DatabaseTransaction) => Promise<unknown>) =>
        target.transaction((nested) => work(pgTransaction(nested)));
      return Reflect.get(target, key, target);
    },
  }) as unknown as DatabaseTransaction;
}

function open(driver: 'postgres.js' | 'pg', url: string): Adapter {
  const database = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
  if (driver === 'postgres.js') {
    const { db, readDb, snapshotDb } = database as unknown as Databases;
    return services(database, { db, readDb, snapshotDb }, () => Promise.resolve());
  }
  const pool = new pg.Pool({ connectionString: url, ssl: false, max: 4, connectionTimeoutMillis: 10000, idleTimeoutMillis: 25000 });
  const db = createPgDatabase(pool);
  const begin = (config?: PgTransactionConfig): Transactional => ({
    transaction: (work) => db.transaction((tx) => work(pgTransaction(tx)), config),
  });
  return services(database, {
    db: begin(),
    readDb: begin({ accessMode: 'read only' }),
    snapshotDb: begin({ isolationLevel: 'repeatable read', accessMode: 'read only' }),
  }, () => pool.end());
}

function services(database: DatabaseService, base: Databases, close: () => Promise<void>): Adapter {
  const db: Transactional = {
    transaction: (work) => base.db.transaction(async (tx) => {
      await tx.execute(sql`SAVEPOINT perf_write`);
      const result = await work(tx);
      await tx.execute(sql`ROLLBACK TO SAVEPOINT perf_write`);
      return result;
    }),
  };
  Object.assign(database, { db, readDb: base.readDb, snapshotDb: base.snapshotDb });
  const gate = new CredentialGateService(database);
  const rollout = RbacRolloutState.disabled();
  const financial = new FinancialReadService(database, rollout, gate);
  const dashboard = new DashboardOverviewService(gate, rollout,
    new MembershipDeadlinesService(database, rollout, gate), financial);
  const me = new MeService(gate, rollout);
  const members = new MembersWriteService(database, rollout);
  const owner = { id: atlasOwner };
  return {
    run: (work) => base.db.transaction((tx) => work(async (query) => (await tx.execute(query)).map((row) => ({ ...row })))),
    async scenario(name) {
      if (name === 'context') return me.getContext(owner);
      if (name === 'ledger') return financial.payments(owner, atlas, { limit: 25, offset: 0 });
      if (name === 'write') {
        const member = await members.create(owner, atlas, {
          siteId: customerFixture.atlasOne, firstName: 'Perf', lastName: 'Driver', phone: null, email: null, status: 'active',
        });
        return { firstName: member.firstName, lastName: member.lastName, status: member.status, siteId: member.siteId };
      }
      const sections: object[] = [];
      await dashboard.read(owner, atlas, '/v1/dashboard-overview', new AbortController().signal,
        () => undefined, (section) => {
          if (Object.values(section).includes(null)) throw new Error('Dashboard section failed');
          sections.push(section);
          return Promise.resolve();
        });
      if (sections.length !== 3) throw new Error('Incomplete owner dashboard');
      return sections;
    },
    async close() {
      await Promise.all([close(), database.onModuleDestroy()]);
    },
  };
}

async function measure(adapter: Adapter, name: Scenario, scale: Scale) {
  const run = () => adapter.scenario(name);
  const start = performance.now();
  const result = await run();
  const coldMs = performance.now() - start;
  for (let i = 0; i < scale.warmupRuns; i++) await run();
  const warmMs = [];
  for (let i = 0; i < scale.warmRuns; i++) {
    const before = performance.now();
    const next = await run();
    warmMs.push(performance.now() - before);
    deepStrictEqual(next, result);
  }
  const busy = performance.now();
  const latencies: number[] = [];
  let errors = 0;
  await Promise.all(Array.from({ length: scale.concurrency }, async () => {
    for (let i = 0; i < scale.warmRuns; i++) {
      const before = performance.now();
      let next: unknown;
      try {
        next = await run();
      } catch {
        errors++;
        continue;
      }
      latencies.push(performance.now() - before);
      deepStrictEqual(next, result);
    }
  }));
  const elapsed = performance.now() - busy;
  latencies.sort((a, b) => a - b);
  const recoveryMs: Record<string, number> = {};
  for (const code of ['22012', '57014']) {
    let failedAt: number | undefined;
    try {
      await adapter.run(async (execute) => {
        await execute(sql`SELECT set_config('gymtrack.auth_user_id', ${atlasOwner}, true)`);
        if (code === '57014') await execute(sql`SET LOCAL statement_timeout = '25ms'`);
        try {
          return await execute(code === '22012' ? sql`SELECT 1 / 0` : sql`SELECT pg_sleep(0.25)`);
        } catch (error) {
          failedAt = performance.now();
          throw error;
        }
      });
      throw new Error(`Missing expected SQLSTATE ${code}`);
    } catch (error) {
      const cause = error instanceof Error ? error.cause ?? error : error;
      if (!cause || typeof cause !== 'object' || !('code' in cause) || cause.code !== code) throw error;
    }
    if (failedAt === undefined) throw new Error('Missing driver failure timestamp');
    const after = await run();
    recoveryMs[code] = performance.now() - failedAt;
    deepStrictEqual(after, result);
    await Promise.all(Array.from({ length: RUNTIME_DATABASE_CLIENT_OPTIONS.max }, async () => {
      const rows = await adapter.run((execute) => execute(sql`SELECT
        nullif(current_setting('gymtrack.auth_user_id', true), '') IS NULL AS clean,
        9007199254740993::bigint AS exact, true AS allowed, NULL::text AS absent`));
      deepStrictEqual(rows, [{ clean: true, exact: '9007199254740993', allowed: true, absent: null }]);
    }));
  }
  warmMs.sort((a, b) => a - b);
  return {
    result,
    metrics: {
      coldMs, warmMs, recoveryMs,
      p50Ms: warmMs[Math.ceil(warmMs.length * 0.5) - 1],
      p95Ms: warmMs[Math.ceil(warmMs.length * 0.95) - 1],
      errors, concurrentSamples: latencies.length,
      concurrentP50Ms: latencies[Math.ceil(latencies.length * 0.5) - 1] ?? null,
      concurrentP95Ms: latencies[Math.ceil(latencies.length * 0.95) - 1] ?? null,
      successfulPerSecond: latencies.length * 1000 / elapsed,
      attemptedPerSecond: (latencies.length + errors) * 1000 / elapsed,
    },
  };
}

async function verifyRuntimeRole(driver: 'postgres.js' | 'pg', url: string) {
  const adapter = open(driver, url);
  try {
    const rows = await adapter.run((execute) => execute(sql`SELECT current_user::text AS role,
      session_user::text AS session, r.rolsuper AS superuser, r.rolbypassrls AS bypass_rls,
      row_security_active('app.payments'::regclass) AS payments_rls
      FROM pg_roles r WHERE r.rolname = current_user`));
    deepStrictEqual(rows, [{ role: 'gymtrack_runtime', session: 'gymtrack_runtime', superuser: false, bypass_rls: false, payments_rls: true }],
      `${driver} must connect as restricted gymtrack_runtime with active app.payments row security`);
  } finally {
    await adapter.close();
  }
}

export async function compareDrivers(harness: CustomerPostgresHarness, scale: Scale) {
  const pooler = process.env.GYMTRACK_PERF_ISOLATED_POOLER_URL;
  const url = new URL(pooler || `postgresql://gymtrack_runtime@127.0.0.1:${harness.port}/${harness.databaseName}`);
  if (url.hostname !== '127.0.0.1' || (pooler && url.port !== '6543') ||
      !/^postgres(ql)?:$/.test(url.protocol) || url.search || !/^gymtrack_runtime(\.[a-z0-9_-]+)?$/.test(url.username)) {
    throw new Error('Only the isolated local transaction pooler is allowed');
  }
  if (pooler) {
    const [local] = await harness.admin`SELECT pg_postmaster_start_time()::text AS started, current_database() AS name`;
    const probe = postgres(url.href, { ...RUNTIME_DATABASE_CLIENT_OPTIONS });
    try {
      const [target] = await probe`SELECT pg_postmaster_start_time()::text AS started, current_database() AS name`;
      if (!local || !target || local.started !== target.started || local.name !== target.name) {
        throw new Error('Pooler must point at the disposable benchmark cluster');
      }
    } finally {
      await probe.end();
    }
  }
  for (const driver of ['postgres.js', 'pg'] as const) await verifyRuntimeRole(driver, url.href);
  const samples = [];
  for (const name of scenarios) {
    let reference: unknown;
    for (const driver of ['postgres.js', 'pg', 'pg', 'postgres.js'] as const) {
      const adapter = open(driver, url.href);
      try {
        const { result, metrics } = await measure(adapter, name, scale);
        if (reference === undefined) reference = result;
        else deepStrictEqual(result, reference);
        samples.push({ driver, name, ...metrics });
      } finally {
        await adapter.close();
      }
    }
  }
  const protocol = [];
  for (const driver of ['postgres.js', 'pg'] as const) {
    for (const name of scenarios) {
      const counts = await countProtocol(url, async (address, warmed) => {
        const adapter = open(driver, address);
        try {
          const cold = await adapter.scenario(name);
          warmed();
          deepStrictEqual(await adapter.scenario(name), cold);
        } finally {
          await adapter.close();
        }
      });
      protocol.push({ driver, name, ...counts });
    }
  }
  return { target: pooler ? 'isolated-pooler' : 'direct', samples, protocol };
}
