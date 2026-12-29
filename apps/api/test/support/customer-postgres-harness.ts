import { ConfigService } from '@nestjs/config';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statfsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { DatabaseService } from '../../src/database/database.service.js';
import { seedCustomerScopeFixture } from './customer-test-fixtures.js';
import { cloneCustomerDatabase, customerAdmin, customerTemplateEndpoint, prepareCustomerDatabase } from './isolated-customer-db.js';

export { customerFixture, id } from './customer-test-fixtures.js';
export type { CustomerPostgresAdmin } from './customer-test-fixtures.js';

const POSTGRES_BIN = process.env.GYMTRACK_TEST_PG_BIN ?? '/usr/lib/postgresql/17/bin';
const CHOWN_PROGRAM = '/usr/bin/chown';
const RUNUSER_PROGRAM = '/usr/sbin/runuser';
const asRoot = process.platform !== 'win32' && process.getuid?.() === 0;

type PostgresExecutable = 'initdb' | 'pg_ctl';

function postgresProgram(name: PostgresExecutable): string {
  return join(POSTGRES_BIN, name);
}

function pgRun(name: PostgresExecutable, args: readonly string[]): void {
  const program = postgresProgram(name);
  execFileSync(
    asRoot ? RUNUSER_PROGRAM : program,
    asRoot ? ['-u', 'postgres', '--', program, ...args] : [...args],
    { stdio: 'ignore', timeout: 120_000 },
  );
}

export function expectDatabaseCode(rejected: unknown, code: string): void {
  let current: unknown = rejected;
  let depth = 0;
  while (current && typeof current === 'object' && depth < 10) {
    const candidate = current as { code?: unknown; cause?: unknown };
    if (candidate.code === code) return;
    current = candidate.cause;
    depth += 1;
  }
  throw new Error(
    `Expected a driver error with code ${code}, received: ${String(rejected)}`,
  );
}

export async function holdPoolSlots(database: DatabaseService, count: number): Promise<() => Promise<void>> {
  const releases: (() => void)[] = [];
  const holders: Promise<void>[] = [];
  for (let slot = 0; slot < count; slot += 1) {
    let acquired!: () => void;
    const ready = new Promise<void>((resolve) => { acquired = resolve; });
    let release!: () => void;
    const done = new Promise<void>((resolve) => { release = resolve; });
    releases.push(release);
    holders.push(database.db.$client.begin(async (tx) => {
      await tx`SELECT 1`;
      acquired();
      await done;
    }));
    await ready;
  }
  return async () => {
    for (const release of releases) release();
    await Promise.allSettled(holders);
  };
}

export type CustomerPostgresHarness = {
  admin: ReturnType<typeof postgres>;
  observer?: ReturnType<typeof postgres>;
  database: DatabaseService;
  runtimeDatabases: DatabaseService[];
  databaseName: string;
  port: number;
  close: () => Promise<void>;
};

type CustomerPostgresOptions = {
  observer?: boolean;
  trackPlanning?: boolean;
  throughVersion?: string;
  runtimeConnections?: number;
  isolation?: 'template' | 'cluster';
};

async function unusedLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
  if (!address || typeof address === 'string') throw new Error('Unable to allocate an isolated PostgreSQL port');
  return address.port;
}

const START_ATTEMPTS = 3;

async function startCluster(directory: string, trackPlanning: boolean): Promise<number> {
  const log = join(directory, 'server.log');
  for (let attempt = 1; ; attempt += 1) {
    const port = await unusedLoopbackPort();
    try {
      pgRun('pg_ctl', [
        '-D', join(directory, 'data'), '-l', log,
        '-o', `-h 127.0.0.1 -p ${port} -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c shared_buffers=256MB${trackPlanning ? ' -c shared_preload_libraries=pg_stat_statements -c pg_stat_statements.track_planning=on' : ''} -k "${directory}"`,
        '-w', 'start',
      ]);
      return port;
    } catch (error) {
      let serverLog = '';
      try {
        serverLog = readFileSync(log, 'utf8');
      } catch {
        throw error;
      }
      if (attempt < START_ATTEMPTS && serverLog.includes('Address already in use')) {
        rmSync(log, { force: true });
        continue;
      }
      throw new Error(`Isolated PostgreSQL did not start: ${serverLog.slice(-2_000)}`, { cause: error });
    }
  }
}

