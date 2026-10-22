Warning: truncated output (original token count: 18703)
Total output lines: 1457

import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseService } from '../src/database/database.service.js';
import { MeService } from '../src/me/me.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { PlatformAdminGuard } from '../src/platform-admin/platform-admin.guard.js';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { AdminProvisioningService } from '../src/admin-provisioning/admin-provisioning.service.js';
import { AdminLifecycleService } from '../src/admin-lifecycle/admin-lifecycle.service.js';
import { OwnerInvitationsService } from '../src/owner-invitations/owner-invitations.service.js';
import { OwnerInvitationAcceptanceService } from '../src/owner-invitations/owner-invitation-acceptance.service.js';
import { CurrentAuthAccountService } from '../src/owner-invitations/current-auth-account.service.js';
import { acquireOrganizationMutex } from '../src/admin-provisioning/organization-write-lock.js';

const socket = process.env.GYMTRACK_TEST_DATABASE_SOCKET;
if (!socket?.startsWith('/tmp/gymtrack-rls.')) {
  throw new Error(
    'Use scripts/db/test-isolated.sh; hosted targets are forbidden',
  );
}
const admin = postgres({
  host: socket,
  port: 55440,
  user: 'postgres',
  database: 'postgres',
  max: 1,
  onnotice: () => {},
});
const migrationDir = new URL('../../../supabase/migrations/', import.meta.url);
const { inspectCatalog, verifySnapshot, verifyLocalMigrations } = await import(
  new URL('../../../scripts/db/verify-state.mjs', import.meta.url).href
);
const { pg17CreatorFixture } = await import(new URL('../../../scripts/db/verify-state.mjs', import.meta.url).href);
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const atlas = id(1),
  rif = id(2);
const owner = id(10),
  manager = id(11),
  emptyManager = id(12),
  multi = id(13),
  rifOwner = id(14),
  revoked = id(15),
  platformAdmin = id(16),
  revokedPlatformAdmin = id(17),
  activationOwner = id(18),
  secondActivationOwner = id(19);
const provisioningOwner = id(1201),
  provisioningManager = id(1202),
  suspendedOwner = id(1203),
  suspendedManager = id(1204);
const mutationOwner = id(1205),
  mutationScopeOwner = id(1206),
  mutationOrganization = id(38);
let database: DatabaseService;
let me: MeService;
let platformAdminGuard: PlatformAdminGuard;
let adminProvisioning: AdminProvisioningService;
let adminLifecycle: AdminLifecycleService;
let ownerInvitations: OwnerInvitationsService;
let ownerAcceptance: OwnerInvitationAcceptanceService;
let testAuthAccounts: Map<string, { id: string; email: string; confirmed: boolean }>;
let migrationClient: ReturnType<typeof postgres>;

