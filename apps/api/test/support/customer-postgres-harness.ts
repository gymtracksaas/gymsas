import { ConfigService } from '@nestjs/config';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
const MIGRATION_DIRECTORY = fileURLToPath(
  new URL('../../../../supabase/migrations/', import.meta.url),
);
const DATABASE_NAME = /^[a-z][a-z0-9_]{0,62}$/;
const LOOPBACK_HOST = '127.0.0.1';
const DISPOSABLE_SERVER_OPTIONS =
  '-c fsync=off -c synchronous_commit=off -c full_page_writes=off';
const CLONE_ATTEMPTS = 12;
const CLONE_RETRY_CODES = new Set(['40001', '40P01', '42P04', '55006', '55P03']);
const asRoot = process.platform !== 'win32' && process.getuid?.() === 0;

type PostgresExecutable = 'initdb' | 'pg_ctl';
type PostgresClient = ReturnType<typeof postgres>;
export type CustomerPostgresOptions = {
  observer?: boolean;
  throughVersion?: string;
  runtimeConnections?: number;
};
type TemplateCluster = { port: number; template: string };

export const TEMPLATE_DATABASE_NAME = 'gymtrack_template';

export type DisposableCluster = { directory: string; port: number };

export type CustomerPostgresHarness = {
  admin: PostgresClient;
  observer?: PostgresClient;
  database: DatabaseService;
  runtimeDatabases: DatabaseService[];
  close: () => Promise<void>;
};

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

export function connectPostgres(port: number, database: string): PostgresClient {
  return postgres({
    host: LOOPBACK_HOST,
    port,
    database,
    user: 'postgres',
    max: 1,
    onnotice: () => {},
  });
}

async function freeLoopbackPort(): Promise<number> {
  const net = await import('node:net');
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK_HOST, resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 55441;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

export function stopDisposableCluster(cluster: DisposableCluster): void {
  pgRun('pg_ctl', [
    '-D',
    join(cluster.directory, 'data'),
    '-m',
    'immediate',
    '-w',
    'stop',
  ]);
}

function stopQuietly(cluster: DisposableCluster): void {
  try {
    stopDisposableCluster(cluster);
  } catch {
    return;
  }
}

export async function startDisposableCluster(
  prefix: string,
): Promise<DisposableCluster> {
  // CI runs Node as root and PostgreSQL as postgres. Give postgres ownership of
  // the temporary cluster directory before running initdb.
  const directory = mkdtempSync(join(tmpdir(), prefix));
  const port = await freeLoopbackPort();
  try {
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
      '-E',
      'UTF8',
      '--no-sync',
    ]);
    // A private Unix socket keeps /var/run/postgresql out of the picture in CI.
    pgRun('pg_ctl', [
      '-D',
      join(directory, 'data'),
      '-l',
      join(directory, 'server.log'),
      '-o',
      `-h ${LOOPBACK_HOST} -p ${port} -k ${directory} ${DISPOSABLE_SERVER_OPTIONS}`,
      '-w',
      'start',
    ]);
  } catch (error) {
    stopQuietly({ directory, port });
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  return { directory, port };
}

export async function provisionCustomerDatabase(
  admin: PostgresClient,
  throughVersion?: string,
): Promise<void> {
  await admin.unsafe(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE SCHEMA supabase_migrations;
    CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);`);

  const sqlFiles = readdirSync(MIGRATION_DIRECTORY).filter((name) =>
    name.endsWith('.sql'),
  );
  for (const name of sqlFiles) {
    if (!MIGRATION_FILE.test(name)) {
      throw new Error(`Unexpected migration filename: ${name}`);
    }
  }

  if (
    throughVersion !== undefined &&
    !sqlFiles.some((name) => name.slice(0, 14) === throughVersion)
  ) {
    throw new Error('Unknown isolated migration boundary');
  }
  const selected = sqlFiles.filter(
    (name) =>
      throughVersion === undefined || name.slice(0, 14) <= throughVersion,
  );
  for (const name of selected.sort()) {
    await admin.unsafe(readFileSync(join(MIGRATION_DIRECTORY, name), 'utf8'));
    await admin`INSERT INTO supabase_migrations.schema_migrations VALUES (${name.slice(0, 14)})`;
  }
  // The SQL creates this role without LOGIN; enable it for the local runtime connection.
  await admin`ALTER ROLE gymtrack_runtime LOGIN`;
  await seedCustomerScopeFixture(admin);
}

function runtimeDatabase(port: number, database: string): DatabaseService {
  return new DatabaseService(
    new ConfigService({
      DATABASE_URL: `postgresql://gymtrack_runtime@${LOOPBACK_HOST}:${port}/${database}?max=1`,
    }),
  );
}

