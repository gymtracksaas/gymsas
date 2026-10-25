import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';

const { grantPlatformAdmin } = await import(
  new URL('../../../scripts/admin/bootstrap.mjs', import.meta.url).href
);
const target = '00000000-0000-4000-8000-000000000014';
const rollbackTarget = '00000000-0000-4000-8000-000000000015';
const input = { target: 'dev', projectRef: 'synthetic-isolated',
  operatorRef: '00000000-0000-4000-8000-000000000016' };

describe('operator Platform Admin bootstrap against isolated PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let contender: ReturnType<typeof postgres>;
  beforeAll(async () => {
    harness = await startCustomerPostgres({ observer: true });
    const [server] = await harness.admin`SELECT inet_server_port() AS port`;
    contender = postgres({ host: '127.0.0.1', port: Number(server.port), database: 'postgres',
      user: 'postgres', max: 1, onnotice: () => {} });
    await harness.admin`INSERT INTO auth.users(id) VALUES (${target}), (${rollbackTarget})`;
  });
  afterAll(async () => {
    await contender?.end({ timeout: 5 });
    await harness?.close();
  });

  it('serializes two independent, observably overlapping first grants and exposes normal runtime eligibility', async () => {
    const [firstPid] = await harness.observer!`SELECT pg_backend_pid() AS pid`;
    const [secondPid] = await contender`SELECT pg_backend_pid() AS pid`;
    expect(firstPid.pid).not.toBe(secondPid.pid);
    let attempts: Promise<string>[] = [];
    await harness.admin.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(14, 1)`;
      attempts = [grantPlatformAdmin(harness.observer, input, target), grantPlatformAdmin(contender, input, target)];
      // Attach rejection handlers immediately; assert their actual results after releasing the lock.
      for (const attempt of attempts) void attempt.catch(() => {});
      let waiting = 0;
      for (let n = 0; n < 100; n += 1) {
        await tx`SELECT pg_stat_clear_snapshot()`;
        const [row] = await tx`SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE pid IN (${firstPid.pid}, ${secondPid.pid}) AND wait_event = 'advisory'`;
        waiting = row.count;
        if (waiting === 2) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      expect(waiting).toBe(2);
    });
    expect((await Promise.all(attempts)).sort()).toEqual(['created', 'unchanged']);
    const [grant] = await harness.admin`SELECT * FROM private.platform_admins WHERE auth_user_id = ${target}`;
    const eligible = () => harness.database.withIdentity(target, tx => new PlatformAdminService().isEligible(tx, target));
    expect(await eligible()).toBe(true);
    expect(await grantPlatformAdmin(harness.admin, input, target)).toBe('unchanged');
    const [repeated] = await harness.admin`SELECT * FROM private.platform_admins WHERE auth_user_id = ${target}`;
    expect(repeated).toEqual(grant);
    await harness.admin`UPDATE private.platform_admins SET revoked_at = now(), revoked_by_auth_user_id = ${target} WHERE auth_user_id = ${target}`;
    expect(await eligible()).toBe(false);
    expect(await grantPlatformAdmin(harness.admin, input, target)).toBe('restored');
    expect(await eligible()).toBe(true);
    const audits = await harness.admin`SELECT actor_auth_user_id, metadata FROM private.audit_events
      WHERE event_type = 'platform_admin.bootstrap' AND resource_id = ${target}`;
    expect(audits).toHaveLength(4);
    for (const audit of audits) {
      expect(audit.actor_auth_user_id).toBeNull();
      expect(audit.metadata).toMatchObject({ operator_ref: input.operatorRef, database_session_user: 'postgres' });
    }
    expect(new Set(audits.map(row => row.metadata.operation_id)).size).toBe(4);
  });

  it('rolls back the grant if audit insertion fails and refuses a restricted runtime session', async () => {
    await harness.admin.unsafe(`CREATE FUNCTION private.reject_bootstrap_test_audit() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit refusal'; END $$;
      CREATE TRIGGER reject_bootstrap_test_audit BEFORE INSERT ON private.audit_events
      FOR EACH ROW EXECUTE FUNCTION private.reject_bootstrap_test_audit()`);
    try {
      await expect(grantPlatformAdmin(harness.admin, input, rollbackTarget)).rejects.toThrow();
      const rows = await harness.admin`SELECT * FROM private.platform_admins WHERE auth_user_id = ${rollbackTarget}`;
      expect(rows).toHaveLength(0);
    } finally {
      await harness.admin.unsafe('DROP TRIGGER reject_bootstrap_test_audit ON private.audit_events; DROP FUNCTION private.reject_bootstrap_test_audit()');
    }
    const [server] = await harness.admin`SELECT inet_server_port() AS port`;
    const runtime = postgres({ host: '127.0.0.1', port: Number(server.port), database: 'postgres', user: 'gymtrack_runtime', max: 1 });
    try {
      await expect(grantPlatformAdmin(runtime, input, rollbackTarget)).rejects.toThrow('Operator database session required.');
    } finally { await runtime.end({ timeout: 5 }); }
  });
});