beforeAll(async () => {
  await admin.unsafe(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);`);
  await admin`CREATE ROLE gymtrack_migrator LOGIN NOSUPERUSER CREATEROLE NOCREATEDB NOBYPASSRLS`;
  await admin`GRANT USAGE ON SCHEMA supabase_migrations TO gymtrack_migrator`;
  await admin`GRANT SELECT ON supabase_migrations.schema_migrations TO gymtrack_migrator`;
  migrationClient = postgres({ host: '127.0.0.1', port: 55440, user: 'gymtrack_migrator', database: 'postgres', max: 1, onnotice: () => {} });
  verifyLocalMigrations();
  for (const name of readdirSync(migrationDir)
    .filter(
      (name) => name.endsWith('.sql') && name.slice(0, 14) < '20261001100914',
    )
    .sort()) {
    await admin.unsafe(readFileSync(new URL(name, migrationDir), 'utf8'));
    // The first historical Supabase observation already had RLS enabled.
    if (name.startsWith('20260928225500'))
      await admin`ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY`;
    await admin`INSERT INTO supabase_migrations.schema_migrations VALUES (${name.slice(0, 14)})`;
    await admin.unsafe(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='app_private') THEN
        GRANT USAGE ON SCHEMA app_private TO gymtrack_migrator;
      END IF;
      IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='app') THEN
        GRANT USAGE ON SCHEMA app TO gymtrack_migrator;
      END IF;
    END $$`);
    const state = await migrationClient.begin('read only', (tx) => inspectCatalog(tx, pg17CreatorFixture));
    verifySnapshot('before', state, pg17CreatorFixture);
  }
  for (const user of [
    owner,
    manager,
    emptyManager,
    multi,
    rifOwner,
    revoked,
    platformAdmin,
    revokedPlatformAdmin,
    activationOwner,
    secondActivationOwner,
    provisioningOwner,
    provisioningManager,
    suspendedOwner,
    suspendedManager,
    mutationOwner,
    mutationScopeOwner,
  ]) {
    await admin`INSERT INTO auth.users VALUES (${user})`;
  }
  await admin`INSERT INTO app.organizations (id,name,slug) VALUES
    (${atlas},'Atlas','atlas-test'),(${rif},'Rif','rif-test')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES
    (${id(20)},${atlas},'Atlas One'),(${id(21)},${atlas},'Atlas Two'),(${id(22)},${rif},'Rif One')`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,revoked_at) VALUES
    (${id(30)},${atlas},${owner},'owner',NULL), (${id(31)},${atlas},${manager},'manager',NULL),
    (${id(32)},${atlas},${emptyManager},'manager',NULL), (${id(33)},${atlas},${multi},'manager',NULL),
    (${id(34)},${rif},${multi},'manager',NULL), (${id(35)},${rif},${rifOwner},'owner',NULL),
    (${id(36)},${atlas},${revoked},'manager',now())`;
  await admin`INSERT INTO app.site_assignments(id,organization_id,staff_membership_id,site_id) VALUES
    (${id(40)},${atlas},${id(31)},${id(20)}), (${id(41)},${atlas},${id(33)},${id(21)}),
    (${id(42)},${rif},${id(34)},${id(22)}), (${id(43)},${atlas},${id(36)},${id(20)})`;
  const beforeRows = await admin`SELECT jsonb_build_object(
    'organizations', (SELECT jsonb_agg(o ORDER BY id) FROM app.organizations o),
    'sites', (SELECT jsonb_agg(s ORDER BY id) FROM app.sites s),
    'memberships', (SELECT jsonb_agg(m ORDER BY id) FROM app.staff_memberships m),
    'assignments', (SELECT jsonb_agg(a ORDER BY id) FROM app.site_assignments a)) AS rows`;
  // Prove table REVOKE also clears historical column-level grants.
  await admin`GRANT SELECT (id) ON app.sites TO anon`;
  const [server] = await admin`SELECT current_setting('server_version_num')::int AS version`;
  if (server.version < 160000) throw new Error('Real creator regression requires PostgreSQL 16+');
  const securityMigration = readFileSync(
    new URL('20261001100914_database_security_foundation.sql', migrationDir),
    'utf8',
  );
  const [identity] = await migrationClient`SELECT current_user, session_user`;
  expect(identity).toEqual({ current_user: 'gymtrack_migrator', session_user: 'gymtrack_migrator' });
  // Give the disposable creator temporary ownership needed by the reviewed
  // SQL. Restore the original owner immediately after the unchanged migration.
  await admin`ALTER SCHEMA app OWNER TO gymtrack_migrator`;
  await admin`ALTER SCHEMA app_private OWNER TO gymtrack_migrator`;
  await admin.unsafe(`ALTER TABLE app.organizations OWNER TO gymtrack_migrator;
    ALTER TABLE app.sites OWNER TO gymtrack_migrator;
    ALTER TABLE app.staff_memberships OWNER TO gymtrack_migrator;
    ALTER TABLE app.site_assignments OWNER TO gymtrack_migrator;`);
  await migrationClient.unsafe(securityMigration);
  await admin.unsafe(`ALTER TABLE app.organizations OWNER TO postgres;
    ALTER TABLE app.sites OWNER TO postgres;
    ALTER TABLE app.staff_memberships OWNER TO postgres;
    ALTER TABLE app.site_assignments OWNER TO postgres;
    ALTER SCHEMA app OWNER TO postgres; ALTER SCHEMA app_private OWNER TO postgres;`);
  await admin`GRANT USAGE ON SCHEMA app, app_private TO gymtrack_migrator`;
  await admin`INSERT INTO supabase_migrations.schema_migrations VALUES ('20261001100914')`;
  const readCatalog = () => migrationClient.begin('read only', (tx) => inspectCatalog(tx, pg17CreatorFixture));
  // Clean pre-apply state (no Admin Lite objects) must be accepted before the
  // reconciliation migration runs; the same state must also reject admin drift.
  await verifySnapshot('before', await readCatalog(), pg17CreatorFixture);
  // Later reviewed migrations run after the security foundation so live history
  // stays a strict prefix of the registered order.
  for (const name of readdirSync(migrationDir)
    .filter((name) => name.endsWith('.sql') && name.slice(0, 14) > '20261001100914')
    .sort()) {
    await admin.unsafe(readFileSync(new URL(name, migrationDir), 'utf8'));
    await admin`INSERT INTO supabase_migrations.schema_migrations VALUES (${name.slice(0, 14)})`;
  }
  const verifyAppliedCatalog = async () =>
    verifySnapshot('after', await readCatalog(), pg17CreatorFixture);
  const appliedCatalog = await readCatalog();
  await verifySnapshot('after', appliedCatalog, pg17CreatorFixture);
  await admin`INSERT INTO private.platform_admins (auth_user_id, revoked_at)
    VALUES (${platformAdmin}, NULL), (${revokedPlatformAdmin}, now())`;
  await admin`GRANT authenticated TO gymtrack_runtime`;
  await expect(verifyAppliedCatalog()).rejects.toThrow();
  await admin`REVOKE authenticated FROM gymtrack_runtime`;
  await admin`GRANT gymtrack_runtime TO anon`;
  await expect(verifyAppliedCatalog()).rejects.toThrow();
  await admin`REVOKE gymtrack_runtime FROM anon`;
  await verifyAppliedCatalog();
  const afterRows = await admin`SELECT jsonb_build_object(
    'organizations', (SELECT jsonb_agg(o ORDER BY id) FROM app.organizations o),
    'sites', (SELECT jsonb_agg(s ORDER BY id) FROM app.sites s),
    'memberships', (SELECT jsonb_agg(m ORDER BY id) FROM app.staff_memberships m),
    'assignments', (SELECT jsonb_agg(a ORDER BY id) FROM app.site_assignments a)) AS rows`;
  // The reconciliation migration adds organizations.status and backfills
  // pre-existing rows to active; the GYM-81 expand migration adds the nullable
  // staff_memberships.custom_role_id column. Existing rows carry NULL there, and
  // every other row value must survive unchanged.
  const withoutAdditiveColumns = (rows: {
    organizations: Record<string, unknown>[];
    memberships: Record<string, unknown>[];
  }) => {
    const clone = JSON.parse(JSON.stringify(rows)) as {
      organizations: Record<string, unknown>[];
      memberships: Record<string, unknown>[];
    };
    for (const organization of clone.organizations) delete organization['status'];
    for (const membership of clone.memberships) delete membership['custom_role_id'];
    return clone;
  };
  expect(withoutAdditiveColumns(afterRows[0]?.rows)).toEqual(
    withoutAdditiveColumns(beforeRows[0]?.rows),
  );
  const statuses = await admin`SELECT status FROM app.organizations ORDER BY id`;
  expect(statuses.map((row) => row['status'])).toEqual(['active', 'active']);
  // Keep the credential mutation fixture outside the two-row migration
  // backfill baseline checked above and by the before/after preservation probe.
  await admin`INSERT INTO app.organizations (id,name,slug) VALUES
    (${mutationOrganization},'Credential mutation','credential-mutation-test')`;
  await admin`INSERT INTO app.staff_memberships
    (id,organization_id,auth_user_id,role,revoked_at)
    VALUES (${id(37)},${mutationOrganization},${mutationOwner},'owner',NULL)`;
  const [created] = await admin`INSERT INTO app.organizations (name, slug)
    VALUES ('Status default', 'status-default-test') RETURNING status`;
  expect(created?.['status']).toBe('provisioning');
  await admin`DELETE FROM app.organizations WHERE slug = 'status-default-test'`;
  const provisioningOrg = id(1210),
    suspendedOrg = id(1211);
  await admin`INSERT INTO app.organizations (id,name,slug,status) VALUES
    (${provisioningOrg},'Provisioning Gym','provisioning-context-test','provisioning'),
    (${suspendedOrg},'Suspended Gym','suspended-context-test','suspended')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES
    (${id(1220)},${provisioningOrg},'Provisioning Site'),
    (${id(1221)},${suspendedOrg},'Suspended Site')`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,revoked_at) VALUES
    (${id(1230)},${provisioningOrg},${provisioningOwner},'owner',NULL),
    (${id(1231)},${provisioningOrg},${provisioningManager},'manager',NULL),
    (${id(1232)},${suspendedOrg},${suspendedOwner},'owner',NULL),
    (${id(1233)},${suspendedOrg},${suspendedManager},'manager',NULL)`;
  await admin`INSERT INTO app.site_assignments(id,organization_id,staff_membership_id,site_id) VALUES
    (${id(1240)},${provisioningOrg},${id(1231)},${id(1220)}),
    (${id(1241)},${suspendedOrg},${id(1233)},${id(1221)})`;
  // Isolated provisioning only; no password on this disposable loopback cluster.
  await admin`ALTER ROLE gymtrack_runtime LOGIN`;
  const databaseUrl = `postgresql://gymtrack_runtime@127.0.0.1:55440/postgres?max=1`;
  database = new DatabaseService(
    new ConfigService({ DATABASE_URL: databaseUrl }),
  );
  me = new MeService(database, new PlatformAdminService());
  platformAdminGuard = new PlatformAdminGuard(
    database,
    new PlatformAdminService(),
  );
  adminProvisioning = new AdminProvisioningService(database, new AdminAuditService());
  adminLifecycle = new AdminLifecycleService(database, new AdminAuditService());
  ownerInvitations = new OwnerInvitationsService(database, new AdminAuditService());
  testAuthAccounts = new Map();
  const authAccount = {
    getCurrentAccount: async (_token: string, userId: string) => {
      const account = testAuthAccounts.get(userId);
      if (!account) throw new Error('Unexpected synthetic Auth lookup');
      return account;
    },
  } as unknown as CurrentAuthAccountService;
  ownerAcceptance = new OwnerInvitationAcceptanceService(database, authAccount, new AdminAuditService());
});

