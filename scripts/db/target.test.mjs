import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyMigrationTarget } from './assert-target.mjs';

const projectRef = 'hlycqcypnlycidpgkkyb';
const poolerHost = 'aws-1-eu-west-1.pooler.supabase.com';
const registry = {
  dev: { verified: true, projectRef, apiUrl: `https://${projectRef}.supabase.co` },
  prod: { verified: true, projectRef: 'b'.repeat(20), apiUrl: `https://${'b'.repeat(20)}.supabase.co` },
};

test('accepts only the authorized DEV session pooler', () => {
  assert.equal(
    verifyMigrationTarget('dev', {
      targetEnv: 'dev',
      migrationDatabaseUrl: `postgresql://postgres.${projectRef}:synthetic@${poolerHost}:5432/postgres`,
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
      migrationDatabaseUrl: `postgresql://postgres.${prodRef}:synthetic@${poolerHost}:5432/postgres`,
      registry,
    }),
    /valid migration database URL/,
  );
});

test('rejects a PROD target selection from the DEV command', () => {
  assert.throws(
    () => verifyMigrationTarget('prod', {
      targetEnv: 'prod',
      migrationDatabaseUrl: `postgresql://postgres.${projectRef}:synthetic@${poolerHost}:5432/postgres`,
      registry,
    }),
    /DEV only/,
  );
});


test('rejects the IPv6 direct database endpoint for GitLab migration CI', () => {
  assert.throws(
    () => verifyMigrationTarget('dev', {
      targetEnv: 'dev',
      migrationDatabaseUrl: `postgresql://postgres:synthetic@db.${projectRef}.supabase.co:5432/postgres`,
      registry,
    }),
    /valid migration database URL/,
  );
});
