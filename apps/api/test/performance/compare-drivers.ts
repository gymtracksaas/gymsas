import { deepStrictEqual, strictEqual } from 'node:assert';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle as nodePg } from 'drizzle-orm/node-postgres';
import type { PgTransactionConfig } from 'drizzle-orm/pg-core';
import pg from 'pg';
import postgres from 'postgres';

import { ConfigService } from '@nestjs/config';
import { CredentialGateService } from '../../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import { translateCustomerDatabaseError } from '../../src/customer-domain/errors/database-errors.js';
import { DashboardOverviewService } from '../../src/dashboard-overview/dashboard-overview.service.js';
import { DatabaseService, type DatabaseTransaction, RUNTIME_DATABASE_CLIENT_OPTIONS } from '../../src/database/database.service.js';
import { MeService } from '../../src/me/me.service.js';
import { MembersWriteService } from '../../src/members/members-write.service.js';
import { MembershipDeadlinesService } from '../../src/membership-deadlines/membership-deadlines.service.js';
import { FinancialReadService } from '../../src/payments/financial-read.service.js';
import { countDatabaseStatement } from '../../src/telemetry/telemetry.database.js';
import { setActiveTelemetryRuntime, type TelemetryRuntime } from '../../src/telemetry/telemetry.runtime.js';
import { customerFixture, id, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';
import { roundMs, summary } from './perf-stats.js';
import { countProtocol } from './protocol-counts.js';

type Driver = 'postgres.js' | 'pg';
type Scale = { warmRuns: number; warmupRuns: number; concurrency: number };
type Execute = (query: SQL) => Promise<Record<string, unknown>[]>;
type Work<T = unknown> = (execute: Execute) => Promise<T>;
type Transactional = { transaction: <T>(work: (tx: DatabaseTransaction) => Promise<T>) => Promise<T> };
type Databases = Record<'db' | 'readDb' | 'snapshotDb', Transactional>;
type TransactionMode = 'write' | 'read' | 'snapshot';
type Adapter = {
  driver: Driver;
  run: <T = unknown>(work: Work<T>, mode?: TransactionMode) => Promise<T>;
  scenario: (name: Scenario) => Promise<unknown>;
  close: () => Promise<void>;
};
type NumericSummary = ReturnType<typeof summary>;
type PhaseTotals = { admission: number[]; acquire: number[]; finish: number[] };
type TelemetrySummary = {
  statements: number;
  transactions: number;
  connectionsOpened: number;
  connectMs: number;
  phases: Record<keyof PhaseTotals, NumericSummary>;
  phaseSamples: PhaseTotals;
};
type SampleMetrics = {
  coldMs: number;
  warmMs: number[];
  recoveryMs: Record<'22012' | '57014', number>;
  p50Ms: number | null;
  p95Ms: number | null;
  errors: number;
  concurrentSamples: number;
  concurrentP50Ms: number | null;
  concurrentP95Ms: number | null;
  successfulPerSecond: number;
  attemptedPerSecond: number;
  successfulSamples: number;
  attemptedSamples: number;
  concurrentMs: number[];
  failedLatencyMs: number[];
  warm: NumericSummary;
  concurrent: NumericSummary;
  failedLatency: NumericSummary;
  coldTelemetry: TelemetrySummary;
  warmTelemetry: TelemetrySummary;
  concurrentTelemetry: TelemetrySummary;
  resources: {
    cpuUserMs: number;
    cpuSystemMs: number;
    rssBeforeBytes: number;
    rssAfterBytes: number;
    heapUsedBeforeBytes: number;
    heapUsedAfterBytes: number;
  };
};
type DriverSample = SampleMetrics & {
  driver: Driver;
  name: Scenario;
  order: number;
  connections: { sessionsDuring: number | null; sessionsAfter: number | null };
};

const { atlas, atlasOne, atlasOwner, atlasManager, dualUser } = customerFixture;
const scenarios = ['context', 'ledger', 'dashboard', 'write'] as const;
type Scenario = typeof scenarios[number];
const drivers = ['postgres.js', 'pg'] as const;
const driverOrder = ['postgres.js', 'pg', 'pg', 'postgres.js'] as const;

const statementLogger = {
  logQuery(query: string) {
    if (!/^\s*(?:begin|commit|rollback|savepoint|release savepoint)\b/i.test(query)) {
      countDatabaseStatement();
    }
  },
};

const createPgDatabase = (pool: pg.Pool) => nodePg(pool, { logger: statementLogger });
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

function driverLabel(driver: Driver): string {
  return driver === 'postgres.js' ? 'gymtrack-driver-postgres-js' : 'gymtrack-driver-pg';
}

function withApplicationName(url: string, label: string): string {
  const target = new URL(url);
  target.searchParams.set('application_name', label);
  return target.href;
}

function open(driver: Driver, url: string, label: string): Adapter {
  if (new URL(url).hostname !== '127.0.0.1') throw new Error('Driver comparison requires a loopback PostgreSQL target');
  const database = new DatabaseService(new ConfigService({ DATABASE_URL: withApplicationName(url, label) }));
  if (driver === 'postgres.js') {
    const { db, readDb, snapshotDb } = database as unknown as Databases;
    return services(database, { db, readDb, snapshotDb }, () => Promise.resolve(), driver);
  }
  const pool = new pg.Pool({
    connectionString: url,
    ssl: false,
    max: RUNTIME_DATABASE_CLIENT_OPTIONS.max,
    connectionTimeoutMillis: RUNTIME_DATABASE_CLIENT_OPTIONS.connect_timeout * 1000,
    idleTimeoutMillis: RUNTIME_DATABASE_CLIENT_OPTIONS.idle_timeout * 1000,
    application_name: label,
  });
  const db = createPgDatabase(pool);
  const begin = (config?: PgTransactionConfig): Transactional => ({
    transaction: (work) => db.transaction((tx) => work(pgTransaction(tx)), config),
  });
  return services(database, {
    db: begin(),
    readDb: begin({ accessMode: 'read only' }),
    snapshotDb: begin({ isolationLevel: 'repeatable read', accessMode: 'read only' }),
  }, () => pool.end(), driver);
}

const rollbackSignal = Symbol('benchmark-rollback');

async function rollbackTransaction<T>(database: Transactional, work: (tx: DatabaseTransaction) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await database.transaction(async (tx) => {
      result = await work(tx);
      throw rollbackSignal;
    });
  } catch (error) {
    if (error === rollbackSignal) return result as T;
    throw error;
  }
  return result as T;
}