afterAll(async () => {
  if (database) await database.onModuleDestroy();
  if (migrationClient) await migrationClient.end();
  await admin.end();
});

it('uses the actual restricted login role and has effective RLS on every business table', async () => {
  const roles = await database.db.execute(
    sql`SELECT current_user, session_user`,
  );
  expect(roles[0]).toMatchObject({
    current_user: 'gymtrack_runtime',
    session_user: 'gymtrack_runtime',
  });
  expect(await database.checkReadiness()).toEqual({
    connection: 'available',
    runtimeRoleMatchesSessionUser: true,
    runtimeRoleIsExpected: true,
    runtimeRoleIsSuperuser: false,
    runtimeRoleBypassesRls: false,
    runtimeRoleOwnsBusinessTables: false,
    organizationsRlsActive: true,
    businessTablesRlsActive: true,
    credentialGateSchemaReady: true,
  });
});

it('keeps active and expired credential-gated identities outside every business table', async () => {
  const issuedAt = new Date();
  const expiredAt = new Date(issuedAt.getTime() - 60 * 60 * 1000);
  const expiredIssuedAt = new Date(expiredAt.getTime() - 72 * 60 * 60 * 1000);
  const businessTables = [
    'organizations', 'sites', 'site_assignments', 'staff_memberships', 'customers',
    'membership_plans', 'memberships', 'membership_periods', 'payments',
    'period_settlements', 'payment_reversals', 'staff_roles', 'staff_role_permissions',
  ];
  try {
    await admin`INSERT INTO private.credential_gates
      (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before)
      VALUES
        (${owner}, 1, 'change_required', ${atlas}, ${issuedAt}, ${new Date(issuedAt.getTime() + 72 * 60 * 60 * 1000)}, ${issuedAt}),
        (${provisioningOwner}, 1, 'change_required', ${atlas}, ${expiredIssuedAt}, ${expiredAt}, ${expiredIssuedAt})`;

    for (const identity of [owner, provisioningOwner]) {
      for (const table of businessTables) {
        const rows = await database.withIdentity(identity, (tx) =>
          tx.execute(sql`SELECT 1 FROM app.${sql.raw(table)} LIMIT 1`),
        );
        expect(rows).toHaveLength(0);
      }
    }

    await expect(database.withIdentityWrite(owner, (tx) => tx.execute(sql`
      UPDATE app.organizations SET name = 'must stay gated' WHERE id = ${atlas} RETURNING id
    `))).resolves.toHaveLength(0);
    const [unchanged] = await admin`SELECT name FROM app.organizations WHERE id = ${atlas}`;
    expect(unchanged?.name).toBe('Atlas');

    await expect(database.withIdentityWrite(owner, async (tx) => {
      await tx.execute(sql`UPDATE private.credential_gates
        SET state = 'completed', completed_at = now()
        WHERE auth_user_id = ${owner}`);
    })).rejects.toMatchObject({ cause: { code: '42501' } });
  } finally {
    // These fixture identities are used by later baseline tests; remove the
    // gates even when a table assertion fails so test order cannot hide bugs.
    await admin`DELETE FROM private.credential_gates
      WHERE auth_user_id IN (${owner}, ${provisioningOwner})`;
  }
});

