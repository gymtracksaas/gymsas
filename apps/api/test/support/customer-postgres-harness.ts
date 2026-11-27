import { ConfigService } from '@nestjs/config';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { DatabaseService } from '../../src/database/database.service.js';
import { seedCustomerScopeFixture } from './customer-test-fixtures.js';

export { customerFixture, id } from './customer-test-fixtures.js';
export type { CustomerPostgresAdmin } from './customer-test-fixtures.js';

const POSTGRES_BIN = process.env.GYMTRACK_TEST_PG_BIN ?? '/usr/lib/postgresql/17/bin';
const CHOWN_PROGRAM = '/usr/bin/chown';
const RUNUSER_PROGRAM = '/usr/sbin/runuser';
const MIGRATION_FILE = /^\d{14}_[a-z0-9_]+\.sql$/;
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

/**
 * Drizzle may wrap a failed query; follow causes and pin the underlying SQLSTATE.
 */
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

export type CustomerPostgresHarness = {
  admin: ReturnType<typeof postgres>;
  observer?: ReturnType<typeof postgres>;
  database: DatabaseService;
  runtimeDatabases: DatabaseService[];
  close: () => Promise<void>;
};

/** Boot an isolated PostgreSQL 17 cluster, apply migrations and seed the common customer fixture. */
export async function startCustomerPostgres(
  options: { observer?: boolean; throughVersion?: string; runtimeConnections?: number } = {},
): Promise<CustomerPostgresHarness> {
  const directory = mkdtempSync(
    join(process.cwd(), '.gymtrack-customer-scope-'),
  );
  let started = false;
  let admin: ReturnType<typeof postgres> | undefined;
  let observer: ReturnType<typeof postgres> | undefined;
  let database: DatabaseService | undefined;
  const additionalRuntimeDatabases: DatabaseService[] = [];
  let closed = false;

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    const shutdowns: Promise<unknown>[] = [];
    if (database) shutdowns.push(database.onModuleDestroy());
    shutdowns.push(...additionalRuntimeDatabases.map((runtime) => runtime.onModuleDestroy()));
    if (observer) shutdowns.push(observer.end());
    if (admin) shutdowns.push(admin.end());
    await Promise.allSettled(shutdowns);
    try {
      if (started) {
        pgRun('pg_ctl', [
          '-D',
          join(directory, 'data'),
          '-m',
          'immediate',
          '-w',
          'stop',
        ]);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };

  try {
    // CI runs Node as root and PostgreSQL as postgres. Give postgres ownership
    // of the temporary cluster directory before running initdb.
    if (asRoot) {
      execFileSync(CHOWN_PROGRAM, ['-R', 'postgres:postgres', directory]);
    }
    pgRun('initdb', [
      '-D',
      join(directory, 'data'),
      '-U',
      'postgres',
      '-A',
      'trust',
      '--no-locale',
      '--no-sync',
      '-E',
      'UTF8',
    ]);

    const net = await import('node:net');
    const server = net.createServer();
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 55441;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });

    // Use a private Unix socket because /var/run/postgresql is not writable in CI.
    pgRun('pg_ctl', [
      '-D',
      join(directory, 'data'),
      '-l',
      join(directory, 'server.log'),
      '-o',
      `-h 127.0.0.1 -p ${port} -c fsync=off -c synchronous_commit=off -k ${directory}`,
      '-w',
      'start',
    ]);
    started = true;

    admin = postgres({
      host: '127.0.0.1',
      port,
      database: 'postgres',
      user: 'postgres',
      max: 1,
      onnotice: () => {},
    });
    if (options.observer) {
      observer = postgres({
        host: '127.0.0.1',
        port,
        database: 'postgres',
        user: 'postgres',
        max: 1,
        onnotice: () => {},
      });
    }

    await admin.unsafe(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE SCHEMA supabase_migrations;
      CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);`);

    const migrationDirectory = fileURLToPath(
      new URL('../../../../supabase/migrations/', import.meta.url),
    );
    const entries = readdirSync(migrationDirectory);
    const sqlFiles = entries.filter((name) => name.endsWith('.sql'));
    for (const name of sqlFiles) {
      if (!MIGRATION_FILE.test(name)) {
        throw new Error(`Unexpected migration filename: ${name}`);
      }
    }

    if (options.throughVersion !== undefined && !sqlFiles.some(name => name.slice(0, 14) === options.throughVersion)) {
      throw new Error('Unknown isolated migration boundary');
    }
    const selected = sqlFiles.filter(name => options.throughVersion === undefined || name.slice(0, 14) <= options.throughVersion);
    for (const name of selected.sort()) {
      await admin.unsafe(
        readFileSync(join(migrationDirectory, name), 'utf8'),
      );
      await admin`INSERT INTO supabase_migrations.schema_migrations VALUES (${name.slice(0, 14)})`;
    }
    // The SQL creates this role without LOGIN; enable it for the local runtime connection.
    await admin`ALTER ROLE gymtrack_runtime LOGIN`;
    await seedCustomerScopeFixture(admin);

    database = new DatabaseService(
      new ConfigService({
        DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${port}/postgres?max=1`,
      }),
    );

    const runtimeConnections = options.runtimeConnections ?? 1;
    if (!Number.isInteger(runtimeConnections) || runtimeConnections < 1 || runtimeConnections > 4) {
      throw new Error('Invalid isolated runtime connection count');
    }
    for (let index = 1; index < runtimeConnections; index += 1) {
      additionalRuntimeDatabases.push(new DatabaseService(new ConfigService({
        DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${port}/postgres?max=1`,
      })));
    }

    return { admin, ...(observer ? { observer } : {}), database,
      runtimeDatabases: [database, ...additionalRuntimeDatabases], close };
  } catch (error) {
    await close();
    throw error;
  }
}
