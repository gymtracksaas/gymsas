import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  new URL('../../supabase/migrations/20260929120000_secure_organizations_runtime.sql', import.meta.url),
  'utf8',
);
const runner = readFileSync(new URL('./migrate.sh', import.meta.url), 'utf8');

test('forward migration preserves the public table and applies private RLS posture', () => {
  assert.match(migration, /ALTER TABLE public\.organizations SET SCHEMA app_private/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /REVOKE ALL ON TABLE app_private\.organizations FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(migration, /already exists; refusing an implicit merge/);
});

test('migration runner limits apply to authorized CI on develop', () => {
  assert.match(runner, /DEV_MIGRATION_AUTHORIZED:-/);
  assert.match(runner, /CI_PIPELINE_SOURCE[^\n]*push/);
  assert.match(runner, /CI_COMMIT_BRANCH[^\n]*develop/);
  assert.match(runner, /db push --db-url .*--yes --skip-vault/);
  assert.match(runner, /Unknown migration command/);
});