it('keeps a pending or unknown provider mutation owned and unreissuable', async () => {
  const issuedAt = new Date();
  await admin`INSERT INTO private.credential_gates
    (auth_user_id,generation,state,organization_id,issued_at,expires_at,invalid_before)
    VALUES (${mutationOwner},1,'change_required',${mutationOrganization},${issuedAt},
      ${new Date(issuedAt.getTime() + 72 * 60 * 60 * 1000)},${issuedAt})`;

  // A self-scoped completion cannot pass from a fresh, unowned gate: NULL
  // mutation fields must not turn the trigger's denial predicate into UNKNOWN.
  await expect(database.withIdentityWrite(mutationOwner, async (tx) => {
    await tx.execute(sql`SELECT set_config('gymtrack.credential_change_self', ${mutationOwner}, true)`);
    await tx.execute(sql`UPDATE private.credential_gates SET state = 'completed',
      completed_at = now(), invalid_before = now() WHERE auth_user_id = ${mutationOwner}`);
  })).rejects.toMatchObject({ cause: { code: '42501' } });

  // A self identity without the explicit change scope is not an Admin issue
  // path, even though the nullable scope setting would otherwise be UNKNOWN.
  await expect(database.withIdentityWrite(mutationOwner, async (tx) => {
    await tx.execute(sql`UPDATE private.credential_gates SET
      mutation_id = ${id(1300)}, mutation_kind = 'credential_issue',
      mutation_status = 'pending', mutation_generation = 1
      WHERE auth_user_id = ${mutationOwner}`);
  })).rejects.toMatchObject({ cause: { code: '42501' } });

  // An Admin rotation from an unowned gate must supply a complete mutation
  // claim; omitted nullable mutation fields are an explicit denial.
  await expect(database.withIdentityWrite(platformAdmin, async (tx) => {
    await tx.execute(sql`UPDATE private.credential_gates SET
      generation = 2, issued_at = now(), expires_at = now() + interval '72 hours',
      invalid_before = now() WHERE auth_user_id = ${mutationOwner}`);
  })).rejects.toMatchObject({ cause: { code: '42501' } });
  const [freshGate] = await admin`SELECT generation,state,completed_at,mutation_id,
    mutation_kind,mutation_status,mutation_generation FROM private.credential_gates
    WHERE auth_user_id = ${mutationOwner}`;
  expect(freshGate).toMatchObject({
    generation: 1, state: 'change_required', completed_at: null, mutation_id: null,
    mutation_kind: null, mutation_status: null, mutation_generation: null,
  });

  const mutationId = id(1301);
  await database.withIdentityWrite(mutationOwner, async (tx) => {
    await tx.execute(sql`SELECT set_config('gymtrack.credential_change_self', ${mutationOwner}, true)`);
    await tx.execute(sql`UPDATE private.credential_gates SET
      mutation_id = ${mutationId}, mutation_kind = 'password_change',
      mutation_status = 'pending', mutation_generation = 1
      WHERE auth_user_id = ${mutationOwner}`);
  });

  await expect(database.withIdentityWrite(platformAdmin, async (tx) => {
    await tx.execute(sql`UPDATE private.credential_gates SET
      generation = 2, issued_at = now(), expires_at = now() + interval '72 hours',
      invalid_before = now(), mutation_id = ${id(1302)}, mutation_kind = 'credential_issue',
      mutation_status = 'pending', mutation_generation = 2
      WHERE auth_user_id = ${mutationOwner}`);
  })).rejects.toMatchObject({ cause: { code: '42501' } });

  // Exercise missing-scope completion on a separate gate so the original
  // pending row can independently cover the allowed pending -> unknown path.
  const scopeIssuedAt = new Date();
  await admin`INSERT INTO private.credential_gates
    (auth_user_id,generation,state,organization_id,issued_at,expires_at,invalid_before)
    VALUES (${mutationScopeOwner},1,'change_required',${atlas},${scopeIssuedAt},
      ${new Date(scopeIssuedAt.getTime() + 72 * 60 * 60 * 1000)},${scopeIssuedAt})`;
  const scopeMutationId = id(1303);
  await database.withIdentityWrite(mutationScopeOwner, async (tx) => {
    await tx.execute(sql`SELECT set_config('gymtrack.credential_change_self', ${mutationScopeOwner}, true)`);
    await tx.execute(sql`UPDATE private.credential_gates SET
      mutation_id = ${scopeMutationId}, mutation_kind = 'password_change',
      mutation_status = 'pending', mutation_generation = 1
      WHERE auth_user_id = ${mutationScopeOwner}`);
  });
  await database.withIdentityWrite(platformAdmin, async (tx) => {
    await tx.execute(sql`UPDATE private.credential_gates SET mutation_status = 'auth_updated'
      WHERE auth_user_id = ${mutationScopeOwner} AND mutation_id = ${scopeMutationId}`);
  });
  // Clear mutation fields as a real completion would: this isolates the
  // missing transaction-local scope check from the separate field-clear rule.
  await expect(database.withIdentityWrite(mutationScopeOwner, async (tx) => {
    await tx.execute(sql`SELECT set_config('gymtrack.credential_change_self', ${mutationScopeOwner}, true)`);
    await tx.execute(sql`UPDATE private.credential_gates SET state = 'completed',
      completed_at = now(), invalid_before = now(), mutation_id = NULL,
      mutation_kind = NULL, mutation_status = NULL, mutation_generation = NULL
      WHERE auth_user_id = ${mutationScopeOwner}`);
  })).rejects.toMatchObject({ cause: { code: '42501' } });
  const [authUpdatedGate] = await admin`SELECT state,mutation_id,mutation_kind,
    mutation_status,mutation_generation FROM private.credential_gates
    WHERE auth_user_id = ${mutationScopeOwner}`;
  expect(authUpdatedGate).toMatchObject({
    state: 'change_required', mutation_id: scopeMutationId,
    mutation_kind: 'password_change', mutation_status: 'auth_updated', mutation_generation: 1,
  });

  await database.withIdentityWrite(mutationOwner, async (tx) => {
    await tx.execute(sql`SELECT set_config('gymtrack.credential_change_self', ${mutationOwner}, true)`);
    await tx.execute(sql`UPDATE private.credential_gates SET mutation_status = 'unknown'
      WHERE auth_user_id = ${mutationOwner} AND mutation_id = ${mutationId}`);
  });
  await expect(database.withIdentityWrite(mutationOwner, async (tx) => {
    await tx.execute(sql`SELECT set_config('gymtrack.credential_change_self', ${mutationOwner}, true)`);
    await tx.execute(sql`UPDATE private.credential_gates SET state = 'completed', completed_at = now(),
      invalid_before = now(), mutation_id = NULL, mutation_kind = NULL,
      mutation_status = NULL, mutation_generation = NULL WHERE auth_user_id = ${mutationOwner}`);
  })).rejects.toMatchObject({ cause: { code: '42501' } });
  const [gate] = await admin`SELECT generation,state,mutation_id,mutation_status
    FROM private.credential_gates WHERE auth_user_id = ${mutationOwner}`;
  expect(gate).toMatchObject({ generation: 1, state: 'change_required', mutation_id: mut…6703 tokens truncated…}
    let pgFailure = insertFailure as { cause?: unknown; code?: string; message?: string } | undefined;
    while (pgFailure?.cause && typeof pgFailure.cause === 'object') {
      pgFailure = pgFailure.cause as typeof pgFailure;
    }
    expect({ code: pgFailure?.code, message: pgFailure?.message }).toMatchObject({
      code: '42501',
      message: 'Owner membership requires a provisioning organization',
    });
  }
  const lifecycleGuardRows = await admin`SELECT count(*)::int AS count FROM app.staff_memberships
    WHERE organization_id IN (${activeOrg.id}, ${suspendedOrg.id}) AND auth_user_id = ${invitee}`;
  expect(lifecycleGuardRows[0]?.count).toBe(0);

  const rollbackOrg = await adminProvisioning.createOrganization(platformAdmin, {
    name: 'Audit rollback invite', slug: 'audit-rollback-invite-acceptance',
  });
  const rollbackInvite = await ownerInvitations.issueOrReplace(platformAdmin, rollbackOrg.id, {
    email: 'new.owner@example.test',
  });
  await admin.unsafe(`CREATE FUNCTION private.reject_invitation_accept_membership() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic membership failure'; END $$;
    CREATE TRIGGER reject_invitation_accept_membership BEFORE INSERT ON app.staff_memberships
    FOR EACH ROW WHEN (NEW.organization_id = '${rollbackOrg.id}'::uuid)
    EXECUTE FUNCTION private.reject_invitation_accept_membership()`);
  try {
    await expect(ownerAcceptance.accept('synthetic-bearer', invitee, rollbackInvite.token)).rejects.toThrow();
    const [membershipFailure] = await admin`SELECT
      (SELECT count(*)::int FROM app.staff_memberships WHERE organization_id = ${rollbackOrg.id}) AS memberships,
      (SELECT consumed_at IS NULL FROM private.staff_invitations WHERE id = ${rollbackInvite.id}) AS unconsumed,
      (SELECT count(*)::int FROM private.audit_events WHERE organization_id = ${rollbackOrg.id}
        AND event_type = 'owner_invitation.accepted') AS audit_count`;
    expect(membershipFailure).toMatchObject({ memberships: 0, unconsumed: true, audit_count: 0 });
  } finally {
    await admin.unsafe(`DROP TRIGGER reject_invitation_accept_membership ON app.staff_memberships;
      DROP FUNCTION private.reject_invitation_accept_membership()`);
  }

  await admin.unsafe(`CREATE FUNCTION private.reject_invitation_consume() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.consumed_at IS NOT NULL THEN RAISE EXCEPTION 'synthetic consume failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_invitation_consume BEFORE UPDATE ON private.staff_invitations
    FOR EACH ROW WHEN (NEW.id = '${rollbackInvite.id}'::uuid)
    EXECUTE FUNCTION private.reject_invitation_consume()`);
  try {
    await expect(ownerAcceptance.accept('synthetic-bearer', invitee, rollbackInvite.token)).rejects.toThrow();
    const [consumeFailure] = await admin`SELECT
      (SELECT count(*)::int FROM app.staff_memberships WHERE organization_id = ${rollbackOrg.id}) AS memberships,
      (SELECT consumed_at IS NULL FROM private.staff_invitations WHERE id = ${rollbackInvite.id}) AS unconsumed,
      (SELECT count(*)::int FROM private.audit_events WHERE organization_id = ${rollbackOrg.id}
        AND event_type = 'owner_invitation.accepted') AS audit_count`;
    expect(consumeFailure).toMatchObject({ memberships: 0, unconsumed: true, audit_count: 0 });
  } finally {
    await admin.unsafe(`DROP TRIGGER reject_invitation_consume ON private.staff_invitations;
      DROP FUNCTION private.reject_invitation_consume()`);
  }

  await admin.unsafe(`CREATE FUNCTION private.reject_invitation_accept_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.event_type = 'owner_invitation.accepted' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_invitation_accept_audit BEFORE INSERT ON private.audit_events
    FOR EACH ROW EXECUTE FUNCTION private.reject_invitation_accept_audit()`);
  try {
    await expect(ownerAcceptance.accept('synthetic-bearer', invitee, rollbackInvite.token)).rejects.toThrow();
    const [rolledBack] = await admin`SELECT
      (SELECT count(*)::int FROM app.staff_memberships WHERE organization_id = ${rollbackOrg.id}
        AND auth_user_id = ${invitee} AND role = 'owner' AND revoked_at IS NULL) AS owners,
      (SELECT consumed_at IS NULL FROM private.staff_invitations WHERE id = ${rollbackInvite.id}) AS unconsumed`;
    expect(rolledBack).toMatchObject({ owners: 0, unconsumed: true });
  } finally {
    await admin.unsafe(`DROP TRIGGER reject_invitation_accept_audit ON private.audit_events;
      DROP FUNCTION private.reject_invitation_accept_audit()`);
  }

  const cleanupOrganizations = [
    organization.id, revokedOrg.id, expiredOrg.id, activeOrg.id, suspendedOrg.id, rollbackOrg.id,
    existingOwnerOrg.id, unrelatedOrg.id,
  ];
  await admin`DELETE FROM private.audit_events WHERE organization_id = ANY(${cleanupOrganizations})`;
  await admin`DELETE FROM private.staff_invitations WHERE organization_id = ANY(${cleanupOrganizations})`;
  await admin`DELETE FROM app.staff_memberships WHERE organization_id = ANY(${cleanupOrganizations})`;
  await admin`DELETE FROM app.organizations WHERE id = ANY(${cleanupOrganizations})`;
});