function createClusterDirectory(): string {
  if (process.platform === 'linux') {
    try {
      const { bavail, bsize } = statfsSync('/dev/shm', { bigint: true });
      if (bavail * bsize >= 1_073_741_824n) {
        return mkdtempSync('/dev/shm/gymtrack-customer-scope-');
      }
    } catch {
      return mkdtempSync(join(tmpdir(), 'gymtrack-customer-scope-'));
    }
  }
  return mkdtempSync(join(tmpdir(), 'gymtrack-customer-scope-'));
}

export async function startCustomerPostgres(
  options: CustomerPostgresOptions = {},
): Promise<CustomerPostgresHarness> {
  const runtimeConnections = options.runtimeConnections ?? 1;
  if (!Number.isInteger(runtimeConnections) || runtimeConnections < 1 || runtimeConnections > 4) {
    throw new Error('Invalid isolated runtime connection count');
  }
  const template = options.isolation === 'template' ? customerTemplateEndpoint() : undefined;
  if (template && options.throughVersion !== undefined) {
    throw new Error('Migration-boundary tests require a standalone cluster');
  }
  const databaseName = template ? `gymtrack_test_${randomUUID().replaceAll('-', '')}` : 'postgres';
  let port = template?.port ?? 0;
  let directory: string | undefined;
  let initialized = false;
  let control: ReturnType<typeof postgres> | undefined;
  let cloned = false;
  let admin: ReturnType<typeof postgres> | undefined;
  let observer: ReturnType<typeof postgres> | undefined;
  const runtimeDatabases: DatabaseService[] = [];
  let closing: Promise<void> | undefined;

  async function release(): Promise<void> {
    const failures = (await Promise.allSettled([
      ...runtimeDatabases.map(runtime => runtime.onModuleDestroy()),
      observer?.end({ timeout: 5 }),
      admin?.end({ timeout: 5 }),
    ])).flatMap(result => result.status === 'rejected' ? [result.reason as unknown] : []);
    if (control) {
      try {
        if (cloned) await control`DROP DATABASE IF EXISTS ${control(databaseName)}`;
      } catch (error) {
        failures.push(error);
      } finally {
        try {
          await control.end({ timeout: 5 });
        } catch (error) {
          failures.push(error);
        }
      }
    }
    if (directory) {
      try {
        if (initialized) {
          const data = join(directory, 'data');
          let running = true;
          try {
            pgRun('pg_ctl', ['-D', data, 'status']);
          } catch (error) {
            if ((error as { status?: number }).status !== 3) throw error;
            running = false;
          }
          if (running) pgRun('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
        }
        rmSync(directory, { recursive: true, force: true });
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, `Cleanup failed for isolated customer database ${databaseName}`);
  }
  const close = () => closing ??= release();

  try {
    if (template) {
      control = customerAdmin(template.socket, port);
      await cloneCustomerDatabase(control, databaseName, template.name);
      cloned = true;
    } else {
      directory = createClusterDirectory();
      if (asRoot) execFileSync(CHOWN_PROGRAM, ['-R', 'postgres:postgres', directory]);
      pgRun('initdb', [
        '-D', join(directory, 'data'), '-U', 'postgres', '-A', 'trust', '--no-locale', '--no-sync', '-E', 'UTF8',
      ]);
      initialized = true;
      port = await startCluster(directory, options.trackPlanning === true);
    }

    admin = customerAdmin('127.0.0.1', port, databaseName);
    if (options.observer) observer = customerAdmin('127.0.0.1', port, databaseName);
    if (!template) {
      await prepareCustomerDatabase(admin, options.throughVersion);
      await seedCustomerScopeFixture(admin);
    }

    const config = new ConfigService({
      DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${port}/${databaseName}?max=1`,
    });
    for (let index = 0; index < runtimeConnections; index += 1) {
      runtimeDatabases.push(new DatabaseService(config));
    }

    return { admin, ...(observer ? { observer } : {}), database: runtimeDatabases[0],
      runtimeDatabases, databaseName, port, close };
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Could not start and clean up the isolated customer database');
    }
    throw error;
  }
}