function services(database: DatabaseService, base: Databases, close: () => Promise<void>, driver: Driver): Adapter {
  const db: Transactional = {
    transaction: (work) => rollbackTransaction(base.db, work),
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
    driver,
    run: (work, mode = 'write') => {
      const target = mode === 'read' ? base.readDb : mode === 'snapshot' ? base.snapshotDb : base.db;
      return target.transaction((tx) => work(async (query) => (await tx.execute(query)).map((row) => ({ ...row }))));
    },
    async scenario(name) {
      if (name === 'context') return me.getContext(owner);
      if (name === 'ledger') return financial.payments(owner, atlas, { limit: 25, offset: 0 });
      if (name === 'write') {
        const member = await members.create(owner, atlas, {
          siteId: atlasOne, firstName: 'Perf', lastName: 'Driver', phone: null, email: null, status: 'active',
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

function telemetryRecorder() {
  let current: {
    phases: PhaseTotals;
    statements: number;
    transactions: number;
    connectionsOpened: number;
    connectMs: number;
  } = emptyTelemetry();
  const runtime: TelemetryRuntime = {
    reportUnexpectedError: () => undefined,
    traceDatabaseOperation: async (operation, work) => {
      if (operation === 'identity_read' || operation === 'identity_write') current.transactions += 1;
      return work((phase, elapsedMs) => {
        current.phases[phase].push(elapsedMs);
      });
    },
    countDatabaseStatement: () => {
      current.statements += 1;
    },
    recordRequestMetric: (name, value) => {
      if (name === 'db_connections_opened') current.connectionsOpened += value;
      if (name === 'db_connect_ms') current.connectMs += value;
    },
  };
  return {
    runtime,
    take() {
      const captured = current;
      current = emptyTelemetry();
      return captured;
    },
  };
}

function emptyTelemetry() {
  return {
    phases: { admission: [] as number[], acquire: [] as number[], finish: [] as number[] },
    statements: 0,
    transactions: 0,
    connectionsOpened: 0,
    connectMs: 0,
  };
}

function telemetrySummary(sample: ReturnType<typeof emptyTelemetry>): TelemetrySummary {
  return {
    statements: sample.statements,
    transactions: sample.transactions,
    connectionsOpened: sample.connectionsOpened,
    connectMs: roundMs(sample.connectMs),
    phases: {
      admission: summary(sample.phases.admission),
      acquire: summary(sample.phases.acquire),
      finish: summary(sample.phases.finish),
    },
    phaseSamples: sample.phases,
  };
}

async function measure(adapter: Adapter, name: Scenario, scale: Scale) {
  const run = () => adapter.scenario(name);
  const recorder = telemetryRecorder();
  setActiveTelemetryRuntime(recorder.runtime);
  const cpuStart = process.cpuUsage();
  const memoryStart = process.memoryUsage();
  try {
    const start = performance.now();
    const result = await run();
    const coldMs = performance.now() - start;
    const coldTelemetry = recorder.take();
    for (let i = 0; i < scale.warmupRuns; i++) await run();
    recorder.take();
    const warmMs: number[] = [];
    for (let i = 0; i < scale.warmRuns; i++) {
      const before = performance.now();
      const next = await run();
      warmMs.push(performance.now() - before);
      deepStrictEqual(next, result);
    }
    const warmTelemetry = recorder.take();
    const busy = performance.now();
    const concurrentMs: number[] = [];
    const failedLatencyMs: number[] = [];
    let errors = 0;
    await Promise.all(Array.from({ length: scale.concurrency }, async () => {
      for (let i = 0; i < scale.warmRuns; i++) {
        const before = performance.now();
        let next: unknown;
        try {
          next = await run();
        } catch {
          errors++;
          failedLatencyMs.push(performance.now() - before);
          continue;
        }
        concurrentMs.push(performance.now() - before);
        deepStrictEqual(next, result);
      }
    }));
    const elapsed = performance.now() - busy;
    const concurrentTelemetry = recorder.take();
    const cpu = process.cpuUsage(cpuStart);
    const memoryEnd = process.memoryUsage();
    const recoveryMs: Record<'22012' | '57014', number> = { '22012': 0, '57014': 0 };
    for (const code of ['22012', '57014'] as const) {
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
    const warmSummary = summary(warmMs);
    const concurrentSummary = summary(concurrentMs);
    const metrics: SampleMetrics = {
      coldMs,
      warmMs,
      recoveryMs,
      p50Ms: warmSummary.p50_ms,
      p95Ms: warmSummary.p95_ms,
      errors,
      concurrentSamples: concurrentMs.length,
      concurrentP50Ms: concurrentSummary.p50_ms,
      concurrentP95Ms: concurrentSummary.p95_ms,
      successfulPerSecond: concurrentMs.length > 0 && elapsed > 0 ? roundMs(concurrentMs.length * 1000 / elapsed) : 0,
      attemptedPerSecond: elapsed > 0 ? roundMs((concurrentMs.length + errors) * 1000 / elapsed) : 0,
      successfulSamples: concurrentMs.length,
      attemptedSamples: concurrentMs.length + errors,
      concurrentMs,
      failedLatencyMs,
      warm: warmSummary,
      concurrent: concurrentSummary,
      failedLatency: summary(failedLatencyMs),
      coldTelemetry: telemetrySummary(coldTelemetry),
      warmTelemetry: telemetrySummary(warmTelemetry),
      concurrentTelemetry: telemetrySummary(concurrentTelemetry),
      resources: {
        cpuUserMs: roundMs(cpu.user / 1000),
        cpuSystemMs: roundMs(cpu.system / 1000),
        rssBeforeBytes: memoryStart.rss,
        rssAfterBytes: memoryEnd.rss,
        heapUsedBeforeBytes: memoryStart.heapUsed,
        heapUsedAfterBytes: memoryEnd.heapUsed,
      },
    };
    return { result, metrics };
  } finally {
    setActiveTelemetryRuntime(undefined);
  }
}

function findDatabaseCode(error: unknown): string | undefined {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const candidate = current as { code?: unknown; cause?: unknown; errors?: unknown };
    if (typeof candidate.code === 'string') return candidate.code;
    if (Array.isArray(candidate.errors)) {
      for (const nested of candidate.errors) {
        const code = findDatabaseCode(nested);
        if (code) return code;
      }
    }
    current = candidate.cause;
  }
  return undefined;
}

function valueKind(value: unknown): string {
  if (value instanceof Date) return 'Date';
  if (value === null) return 'null';
  return typeof value;
}

function dateOnly(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  }
  return value;
}

function instantIso(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return value;
}

async function transactionSettings(adapter: Adapter, mode: TransactionMode) {
  const [row] = await adapter.run((execute) => execute(sql`
    SELECT current_setting('transaction_read_only') AS read_only,
      current_setting('transaction_isolation') AS isolation`), mode);
  return { readOnly: row?.read_only, isolation: row?.isolation };
}

async function expectConstraintFailure(
  adapter: Adapter,
  work: Work<unknown>,
  sqlState: string,
  status: number,
  domainCode: string,
) {
  let caught: unknown;
  let threw = false;
  try {
    await adapter.run(work);
  } catch (error) {
    threw = true;
    caught = error;
  }
  if (!threw) throw new Error(`Missing expected SQLSTATE ${sqlState}`);
  strictEqual(findDatabaseCode(caught), sqlState);
  const translated = translateCustomerDatabaseError(caught);
  strictEqual(translated.getStatus(), status);
  strictEqual((translated.getResponse() as { code?: unknown }).code, domainCode);
  return { sqlState, status, code: domainCode };
}

async function probeCustomerCount(adapter: Adapter, customerId: string) {
  const rows = await adapter.run(async (execute) => {
    await execute(sql`SELECT set_config('gymtrack.auth_user_id', ${atlasOwner}, true)`);
    return execute(sql`SELECT count(*)::int AS count FROM app.customers WHERE id = ${customerId}`);
  });
  return Number(rows[0]?.count ?? -1);
}

async function verifyIdentityIsolation(adapter: Adapter) {
  const identities = [atlasOwner, dualUser, atlasManager, atlasOwner, dualUser, atlasOwner];
  const sequential: { pid: number; identity: string }[] = [];
  for (const identity of identities) {
    sequential.push(await adapter.run(async (execute) => {
      const [before] = await execute(sql`
        SELECT nullif(current_setting('gymtrack.auth_user_id', true), '') IS NULL AS clean,
          pg_backend_pid()::int AS pid`);
      if (before?.clean !== true) throw new Error('Transaction-local identity leaked before binding');
      await execute(sql`SELECT set_config('gymtrack.auth_user_id', ${identity}, true)`);
      const [during] = await execute(sql`SELECT current_setting('gymtrack.auth_user_id', true) AS identity`);
      if (during?.identity !== identity) throw new Error('Transaction-local identity binding mismatch');
      return { pid: Number(before.pid), identity };
    }));
  }
  const cleanAfterSequential = await adapter.run(async (execute) => {
    const [row] = await execute(sql`SELECT nullif(current_setting('gymtrack.auth_user_id', true), '') IS NULL AS clean`);
    return row?.clean;
  });
  strictEqual(cleanAfterSequential, true);
  const identitiesByPid = new Map<number, Set<string>>();
  for (const entry of sequential) {
    const seen = identitiesByPid.get(entry.pid) ?? new Set<string>();
    seen.add(entry.identity);
    identitiesByPid.set(entry.pid, seen);
  }
  const max = RUNTIME_DATABASE_CLIENT_OPTIONS.max;
  if (identitiesByPid.size > max) throw new Error('Pool opened more than the configured maximum connections');
  const reusedPids = [...identitiesByPid.entries()].filter(([, seen]) => seen.size > 1).length;
  if (reusedPids < 1) throw new Error('Sequential transactions did not reuse a connection across tenants');
  const concurrent = await Promise.all(identities.slice(0, max).map((identity) => adapter.run(async (execute) => {
    const [before] = await execute(sql`
      SELECT nullif(current_setting('gymtrack.auth_user_id', true), '') IS NULL AS clean,
        pg_backend_pid()::int AS pid`);
    if (before?.clean !== true) throw new Error('Transaction-local identity leaked on a reused connection');
    await execute(sql`SELECT set_config('gymtrack.auth_user_id', ${identity}, true)`);
    const [during] = await execute(sql`SELECT current_setting('gymtrack.auth_user_id', true) AS identity`);
    if (during?.identity !== identity) throw new Error('Concurrent identity binding mismatch');
    return Number(before.pid);
  })));
  if (new Set(concurrent).size > max) throw new Error('Concurrent transactions exceeded the configured pool maximum');
  const cleanSlots = await Promise.all(Array.from({ length: max }, () => adapter.run(async (execute) => {
    const [row] = await execute(sql`SELECT nullif(current_setting('gymtrack.auth_user_id', true), '') IS NULL AS clean`);
    return row?.clean === true;
  })));
  if (cleanSlots.some((clean) => !clean)) throw new Error('Identity remained set after concurrent transactions');
  return {
    sequentialTransactions: sequential.length,
    pooledConnections: identitiesByPid.size,
    reusedAcrossTenants: reusedPids >= 1,
    concurrentSlots: max,
    cleanAfterCommit: true,
  };
}

async function verifyDriver(
  driver: Driver,
  url: string,
  harness: CustomerPostgresHarness,
  label: string,
  direct: boolean,
) {
  if (direct && await labelledSessionCount(harness, label) !== 0) {
    throw new Error(`Stale ${driver} comparison sessions before verification`);
  }
  const adapter = open(driver, url, label);
  let verified: Record<string, unknown>;
  try {
    const [role] = await adapter.run((execute) => execute(sql`SELECT current_user::text AS role,
      session_user::text AS session, r.rolsuper AS superuser, r.rolbypassrls AS bypass_rls,
      row_security_active('app.payments'::regclass) AS payments_rls
      FROM pg_roles r WHERE r.rolname = current_user`));
    deepStrictEqual(role, { role: 'gymtrack_runtime', session: 'gymtrack_runtime', superuser: false, bypass_rls: false, payments_rls: true },
      `${driver} must connect as restricted gymtrack_runtime with active app.payments row security`);
    const [application] = await adapter.run((execute) => execute(sql`SELECT current_setting('application_name') AS name`));
    strictEqual(application?.name, label);
    const [values] = await adapter.run((execute) => execute(sql`
      SELECT 12345678901234567890.123456::numeric AS money,
        9007199254740993::bigint AS exact,
        '2026-12-16'::date AS day,
        '2026-12-16 12:34:56.120000+02'::timestamptz AS instant,
        '{"a":[1,null,true]}'::jsonb AS payload,
        true AS allowed,
        NULL::text AS absent`));
    if (!values) throw new Error('Missing driver value probe row');
    strictEqual(typeof values.money, 'string');
    strictEqual(typeof values.exact, 'string');
    deepStrictEqual({
      money: values.money,
      exact: values.exact,
      day: dateOnly(values.day),
      instant: instantIso(values.instant),
      payload: values.payload,
      allowed: values.allowed,
      absent: values.absent,
    }, {
      money: '12345678901234567890.123456',
      exact: '9007199254740993',
      day: '2026-12-16',
      instant: '2026-12-16T10:34:56.120Z',
      payload: { a: [1, null, true] },
      allowed: true,
      absent: null,
    });
    const nativeTypes = {
      money: valueKind(values.money),
      bigint: valueKind(values.exact),
      date: valueKind(values.day),
      timestamptz: valueKind(values.instant),
      jsonb: valueKind(values.payload),
      null: valueKind(values.absent),
    };
    const transactionModes = {
      write: await transactionSettings(adapter, 'write'),
      read: await transactionSettings(adapter, 'read'),
      snapshot: await transactionSettings(adapter, 'snapshot'),
    };
    deepStrictEqual(transactionModes, {
      write: { readOnly: 'off', isolation: 'read committed' },
      read: { readOnly: 'on', isolation: 'read committed' },
      snapshot: { readOnly: 'on', isolation: 'repeatable read' },
    });
    let readOnlyWriteCode: string | undefined;
    try {
      await adapter.run(async (execute) => {
        await execute(sql`SELECT set_config('gymtrack.auth_user_id', ${atlasOwner}, true)`);
        await execute(sql`INSERT INTO app.customers (organization_id, site_id, first_name, last_name, status)
          VALUES (${atlas}, ${atlasOne}, 'ReadOnly', 'Probe', 'active')`);
      }, 'read');
    } catch (error) {
      readOnlyWriteCode = findDatabaseCode(error);
    }
    strictEqual(readOnlyWriteCode, '25006');
    const identity = await verifyIdentityIsolation(adapter);
    const savepoint = await adapter.run(async (execute) => {
      await execute(sql`SELECT set_config('gymtrack.auth_user_id', ${atlasOwner}, true)`);
      await execute(sql`SAVEPOINT wp10_savepoint`);
      const [inserted] = await execute(sql`INSERT INTO app.customers (organization_id, site_id, first_name, last_name, status)
        VALUES (${atlas}, ${atlasOne}, 'Savepoint', 'Probe', 'active') RETURNING id`);
      const savepointId = String(inserted?.id ?? '');
      if (!savepointId) throw new Error('Missing savepoint customer id');
      const [visible] = await execute(sql`SELECT count(*)::int AS count FROM app.customers WHERE id = ${savepointId}`);
      strictEqual(visible?.count, 1);
      await execute(sql`ROLLBACK TO SAVEPOINT wp10_savepoint`);
      const [gone] = await execute(sql`SELECT count(*)::int AS count FROM app.customers WHERE id = ${savepointId}`);
      strictEqual(gone?.count, 0);
      return savepointId;
    });
    strictEqual(await probeCustomerCount(adapter, savepoint), 0);
    const interruptedError = new Error('Interrupted write probe');
    let interruptedCaught: unknown;
    try {
      await adapter.run(async (execute) => {
        await execute(sql`SELECT set_config('gymtrack.auth_user_id', ${atlasOwner}, true)`);
        await execute(sql`INSERT INTO app.customers (organization_id, site_id, first_name, last_name, status)
          VALUES (${atlas}, ${atlasOne}, 'Interrupted', 'Wp10InterruptedProbe', 'active')`);
        throw interruptedError;
      });
    } catch (error) {
      interruptedCaught = error;
    }
    strictEqual(interruptedCaught, interruptedError);
    const interruptedCount = await adapter.run(async (execute) => {
      await execute(sql`SELECT set_config('gymtrack.auth_user_id', ${atlasOwner}, true)`);
      const [row] = await execute(sql`SELECT count(*)::int AS count FROM app.customers
        WHERE organization_id = ${atlas} AND last_name = 'Wp10InterruptedProbe'`);
      return Number(row?.count ?? -1);
    });
    strictEqual(interruptedCount, 0);
    const checkViolation = await expectConstraintFailure(adapter, async (execute) => {
      await execute(sql`SELECT set_config('gymtrack.auth_user_id', ${atlasOwner}, true)`);
      await execute(sql`INSERT INTO app.customers (organization_id, site_id, first_name, last_name, status)
        VALUES (${atlas}, ${atlasOne}, 'Check', 'Probe', 'invalid')`);
    }, '23514', 500, 'INTERNAL_ERROR');
    const idempotencyConflict = await expectConstraintFailure(adapter, async (execute) => {
      await execute(sql`SELECT set_config('gymtrack.auth_user_id', ${atlasOwner}, true)`);
      for (const hash of ['a', 'b']) {
        await execute(sql`INSERT INTO private.idempotency_requests
          (organization_id, actor_auth_user_id, operation, idempotency_key, request_hash, resource_type, resource_id)
          VALUES (${atlas}, ${atlasOwner}, 'wp10.driver.probe', 'wp10-idempotency-key',
            ${hash.repeat(64)}, 'membership', ${id(70)})`);
      }
    }, '23505', 409, 'BUSINESS_CONFLICT');
    const [existingGate] = await harness.admin<{ row: string | null }[]>`
      SELECT to_jsonb(g)::text AS row
      FROM private.credential_gates g
      WHERE g.auth_user_id = ${atlasOwner}`;
    const existingGateJson = existingGate?.row ?? null;
    const issued = new Date(Date.now() - 60_000);
    let deniedStatus: number | undefined;
    let deniedCode: unknown;
    try {
      await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
      await harness.admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, revoked_at)
        VALUES (${atlasOwner}, 1, 'revoked', ${atlas}, ${issued}, ${new Date(issued.getTime() + 72 * 3_600_000)}, ${issued}, ${new Date()})`;
      try {
        await adapter.scenario('context');
      } catch (error) {
        const exception = error as { getStatus?: () => number; getResponse?: () => { code?: unknown } };
        deniedStatus = typeof exception.getStatus === 'function' ? exception.getStatus() : undefined;
        deniedCode = typeof exception.getResponse === 'function' ? exception.getResponse().code : undefined;
      }
      strictEqual(deniedStatus, 403);
      strictEqual(deniedCode, 'CREDENTIAL_REVOKED');
    } finally {
      await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
      if (existingGateJson !== null) {
        await harness.admin`
          INSERT INTO private.credential_gates
          SELECT * FROM jsonb_populate_record(NULL::private.credential_gates, ${existingGateJson}::jsonb)`;
      }
    }
    const allowedContext = await adapter.scenario('context');
    if (!allowedContext || typeof allowedContext !== 'object' ||
        (allowedContext as { user?: { id?: unknown } }).user?.id !== atlasOwner) {
      throw new Error(`${driver} credential gate did not restore allowed context`);
    }
    verified = {
      driver,
      role,
      applicationName: label,
      nativeTypes,
      transactionModes,
      readOnlyWriteCode,
      identity,
      savepoint: { visibleInsideTransaction: 1, visibleAfterRollback: 0, persistedAfterCommit: 0 },
      interruptedWrite: { failed: true, persisted: 0 },
      constraints: { checkCustomer: checkViolation, idempotency: idempotencyConflict },
      credentialGate: { deniedStatus, deniedCode, allowedAfter: true },
    };
  } finally {
    await adapter.close();
  }
  const sessionsAfter = direct ? await waitForZeroSessions(harness, label) :
    await labelledSessionCount(harness, label).catch(() => null);
  if (direct && sessionsAfter !== 0) throw new Error(`${driver} left sessions after parity verification`);
  return { ...verified, sessionsAfter };
}

async function labelledSessionCount(harness: CustomerPostgresHarness, label: string): Promise<number> {
  const [row] = await harness.admin<{ count: number }[]>`
    SELECT count(*)::int AS count FROM pg_stat_activity
    WHERE datname = current_database() AND application_name = ${label}`;
  return row?.count ?? 0;
}

async function waitForZeroSessions(harness: CustomerPostgresHarness, label: string): Promise<number> {
  const deadline = Date.now() + 2_000;
  for (;;) {
    const count = await labelledSessionCount(harness, label);
    if (count === 0 || Date.now() >= deadline) return count;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
}

function aggregateSamples(samples: DriverSample[]) {
  const pooledRate = (
    runs: DriverSample[],
    rateKey: 'successfulPerSecond' | 'attemptedPerSecond',
    countKey: 'successfulSamples' | 'attemptedSamples',
  ) => {
    const totalCount = runs.reduce((sum, sample) => sum + sample[countKey], 0);
    const totalSeconds = runs.reduce((sum, sample) => {
      const rate = sample[rateKey];
      return sum + (rate > 0 ? sample[countKey] / rate : 0);
    }, 0);
    return totalSeconds > 0 ? roundMs(totalCount / totalSeconds) : 0;
  };
  const phaseSummary = (runs: DriverSample[], bucket: 'coldTelemetry' | 'warmTelemetry' | 'concurrentTelemetry') => ({
    admission: summary(runs.flatMap((sample) => sample[bucket].phaseSamples.admission)),
    acquire: summary(runs.flatMap((sample) => sample[bucket].phaseSamples.acquire)),
    finish: summary(runs.flatMap((sample) => sample[bucket].phaseSamples.finish)),
  });
  return Object.fromEntries(scenarios.map((name) => [name, Object.fromEntries(drivers.map((driver) => {
    const runs = samples.filter((sample) => sample.name === name && sample.driver === driver);
    return [driver, {
      runs: runs.length,
      coldMs: summary(runs.map((sample) => sample.coldMs)),
      warm: summary(runs.flatMap((sample) => sample.warmMs)),
      concurrent: summary(runs.flatMap((sample) => sample.concurrentMs)),
      failedLatency: summary(runs.flatMap((sample) => sample.failedLatencyMs)),
      errors: runs.reduce((sum, sample) => sum + sample.errors, 0),
      successfulSamples: runs.reduce((sum, sample) => sum + sample.successfulSamples, 0),
      attemptedSamples: runs.reduce((sum, sample) => sum + sample.attemptedSamples, 0),
      successfulPerSecond: pooledRate(runs, 'successfulPerSecond', 'successfulSamples'),
      attemptedPerSecond: pooledRate(runs, 'attemptedPerSecond', 'attemptedSamples'),
      recoveryMs: {
        '22012': summary(runs.map((sample) => sample.recoveryMs['22012'])),
        '57014': summary(runs.map((sample) => sample.recoveryMs['57014'])),
      },
      connectionsOpened: runs.reduce((sum, sample) =>
        sum + sample.coldTelemetry.connectionsOpened + sample.warmTelemetry.connectionsOpened + sample.concurrentTelemetry.connectionsOpened, 0),
      coldConnectMs: summary(runs.map((sample) => sample.coldTelemetry.connectMs)),
      statements: summary(runs.map((sample) =>
        sample.coldTelemetry.statements + sample.warmTelemetry.statements + sample.concurrentTelemetry.statements)),
      transactions: summary(runs.map((sample) =>
        sample.coldTelemetry.transactions + sample.warmTelemetry.transactions + sample.concurrentTelemetry.transactions)),
      phases: {
        cold: phaseSummary(runs, 'coldTelemetry'),
        warm: phaseSummary(runs, 'warmTelemetry'),
        concurrent: phaseSummary(runs, 'concurrentTelemetry'),
      },
      cpuUserMs: roundMs(runs.reduce((sum, sample) => sum + sample.resources.cpuUserMs, 0)),
      cpuSystemMs: roundMs(runs.reduce((sum, sample) => sum + sample.resources.cpuSystemMs, 0)),
      heapUsedGrowthBytes: summary(runs.map((sample) => sample.resources.heapUsedAfterBytes - sample.resources.heapUsedBeforeBytes)),
      rssGrowthBytes: summary(runs.map((sample) => sample.resources.rssAfterBytes - sample.resources.rssBeforeBytes)),
    }];
  }))]));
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
  const target = pooler ? 'isolated-pooler' : 'direct';
  const direct = target === 'direct';
  const parity = [];
  for (const driver of drivers) {
    parity.push(await verifyDriver(driver, url.href, harness, driverLabel(driver), direct));
  }
  const samples: DriverSample[] = [];
  for (const name of scenarios) {
    let reference: unknown;
    let order = 0;
    for (const driver of driverOrder) {
      const label = driverLabel(driver);
      if (direct && await labelledSessionCount(harness, label) !== 0) {
        throw new Error(`Stale ${driver} comparison sessions before sample`);
      }
      const adapter = open(driver, url.href, label);
      let measured: Awaited<ReturnType<typeof measure>> | undefined;
      let sessionsDuring: number | null = null;
      try {
        measured = await measure(adapter, name, scale);
        sessionsDuring = await labelledSessionCount(harness, label).catch(() => null);
        if (reference === undefined) reference = measured.result;
        else deepStrictEqual(measured.result, reference);
      } finally {
        await adapter.close();
      }
      const sessionsAfter = direct ? await waitForZeroSessions(harness, label) :
        await labelledSessionCount(harness, label).catch(() => null);
      if (direct) {
        if (sessionsDuring === null || sessionsDuring < 1 || sessionsDuring > RUNTIME_DATABASE_CLIENT_OPTIONS.max) {
          throw new Error(`${driver} used an unexpected number of pooled sessions`);
        }
        if (sessionsAfter !== 0) throw new Error(`${driver} left pooled sessions after sample`);
      }
      samples.push({
        driver,
        name,
        order,
        ...measured.metrics,
        connections: { sessionsDuring, sessionsAfter },
      });
      order += 1;
    }
  }
  const totalErrors = samples.reduce((sum, sample) => sum + sample.errors, 0);
  const acceptanceFailures = totalErrors > 0
    ? [`driver comparison recorded ${totalErrors} unexpected errors`]
    : [];
  const protocol = [];
  for (const driver of drivers) {
    for (const name of scenarios) {
      const counts = await countProtocol(url, async (address, warmed) => {
        const adapter = open(driver, address, driverLabel(driver));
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
  const warnings: string[] = [];
  for (const name of scenarios) {
    for (const driver of drivers) {
      const warmSamples = samples
        .filter((sample) => sample.name === name && sample.driver === driver)
        .reduce((count, sample) => count + sample.warmMs.length, 0);
      if (warmSamples < 20) warnings.push(`${name}/${driver}: ${warmSamples} warm samples; p95 equals the maximum below 20 samples`);
    }
  }
  return {
    target,
    configuration: {
      level: 'service',
      transport: target,
      pool: { ...RUNTIME_DATABASE_CLIENT_OPTIONS },
      pgLocalSsl: false,
      scenarios: [...scenarios],
    },
    parity,
    samples,
    aggregate: aggregateSamples(samples),
    protocol,
    warnings,
    acceptance: { passed: acceptanceFailures.length === 0, failures: acceptanceFailures },
    limitations: direct ? ['direct loopback transport; representative transaction pooler evidence is required before runtime adoption'] : [],
  };
}