it('owner reads all own sites and cannot read Rif through a direct query', async () => {
  const context = await me.getContext({ id: owner });
  expect(context.organizations.map((org) => org.name)).toEqual(['Atlas']);
  expect(context.organizations[0]?.sites.map((site) => site.name)).toEqual([
    'Atlas One',
    'Atlas Two',
  ]);
  await database.withIdentity(owner, async (tx) => {
    for (const table of [
      'organizations',
      'sites',
      'staff_memberships',
      'site_assignments',
    ]) {
      const column = table === 'organizations' ? 'id' : 'organization_id';
      expect(
        await tx.execute(
          sql`SELECT * FROM ${sql`app.${sql.identifier(table)}`} WHERE ${sql.identifier(column)} = ${rif}`,
        ),
      ).toHaveLength(0);
    }
  });
});

it('manager sees only assigned sites, and an unassigned manager retains organization context', async () => {
  expect(
    (await me.getContext({ id: manager })).organizations[0]?.sites.map(
      (site) => site.name,
    ),
  ).toEqual(['Atlas One']);
  expect((await me.getContext({ id: emptyManager })).organizations).toEqual([
    { id: atlas, name: 'Atlas', role: 'manager', status: 'active', sites: [] },
  ]);
});

it('enforces provisioning and suspended organization context for owners and managers', async () => {
  await expect(me.getContext({ id: provisioningOwner })).resolves.toMatchObject({
    organizations: [{
      id: id(1210), name: 'Provisioning Gym', role: 'owner',
      status: 'provisioning', sites: [],
    }],
  });
  await expect(me.getContext({ id: suspendedOwner })).resolves.toMatchObject({
    organizations: [{
      id: id(1211), name: 'Suspended Gym', role: 'owner',
      status: 'suspended',
      sites: [{ id: id(1221), name: 'Suspended Site', timezone: 'Africa/Casablanca' }],
    }],
  });
  for (const userId of [provisioningManager, suspendedManager]) {
    const context = await me.getContext({ id: userId });
    expect(context.organizations).toHaveLength(1);
    expect(context.organizations[0]).toMatchObject({ role: 'manager', sites: [] });
    expect(['provisioning', 'suspended']).toContain(context.organizations[0]?.status);
  }
});

