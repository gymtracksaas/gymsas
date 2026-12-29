import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const { sessionPlatformFixture } = await import(
  new URL('../../../../scripts/db/session-platform-fixture.ts', import.meta.url).href
) as { sessionPlatformFixture: string };
const migrationDirectory = fileURLToPath(new URL('../../../../supabase/migrations/', import.meta.url));
const migrationFile = /^\d{14}_[a-z0-9_]+\.sql$/;

export function customerAdmin(host: string, port: number, database = 'postgres') {
  return postgres({ host, port, database, user: 'postgres', max: 1, connect_timeout: 5, onnotice: () => {} });
}

export function customerTemplateEndpoint() {
  const name = process.env.GYMTRACK_TEST_DATABASE_TEMPLATE;
  if (!name) return;
  const socket = process.env.GYMTRACK_TEST_DATABASE_SOCKET;
  const port = Number(process.env.GYMTRACK_TEST_DATABASE_PORT);
  if (name !== 'template_gymtrack' || !socket?.startsWith('/') || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid isolated customer template configuration');
  }
  return { name, socket, port };
}

export async function applyCustomerMigrations(
  admin: ReturnType<typeof postgres>,
  { afterVersion, throughVersion }: { afterVersion?: string; throughVersion?: string },
) {
  const sqlFiles = readdirSync(migrationDirectory).filter(name => name.endsWith('.sql')).sort();
  if (sqlFiles.length === 0) throw new Error('No isolated migrations were found');
  for (const name of sqlFiles) {
    if (!migrationFile.test(name)) throw new Error(`Unexpected migration filename: ${name}`);
  }
  for (const boundary of [afterVersion, throughVersion]) {
    if (boundary !== undefined && !sqlFiles.some(name => name.slice(0, 14) === boundary)) {
      throw new Error('Unknown isolated migration boundary');
    }
  }
  for (const name of sqlFiles) {
    const version = name.slice(0, 14);
    if (afterVersion !== undefined && version <= afterVersion) continue;
    if (throughVersion !== undefined && version > throughVersion) break;
    await admin.unsafe(readFileSync(join(migrationDirectory, name), 'utf8'));
    await admin`INSERT INTO supabase_migrations.schema_migrations VALUES (${version})`;
  }
}

export async function installSessionBootstrap(admin: ReturnType<typeof postgres>) {
  const migration = readFileSync(join(migrationDirectory, '20261227112300_session_expiry.sql'), 'utf8');
  for (const name of ['session_is_active', 'bootstrap_session_read']) {
    const start = migration.indexOf(`CREATE FUNCTION private.${name}(`);
    const end = migration.indexOf('\n$$;', start);
    if (start < 0 || end < 0) throw new Error(`Session function not found: ${name}`);
    await admin.unsafe(migration.slice(start, end + 4));
  }
  await admin.unsafe(`GRANT EXECUTE ON FUNCTION private.session_is_active(uuid),
    private.bootstrap_session_read(uuid, uuid, integer, integer) TO gymtrack_runtime`);
}

export async function prepareCustomerDatabase(admin: ReturnType<typeof postgres>, throughVersion?: string) {
  await admin.unsafe(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE SCHEMA storage;
    CREATE TABLE storage.objects (id uuid PRIMARY KEY, bucket_id text NOT NULL);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE SCHEMA supabase_migrations;
    CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);`);

  await admin.unsafe(sessionPlatformFixture);

  await applyCustomerMigrations(admin, { throughVersion });
  await admin`ALTER ROLE gymtrack_runtime LOGIN`;
}

export async function cloneCustomerDatabase(control: ReturnType<typeof postgres>, database: string, template: string) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await control`CREATE DATABASE ${control(database)} TEMPLATE ${control(template)}`;
      return;
    } catch (error) {
      if (!(error instanceof postgres.PostgresError) || error.code !== '55006' || attempt === 7) throw error;
      await setTimeout(125 * (attempt + 1));
    }
  }
}
