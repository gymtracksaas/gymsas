import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyMigrationTarget } from './assert-target.mjs';

const projectRef = 'hlycqcypnlycidpgkkyb';
const registry = {
  dev: { verified: true, projectRef, apiUrl: `https://${projectRef}.supabase.co` },
  prod: { verified: true, projectRef: 'b'.repeat(20), apiUrl: `https://${'b'.repeat(20)}.supabase.co` },
};

test('accepts only an explicitly registered DEV database host', () => {
  assert.equal(
    verifyMigrationTarget('dev', {
      targetEnv: 'dev',
      migrationDatabaseUrl: `postgresql://migration:synthetic@db.${projectRef}.supabase.co:5432/postgres`,
      registry,
    }),
    projectRef,
  );
});

test('refuses an unknown DEV identity', () => {
  assert.throws(
    () => verifyMigrationTarget('dev', { targetEnv: 'dev', migrationDatabaseUrl: 'postgresql://x', registry: { dev: {} } }),
    /BLOCKED/,
  );
});

test('rejects a PROD ref even when the supplied database URL points there', () => {
  const prodRef = registry.prod.projectRef;
  assert.throws(
    () => verifyMigrationTarget('dev', {
      targetEnv: 'dev',
      migrationDatabaseUrl: `postgresql://migration:synthetic@db.${prodRef}.supabase.co:5432/postgres`,
      registry,
    }),
    /does not match the registered DEV/,
  );
});

test('rejects a PROD target selection from the DEV command', () => {
  assert.throws(
    () => verifyMigrationTarget('prod', {
      targetEnv: 'prod',
      migrationDatabaseUrl: `postgresql://migration:synthetic@db.${projectRef}.supabase.co:5432/postgres`,
      registry,
    }),
    /DEV only/,
  );
});