it('direct manager queries cannot enumerate unassigned sites or other users memberships', async () => {
  await database.withIdentity(manager, async (tx) => {
    expect(
      (await tx.execute(sql`SELECT id FROM app.sites`)).map((row) => row['id']),
    ).toEqual([id(20)]);
    expect(
      (await tx.execute(sql`SELECT id FROM app.staff_memberships`)).map(
        (row) => row['id'],
      ),
    ).toEqual([id(31)]);
    expect(
      (await tx.execute(sql`SELECT id FROM app.site_assignments`)).map(
        (row) => row['id'],
      ),
    ).toEqual([id(40)]);
  });
});

it('enumerates multiple organizations and returns no access for absent/revoked membership', async () => {
  expect(
    (await me.getContext({ id: multi })).organizations.map((org) => [
      org.name,
      org.sites.length,
    ]),
  ).toEqual([
    ['Atlas', 1],
    ['Rif', 1],
  ]);
  expect((await me.getContext({ id: revoked })).organizations).toEqual([]);
  expect((await me.getContext({ id: id(999) })).organizations).toEqual([]);
});

const adminContextFor = (userId: string) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ user: { id: userId } }) }),
    }) as import('@nestjs/common').ExecutionContext;

it('allows an active Platform Admin based on current database eligibility', async () => {
  await expect(
    me.getContext({ id: platformAdmin }),
  ).resolves.toMatchObject({ organizations: [], platformAdmin: true });
  await expect(
    platformAdminGuard.canActivate(adminContextFor(platformAdmin)),
  ).resolves.toBe(true);
});

it('denies Owner-only access to Platform Admin operations', async () => {
  await expect(me.getContext({ id: owner })).resolves.toMatchObject({
    platformAdmin: false,
  });
  await expect(
    platformAdminGuard.canActivate(adminContextFor(owner)),
  ).rejects.toThrow('Platform Admin access required');
});

it('denies Manager-only access to Platform Admin operations', async () => {
  await expect(me.getContext({ id: manager })).resolves.toMatchObject({
    platformAdmin: false,
  });
  await expect(
    platformAdminGuard.canActivate(adminContextFor(manager)),
  ).rejects.toThrow('Platform Admin access required');
});

it('denies a revoked Platform Admin with a still-valid authenticated identity', async () => {
  await expect(
    me.getContext({ id: revokedPlatformAdmin }),
  ).resolves.toMatchObject({ platformAdmin: false });
  await expect(
    platformAdminGuard.canActivate(adminContextFor(revokedPlatformAdmin)),
  ).rejects.toThrow('Platform Admin access required');
});

it('missing identity denies all four tables, including after sequential requests on the same connection', async () => {
  const pids: unknown[] = [];
  for (const user of [owner, rifOwner]) {
    await database.withIdentity(user, async (tx) => {
      pids.push(
        (await tx.execute(sql`SELECT pg_backend_pid() AS pid`))[0]?.['pid'],
      );
      expect(
        (await tx.execute(sql`SELECT name FROM app.organizations`))[0]?.[
          'name'
        ],
      ).toBe(user === owner ? 'Atlas' : 'Rif');
    });
    for (const table of [
      'organizations',
      'sites',
      'staff_memberships',
      'site_assignments',
    ]) {
      expect(
        await database.db.execute(
          sql`SELECT * FROM ${sql`app.${sql.identifier(table)}`}`,
        ),
      ).toHaveLength(0);
    }
  }
  expect(pids[0]).toBe(pids[1]);
  await expect(
    database.withIdentity(owner, async () => {
      throw new Error('rollback');
    }),
  ).rejects.toThrow('rollback');
  expect(
    await database.db.execute(sql`SELECT * FROM app.organizations`),
  ).toHaveLength(0);
});

it('runtime cannot insert, update, delete or truncate business tables or create objects', async () => {
  for (const table of [
    'organizations',
    'sites',
    'staff_memberships',
    'site_assignments',
  ]) {
    const relation = sql`app.${sql.identifier(table)}`;
    for (const query of [
      sql`INSERT INTO ${relation} DEFAULT VALUES`,
      sql`UPDATE ${relation} SET id = id`,
      sql`DELETE FROM ${relation}`,
      sql`TRUNCATE ${relation}`,
    ]) {
      await expect(database.db.execute(query)).rejects.toMatchObject({
        cause: { code: '42501' },
      });
    }
  }
  await expect(
    database.db.execute(sql`CREATE TABLE app.forbidden(id int)`),
  ).rejects.toMatchObject({ cause: { code: '42501' } });
});