function runtimeConnectionCount(value: number | undefined): number {
  const runtimeConnections = value ?? 1;
  if (
    !Number.isInteger(runtimeConnections) ||
    runtimeConnections < 1 ||
    runtimeConnections > 4
  ) {
    throw new Error('Invalid isolated runtime connection count');
  }
  return runtimeConnections;
}

function templateCluster(): TemplateCluster | undefined {
  const port = Number(process.env.GYMTRACK_TEMPLATE_PG_PORT ?? '');
  const template = process.env.GYMTRACK_TEMPLATE_PG_DATABASE ?? '';
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  if (!DATABASE_NAME.test(template)) return undefined;
  return { port, template };
}

function cloneErrorIsRetryable(error: unknown): boolean {
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && CLONE_RETRY_CODES.has(code);
}

async function createDatabaseFromTemplate(
  superuser: PostgresClient,
  template: string,
  name: string,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await superuser.unsafe(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
      return;
    } catch (error) {
      if (attempt >= CLONE_ATTEMPTS || !cloneErrorIsRetryable(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 50));
    }
  }
}

async function customerPostgresHarness(
  port: number,
  database: string,
  options: CustomerPostgresOptions,
  release: () => Promise<void>,
): Promise<CustomerPostgresHarness> {
  const admin = connectPostgres(port, database);
  let observer: PostgresClient | undefined;
  let runtimeDatabases: DatabaseService[] = [];
  let closed = false;

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    const shutdowns: Promise<unknown>[] = [
      ...runtimeDatabases.map((runtime) => runtime.onModuleDestroy()),
      ...(observer ? [observer.end()] : []),
      admin.end(),
    ];
    await Promise.allSettled(shutdowns);
    await release();
  };

  try {
    if (options.observer) {
      observer = connectPostgres(port, database);
    }
    const runtimeConnections = runtimeConnectionCount(options.runtimeConnections);
    runtimeDatabases = Array.from({ length: runtimeConnections }, () =>
      runtimeDatabase(port, database),
    );

    return {
      admin,
      ...(observer ? { observer } : {}),
      database: runtimeDatabases[0],
      runtimeDatabases,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

async function startPrivateClusterPostgres(
  options: CustomerPostgresOptions,
): Promise<CustomerPostgresHarness> {
  const cluster = await startDisposableCluster('gymtrack-customer-scope-');
  let released = false;
  const release = async (): Promise<void> => {
    if (released) return;
    released = true;
    try {
      stopDisposableCluster(cluster);
    } finally {
      rmSync(cluster.directory, { recursive: true, force: true });
    }
  };

  try {
    const admin = connectPostgres(cluster.port, 'postgres');
    try {
      await provisionCustomerDatabase(admin, options.throughVersion);
    } finally {
      await admin.end();
    }
    return await customerPostgresHarness(cluster.port, 'postgres', options, release);
  } catch (error) {
    await release().catch(() => undefined);
    throw error;
  }
}

async function startClonedPostgres(
  cluster: TemplateCluster,
  options: CustomerPostgresOptions,
): Promise<CustomerPostgresHarness> {
  const name = `gymtrack_test_${process.pid}_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const superuser = connectPostgres(cluster.port, 'postgres');
  let released = false;
  const release = async (): Promise<void> => {
    if (released) return;
    released = true;
    try {
      await superuser.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    } finally {
      await superuser.end();
    }
  };

  try {
    await createDatabaseFromTemplate(superuser, cluster.template, name);
    return await customerPostgresHarness(cluster.port, name, options, release);
  } catch (error) {
    await release().catch(() => undefined);
    throw error;
  }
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

export async function startCustomerPostgres(
  options: CustomerPostgresOptions = {},
): Promise<CustomerPostgresHarness> {
  const shared = options.throughVersion === undefined ? templateCluster() : undefined;
  return shared
    ? startClonedPostgres(shared, options)
    : startPrivateClusterPostgres(options);
}