it('composite foreign keys still reject both types of cross-organization link', async () => {
  // The provisioning identity can write; runtime is denied even valid writes.
  for (const [membership, site] of [
    [id(31), id(22)],
    [id(35), id(20)],
  ]) {
    await expect(admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
      VALUES (${atlas},${membership},${site})`).rejects.toMatchObject({
      code: '23503',
    });
  }
});

it('revoking an assignment or membership removes access on the next context read', async () => {
  await admin`UPDATE app.site_assignments SET revoked_at=now() WHERE id=${id(40)}`;
  expect(
    (await me.getContext({ id: manager })).organizations[0]?.sites,
  ).toEqual([]);
  await admin`UPDATE app.staff_memberships SET revoked_at=now() WHERE id=${id(31)}`;
  expect((await me.getContext({ id: manager })).organizations).toEqual([]);
  await database.withIdentity(manager, async (tx) => {
    expect(
      await tx.execute(sql`SELECT * FROM app.site_assignments`),
    ).toHaveLength(0);
  });
});

it('readiness fails closed when any table loses FORCE RLS', async () => {
  await admin`ALTER TABLE app.site_assignments NO FORCE ROW LEVEL SECURITY`;
  try {
    expect((await database.checkReadiness()).businessTablesRlsActive).toBe(
      false,
    );
  } finally {
    await admin`ALTER TABLE app.site_assignments FORCE ROW LEVEL SECURITY`;
  }
});

describe('Admin Lite reconciliation paths', () => {
  const transitionalDatabase = 'recon_transitional';
  const platformAdmin = '00000000-0000-4000-8000-0000000000a1';
  const activeOrg = '00000000-0000-4000-8000-0000000000b1';
  const provisioningOrg = '00000000-0000-4000-8000-0000000000b2';
  const readMigration = (prefix: string) => {
    const name = readdirSync(migrationDir).find((entry) =>
      entry.startsWith(prefix),
    );
    if (!name) throw new Error(`Missing migration ${prefix}`);
    return readFileSync(new URL(name, migrationDir), 'utf8');
  };
  // The role is created once per cluster by the top-level suite; reuse it when
  // building additional databases in the same cluster.
  const guardRuntimeRole = (sqlText: string) =>
    sqlText.replace(
      /CREATE ROLE gymtrack_runtime[\s\S]*?NOINHERIT;/,
      () => `DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gymtrack_runtime') THEN
          CREATE ROLE gymtrack_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB
            NOCREATEROLE NOREPLICATION NOINHERIT;
        END IF;
      END $$;`,
    );
  let transitional: ReturnType<typeof postgres>;
  let transitionalClient: ReturnType<typeof postgres>;
  const readTransitional = () =>
    transitionalClient.begin('read only', (tx) =>
      inspectCatalog(tx, pg17CreatorFixture),
    );
  const verifyBefore = async () =>
    verifySnapshot('before', await readTransitional(), pg17CreatorFixture);
  const verifyAfter = async () =>
    verifySnapshot('after', await readTransitional(), pg17CreatorFixture);

  beforeAll(async () => {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${transitionalDatabase}`);
    await admin.unsafe(`CREATE DATABASE ${transitionalDatabase}`);
    transitional = postgres({
      host: socket,
      port: 55440,
      user: 'postgres',
      database: transitionalDatabase,
      max: 1,
      onnotice: () => {},
    });
    await transitional.unsafe(`CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE SCHEMA supabase_migrations;
      CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);`);
    for (const prefix of ['20260928225500', '20260929120000', '20260930120000']) {
      await transitional.unsafe(readMigration(prefix));
      if (prefix === '20260928225500')
        await transitional`ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY`;
      await transitional`INSERT INTO supabase_migrations.schema_migrations VALUES (${prefix})`;
    }
    // Migration 4 with a guarded role creation, then the documented partial
    // Admin Lite footprint without a history entry and without the six policies.
    await transitional.unsafe(guardRuntimeRole(readMigration('20261001100914')));
    await transitional`INSERT INTO supabase_migrations.schema_migrations VALUES ('20261001100914')`;
    await transitional.unsafe(
      readFileSync(
        new URL('./fixtures/dev-admin-transitional.sql', import.meta.url),
        'utf8',
      ),
    );
    await transitional`GRANT USAGE ON SCHEMA app, app_private, private TO gymtrack_migrator`;
    await transitional`GRANT USAGE ON SCHEMA supabase_migrations TO gymtrack_migrator`;
    await transitional`GRANT SELECT ON supabase_migrations.schema_migrations TO gymtrack_migrator`;
    await transitional`INSERT INTO auth.users VALUES (${platformAdmin}),
      ('00000000-0000-4000-8000-0000000000c1'), ('00000000-0000-4000-8000-0000000000c2')`;
    await transitional`INSERT INTO app.organizations (id, name, slug, status)
      VALUES (${activeOrg}, 'Atlas', 'atlas-transitional', 'active'),
             (${provisioningOrg}, 'Rif', 'rif-transitional', 'provisioning')`;
    await transitional`INSERT INTO private.platform_admins (auth_user_id) VALUES (${platformAdmin})`;
    transitionalClient = postgres({
      host: socket,
      port: 55440,
      user: 'gymtrack_migrator',
      database: transitionalDatabase,
      max: 1,
      onnotice: () => {},
    });
  });

  afterAll(async () => {
    if (transitionalClient) await transitionalClient.end();
    if (transitional) await transitional.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS ${transitionalDatabase}`);
  });

  it('TEST B: accepts only the exact transitional footprint before reconciliation', async () => {
    await expect(verifyBefore()).resolves.toMatchObject({
      runtimeApplied: true,
      transitional: true,
    });
  });

  it('TEST C: rejects arbitrary drift in the transitional footprint', async () => {
    const cases: [string, string][] = [
      [
        `CREATE POLICY unexpected_policy ON app.organizations
          FOR SELECT TO gymtrack_runtime USING (true)`,
        `DROP POLICY unexpected_policy ON app.organizations`,
      ],
      [
        `CREATE TABLE private.unexpected_table (id int)`,
        `DROP TABLE private.unexpected_table`,
      ],
      [
        `GRANT DELETE ON app.organizations TO gymtrack_runtime`,
        `REVOKE DELETE ON app.organizations FROM gymtrack_runtime`,
      ],
      [
        `ALTER TABLE private.audit_events NO FORCE ROW LEVEL SECURITY`,
        `ALTER TABLE private.audit_events FORCE ROW LEVEL SECURITY`,
      ],
      [
        `GRANT authenticated TO gymtrack_runtime`,
        `REVOKE authenticated FROM gymtrack_runtime`,
      ],
      [
        `GRANT USAGE ON SCHEMA private TO authenticated`,
        `REVOKE USAGE ON SCHEMA private FROM authenticated`,
      ],
      [
        `GRANT SELECT ON private.staff_invitations TO anon`,
        `REVOKE SELECT ON private.staff_invitations FROM anon`,
      ],
      [
        `CREATE FUNCTION private.unexpected_private_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'`,
        `DROP FUNCTION private.unexpected_private_fn()`,
      ],
      [
        `CREATE SEQUENCE private.unexpected_private_seq`,
        `DROP SEQUENCE private.unexpected_private_seq`,
      ],
      [
        `ALTER TABLE app.organizations
          ADD CONSTRAINT unexpected_status_check CHECK (status <> 'suspended')`,
        `ALTER TABLE app.organizations DROP CONSTRAINT unexpected_status_check`,
      ],
      [
        `ALTER TABLE app.organizations
          ALTER COLUMN status SET DEFAULT 'active'`,
        `ALTER TABLE app.organizations
          ALTER COLUMN status SET DEFAULT 'provisioning'`,
      ],
      [
        `ALTER TABLE app.organizations ALTER COLUMN status DROP NOT NULL`,
        `ALTER TABLE app.organizations ALTER COLUMN status SET NOT NULL`,
      ],
      [
        // The transitional footprint has no admin_organizations_insert policy,
        // so the column type can be changed; the revert must rebuild the
        // canonical constraint definition exactly.
        `ALTER TABLE app.organizations ALTER COLUMN status TYPE text`,
        `ALTER TABLE app.organizations ALTER COLUMN status TYPE varchar(20)
          USING status::varchar(20);
         ALTER TABLE app.organizations DROP CONSTRAINT organizations_status_check;
         ALTER TABLE app.organizations ADD CONSTRAINT organizations_status_check
           CHECK (status IN ('provisioning', 'active', 'suspended'))`,
      ],
    ];
    for (const [mutation, revert] of cases) {
      await transitional.unsafe(mutation);
      try {
        await expect(verifyBefore()).rejects.toThrow();
      } finally {
        await transitional.unsafe(revert);
      }
    }
    await expect(verifyBefore()).resolves.toMatchObject({ transitional: true });
  });

  it('TEST B/D: reconciles the transitional state, preserves data, and is idempotent', async () => {
    const reconciliation = readMigration('20261002114404');
    await transitional.unsafe(reconciliation);
    await transitional`INSERT INTO supabase_migrations.schema_migrations VALUES ('20261002114404')`;
    await expect(verifyBefore()).resolves.toMatchObject({ runtimeApplied: true });

    const admins = await transitional`SELECT auth_user_id FROM private.platform_admins`;
    expect(admins.map((row) => row['auth_user_id'])).toEqual([platformAdmin]);
    const organizations = await transitional`SELECT id, status FROM app.organizations ORDER BY id`;
    expect(organizations).toEqual([
      { id: activeOrg, status: 'active' },
      { id: provisioningOrg, status: 'provisioning' },
    ]);
    const adminPolicies = await transitional`SELECT policyname FROM pg_policies
      WHERE schemaname = 'app' AND policyname LIKE 'admin_%' ORDER BY policyname`;
    expect(adminPolicies.map((row) => row['policyname'])).toEqual([
      'admin_organizations_insert',
      'admin_organizations_select',
      'admin_organizations_update',
      'admin_sites_insert',
      'admin_sites_select',
      'admin_sites_update',
    ]);

    await transitional.unsafe(reconciliation);
    await expect(verifyBefore()).resolves.toMatchObject({ runtimeApplied: true });

    const lifecycle = readMigration('20261002180000');
    await transitional.unsafe(lifecycle);
    await transitional`INSERT INTO supabase_migrations.schema_migrations VALUES ('20261002180000')`;
    await expect(verifyBefore()).resolves.toMatchObject({ runtimeApplied: true });
    const lifecyclePolicies = await transitional`SELECT policyname FROM pg_policies
      WHERE schemaname = 'app' AND policyname = 'admin_active_owner_readiness_select'`;
    expect(lifecyclePolicies).toHaveLength(1);

    await transitional.unsafe(readMigration('20261002181000'));
    await transitional`INSERT INTO supabase_migrations.schema_migrations VALUES ('20261002181000')`;
    await transitional.unsafe(readMigration('20261002182000'));
    await transitional`INSERT INTO supabase_migrations.schema_migrations VALUES ('20261002182000')`;
    await expect(verifyBefore()).resolves.toMatchObject({ runtimeApplied: true });
    // A valid historical prefix is not a complete post-migration state.
    await expect(verifyAfter()).rejects.toThrow();
    for (const name of readdirSync(migrationDir)
      .filter((entry) => entry.endsWith('.sql') && entry.slice(0, 14) > '20261002182000')
      .sort()) {
      await transitional.unsafe(readFileSync(new URL(name, migrationDir), 'utf8'));
      await transitional`INSERT INTO supabase_migrations.schema_migrations VALUES (${name.slice(0, 14)})`;
      await expect(verifyBefore()).resolves.toMatchObject({ runtimeApplied: true });
    }
    await expect(verifyAfter()).resolves.toMatchObject({ runtimeApplied: true });

    await expect(verifyAfter()).resolves.toMatchObject({ runtimeApplied: true });
    const adminsAfter = await transitional`SELECT auth_user_id FROM private.platform_admins`;
    expect(adminsAfter.map((row) => row['auth_user_id'])).toEqual([platformAdmin]);
    const organizationsAfter = await transitional`SELECT id, status FROM app.organizations ORDER BY id`;
    expect(organizationsAfter).toEqual(organizations);
  });
});
