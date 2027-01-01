import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import {
  DatabaseService,
  RUNTIME_DATABASE_CLIENT_OPTIONS,
  type DatabaseTransaction,
} from '../src/database/database.service.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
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
import { holdPoolSlots } from './support/customer-postgres-harness.js';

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
const { sessionPlatformFixture } = await import(
  new URL('../../../scripts/db/session-platform-fixture.ts', import.meta.url).href
) as { sessionPlatformFixture: string };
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
    CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY); ${sessionPlatformFixture}
    CREATE SCHEMA storage;
    CREATE TABLE storage.objects (id uuid PRIMARY KEY, bucket_id text NOT NULL);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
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
  // staff_memberships.custom_role_id column, and GYM-83 adds the nullable
  // display_name/contact_email profile snapshot, and GYM-89 adds the
  // assignment_revision counter. Existing rows carry NULL (or the default 1)
  // there, and every other row value must survive unchanged.
  const withoutAdditiveColumns = (rows: {
    organizations: Record<string, unknown>[];
    sites: Record<string, unknown>[];
    memberships: Record<string, unknown>[];
  }) => {
    const clone = JSON.parse(JSON.stringify(rows)) as {
      organizations: Record<string, unknown>[];
      sites: Record<string, unknown>[];
      memberships: Record<string, unknown>[];
    };
    for (const site of clone.sites) delete site['cash_closing_time'];
    for (const organization of clone.organizations) {
      delete organization['status'];
      delete organization['address'];
      delete organization['logo_version'];
    }
    for (const membership of clone.memberships) {
      delete membership['custom_role_id'];
      delete membership['display_name'];
      delete membership['contact_email'];
      delete membership['assignment_revision'];
    }
    return clone;
  };
  expect(withoutAdditiveColumns(afterRows[0]?.rows)).toEqual(
    withoutAdditiveColumns(beforeRows[0]?.rows),
  );
  const closingTimes = await admin`SELECT DISTINCT cash_closing_time::text AS value FROM app.sites`;
  expect(closingTimes.map((row) => row['value'])).toEqual(['06:00:00']);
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
  me = new MeService(new CredentialGateService(database));
  platformAdminGuard = new PlatformAdminGuard(
    database,
    new PlatformAdminService(),
  );
  adminProvisioning = new AdminProvisioningService(
    database,
    new AdminAuditService(),
    new PlatformAdminService(),
  );
  adminLifecycle = new AdminLifecycleService(database, new AdminAuditService(), new PlatformAdminService());
  ownerInvitations = new OwnerInvitationsService(database, new AdminAuditService(), new PlatformAdminService());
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

it('keeps identity, isolation and read-only mode through nested savepoints', async () => {
  for (const isolation of [undefined, 'repeatable read'] as const) {
    await database.withIdentity(owner, async (tx) => {
      await tx.transaction(async (nested) => {
        const [settings] = await nested.execute(sql`
          SELECT current_setting('transaction_read_only') AS mode, current_setting('jit') AS jit,
            current_setting('transaction_isolation') AS isolation,
            current_setting('gymtrack.auth_user_id') AS identity
        `);
        expect(settings).toMatchObject({ mode: 'on', jit: 'off', isolation: isolation ?? 'read committed', identity: owner });
      });
    }, isolation);
  }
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
    roleEditSchemaReady: true,
    staffCreationSchemaReady: true,
    assignmentEditSchemaReady: true,
    sessionExpirySchemaReady: true,
  });
});

it('keeps active and expired credential-gated identities outside every business table', async () => {
  const issuedAt = new Date();
  const expiredAt = new Date(issuedAt.getTime() - 60 * 60 * 1000);
  const expiredIssuedAt = new Date(expiredAt.getTime() - 72 * 60 * 60 * 1000);
  const businessTables = [
    'organizations', 'sites', 'site_assignments', 'staff_memberships', 'customers',
    'announcement_people', 'announcement_reads', 'announcement_roles', 'announcement_sites', 'announcements', 'membership_plans', 'memberships', 'membership_periods', 'payments',
    'period_settlements', 'payment_lines', 'payment_replacements', 'payment_reversals', 'cash_movements', 'staff_roles', 'staff_role_permissions', 'member_site_moves', 'member_archive_events', 'member_reminders', 'staff_notifications',
    'organization_message_texts', 'offers', 'offer_plans',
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

it('evaluates the live credential gate and provisioning business access in one real transaction', async () => {
  const completedUser = id(1301);
  const revokedUser = id(1302);
  const issuedAt = new Date(Date.now() - 60_000);
  const expiresAt = new Date(issuedAt.getTime() + 72 * 60 * 60 * 1000);
  try {
    await admin`INSERT INTO auth.users VALUES (${completedUser}), (${revokedUser})`;
    await admin`INSERT INTO private.credential_gates
      (auth_user_id,generation,state,organization_id,issued_at,expires_at,invalid_before,completed_at,revoked_at)
      VALUES
        (${completedUser},1,'completed',${atlas},${issuedAt},${expiresAt},${issuedAt},${issuedAt},NULL),
        (${revokedUser},1,'revoked',${atlas},${issuedAt},${expiresAt},${issuedAt},NULL,${issuedAt})`;
    const gates = new CredentialGateService(database);
    const freshIssuedAt = Math.floor(Date.now() / 1000) + 5;
    await expect(
      gates.evaluate({
        id: completedUser,
        credentialGeneration: 1,
        issuedAt: freshIssuedAt,
      }),
    ).resolves.toEqual({ kind: 'allow' });
    await expect(
      gates.evaluate({
        id: completedUser,
        credentialGeneration: 2,
        issuedAt: freshIssuedAt,
      }),
    ).resolves.toEqual({
      kind: 'deny',
      status: 401,
      code: 'SESSION_INVALIDATED',
    });
    await expect(
      gates.evaluate({
        id: revokedUser,
        credentialGeneration: 1,
        issuedAt: freshIssuedAt,
      }),
    ).resolves.toEqual({
      kind: 'deny',
      status: 403,
      code: 'CREDENTIAL_REVOKED',
    });
    await expect(
      gates.evaluate({ id: id(1303), issuedAt: freshIssuedAt }),
    ).resolves.toEqual({ kind: 'allow' });
  } finally {
    await admin`DELETE FROM private.credential_gates
      WHERE auth_user_id IN (${completedUser}, ${revokedUser})`;
    await admin`DELETE FROM auth.users WHERE id IN (${completedUser}, ${revokedUser})`;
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
  expect(gate).toMatchObject({ generation: 1, state: 'change_required', mutation_id: mutationId, mutation_status: 'unknown' });
});

it('rechecks live Owner membership and organization suspension through restricted runtime', async () => {
  const eligibility = async () => database.withIdentityWrite(mutationOwner, (tx) =>
    tx.execute(sql`SELECT private.credential_owner_eligibility(${mutationOwner}::uuid, ${mutationOrganization}::uuid) AS status`),
  );
  await expect(eligibility()).resolves.toEqual([{ status: 'eligible' }]);

  await admin`UPDATE app.staff_memberships SET revoked_at = now()
    WHERE auth_user_id = ${mutationOwner} AND organization_id = ${mutationOrganization} AND role = 'owner'`;
  await expect(eligibility()).resolves.toEqual([{ status: 'ineligible' }]);
  await admin`UPDATE app.staff_memberships SET revoked_at = NULL
    WHERE auth_user_id = ${mutationOwner} AND organization_id = ${mutationOrganization} AND role = 'owner'`;

  await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${mutationOrganization}`;
  await expect(eligibility()).resolves.toEqual([{ status: 'suspended' }]);
  await admin`UPDATE app.organizations SET status = 'active' WHERE id = ${mutationOrganization}`;
});

it('provisions organizations and sites with live RLS and atomic audit writes', async () => {
  const organization = await adminProvisioning.createOrganization({ id: platformAdmin }, {
    name: 'Synthetic Admin API',
    slug: 'synthetic-admin-api',
    email: 'owner+gym@sample.co.uk',
  });
  expect(organization).toMatchObject({
    id: expect.any(String),
    status: 'provisioning',
    currency: 'MAD',
    timezone: 'Africa/Casablanca',
  });
  await expect(adminProvisioning.createSite({ id: platformAdmin }, organization.id, { name: 'Premature' }))
    .rejects.toThrow('The Owner must complete first-site onboarding');
  await admin`UPDATE app.organizations SET status='active' WHERE id=${organization.id}`;
  const site = await adminProvisioning.createSite({ id: platformAdmin }, organization.id, { name: 'Defaulted site' });
  await admin`UPDATE app.organizations SET status='provisioning' WHERE id=${organization.id}`;
  expect(site).toMatchObject({ organizationId: organization.id, timezone: organization.timezone });
  await expect(adminProvisioning.updateSite({ id: platformAdmin }, organization.id.toUpperCase(), site.id.toUpperCase(), { name: 'Canonical UUID lock' }))
    .resolves.toMatchObject({ name: 'Canonical UUID lock' });
  await expect(adminProvisioning.updateSite({ id: platformAdmin }, rif, site.id, { name: 'Cross tenant' }))
    .rejects.toThrow('Site not found');
  await expect(adminProvisioning.updateOrganization({ id: platformAdmin }, organization.id, { status: 'active' }))
    .rejects.toThrow('Unsupported field');
  await expect(adminProvisioning.createOrganization({ id: platformAdmin }, { name: 'Duplicate', slug: 'synthetic-admin-api' }))
    .rejects.toThrow('Organization slug already exists');
  for (const [index, email] of ['plain', '@sample.com', 'owner@sample', 'owner name@sample.com', 'owner@.sample.com', 'owner@@sample.com'].entries()) {
    await expect(adminProvisioning.createOrganization({ id: platformAdmin }, {
      name: 'Invalid email', slug: `invalid-email-${index}`, email,
    })).rejects.toThrow('Invalid email');
  }
  await expect(adminProvisioning.createOrganization({ id: owner }, { name: 'Denied', slug: 'owner-forbidden' }))
    .rejects.toThrow();

  const auditRows = await admin`SELECT event_type, resource_id FROM private.audit_events
    WHERE organization_id = ${organization.id} ORDER BY event_type`;
  expect(auditRows.map((row) => row.event_type)).toEqual([
    'organization.created', 'site.created', 'site.updated',
  ]);
  expect(auditRows.map((row) => row.resource_id).sort((a, b) => a.localeCompare(b))).toEqual(
    [organization.id, site.id, site.id].sort((a, b) => a.localeCompare(b)),
  );

  await admin.unsafe(`CREATE FUNCTION private.reject_admin_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$;
    CREATE TRIGGER reject_admin_audit BEFORE INSERT ON private.audit_events
    FOR EACH ROW EXECUTE FUNCTION private.reject_admin_audit()`);
  try {
    await expect(adminProvisioning.createOrganization({ id: platformAdmin }, {
      name: 'Rolled back', slug: 'audit-failure-rollback',
    })).rejects.toThrow();
  } finally {
    await admin.unsafe(`DROP TRIGGER reject_admin_audit ON private.audit_events;
      DROP FUNCTION private.reject_admin_audit()`);
  }
  const rolledBack = await admin`SELECT id FROM app.organizations WHERE slug = 'audit-failure-rollback'`;
  expect(rolledBack).toHaveLength(0);
  await admin`DELETE FROM private.audit_events WHERE organization_id = ${organization.id}`;
  await admin`DELETE FROM app.organizations WHERE id = ${organization.id}`;
});

it('paginates Admin summaries and limits the readiness policy to an active Admin and selected organizations', async () => {
  await database.withIdentity(platformAdmin, async (tx) => {
    expect(await tx.execute(sql`SELECT id FROM app.staff_memberships WHERE organization_id = ${rif} AND role = 'owner'`)).toHaveLength(0);
    await tx.execute(sql`SELECT set_config('gymtrack.admin_directory_organization_ids', ${JSON.stringify([atlas])}, true)`);
    const owners = await tx.execute(sql`SELECT organization_id FROM app.staff_memberships WHERE role = 'owner' AND organization_id IN (${atlas}, ${rif})`);
    expect(owners.map((row) => row['organization_id'])).toEqual([atlas]);
  });
  for (const identity of [manager, revokedPlatformAdmin]) {
    await database.withIdentity(identity, async (tx) => {
      await tx.execute(sql`SELECT set_config('gymtrack.admin_directory_organization_ids', ${JSON.stringify([rif])}, true)`);
      expect(await tx.execute(sql`SELECT id FROM app.staff_memberships WHERE organization_id = ${rif} AND role = 'owner'`)).toHaveLength(0);
    });
  }
  const first = await adminProvisioning.listOrganizationSummaries({ id: platformAdmin }, { page: '1' });
  const atlasSummary = first.items.find((item) => item.organization.id === atlas);
  expect(atlasSummary?.readiness).toEqual(await adminLifecycle.getReadiness({ id: platformAdmin }, atlas));
  await expect(adminProvisioning.listOrganizationSummaries({ id: platformAdmin }, { page: '0' })).rejects.toThrow('Invalid page');
  await expect(adminProvisioning.listOrganizationSummaries({ id: platformAdmin }, { page: '1.5' })).rejects.toThrow('Invalid page');
});

it('returns the organization workspace with exact detail-read parity in one snapshot', async () => {
  const workspace = await adminProvisioning.getOrganizationWorkspace({ id: platformAdmin }, atlas);
  const [organization, sites, readiness, invitations] = await Promise.all([
    adminProvisioning.getOrganization({ id: platformAdmin }, atlas),
    adminProvisioning.listSites({ id: platformAdmin }, atlas),
    adminLifecycle.getReadiness({ id: platformAdmin }, atlas),
    ownerInvitations.listPending({ id: platformAdmin }, atlas),
  ]);
  const existingAccess = {
    id: expect.any(String), planName: 'Existing access', trial: false, memberLimit: null,
    startsAt: organization.createdAt.toISOString(), endsAt: null,
  };
  expect(workspace).toEqual({
    organization, sites, readiness, invitations,
    subscription: {
      current: { ...existingAccess, state: 'active' },
      items: [{ ...existingAccess, priceMinor: null, durationMonths: null, cancelledAt: null }],
      plans: [],
      payments: [],
      extensions: [],
      memberCount: 0,
      lastActivityAt: null,
    },
    suspension: null,
  });
});

it('rejects malformed and unknown workspace identifiers without leaking organization presence', async () => {
  await expect(
    adminProvisioning.getOrganizationWorkspace({ id: platformAdmin }, 'not-a-uuid'),
  ).rejects.toThrow('Invalid identifier');
  await expect(
    adminProvisioning.getOrganizationWorkspace({ id: platformAdmin }, id(9999)),
  ).rejects.toThrow('Organization not found');
});

it('denies the workspace and summary to non-admins and revoked Platform Admins', async () => {
  for (const identity of [owner, manager, revokedPlatformAdmin]) {
    await expect(
      adminProvisioning.getOrganizationWorkspace({ id: identity }, atlas),
    ).rejects.toThrow('Platform Admin access required');
    await expect(
      adminProvisioning.listOrganizationSummaries({ id: identity }, { page: '1' }),
    ).rejects.toThrow('Platform Admin access required');
  }
});

it('rejects the next workspace and summary request after a Platform Admin is revoked', async () => {
  const temporaryAdmin = id(1300);
  await admin`INSERT INTO auth.users VALUES (${temporaryAdmin})`;
  await admin`INSERT INTO private.platform_admins (auth_user_id) VALUES (${temporaryAdmin})`;
  try {
    await expect(
      adminProvisioning.getOrganizationWorkspace({ id: temporaryAdmin }, atlas),
    ).resolves.toBeDefined();
    await expect(
      adminProvisioning.listOrganizationSummaries({ id: temporaryAdmin }, { page: '1' }),
    ).resolves.toBeDefined();
    await admin`UPDATE private.platform_admins SET revoked_at = now()
      WHERE auth_user_id = ${temporaryAdmin}`;
    await expect(
      adminProvisioning.getOrganizationWorkspace({ id: temporaryAdmin }, atlas),
    ).rejects.toThrow('Platform Admin access required');
    await expect(
      adminProvisioning.listOrganizationSummaries({ id: temporaryAdmin }, { page: '1' }),
    ).rejects.toThrow('Platform Admin access required');
  } finally {
    await admin`DELETE FROM private.platform_admins WHERE auth_user_id = ${temporaryAdmin}`;
    await admin`DELETE FROM auth.users WHERE id = ${temporaryAdmin}`;
  }
});

it('keeps an in-flight summary snapshot consistent across a mid-read Platform Admin revocation', async () => {
  const temporaryAdmin = id(1303);
  await admin`INSERT INTO auth.users VALUES (${temporaryAdmin})`;
  await admin`INSERT INTO private.platform_admins (auth_user_id) VALUES (${temporaryAdmin})`;
  let release!: () => void;
  let entered!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const liveAdmins = new PlatformAdminService();
  const pausingAdmins = {
    isEligible: async (tx: DatabaseTransaction, authUserId: string) => {
      const eligible = await liveAdmins.isEligible(tx, authUserId);
      entered();
      await paused;
      return eligible;
    },
  } as unknown as PlatformAdminService;
  const pausingService = new AdminProvisioningService(
    database,
    new AdminAuditService(),
    pausingAdmins,
  );
  try {
    const inFlight = pausingService.listOrganizationSummaries({ id: temporaryAdmin }, {
      page: '1',
    });
    await reached;
    await admin`UPDATE private.platform_admins SET revoked_at = now()
      WHERE auth_user_id = ${temporaryAdmin}`;
    release();
    const duringRevocation = await inFlight;
    expect(
      duringRevocation.items.some((item) => item.organization.id === atlas),
    ).toBe(true);
    await expect(
      pausingService.listOrganizationSummaries({ id: temporaryAdmin }, { page: '1' }),
    ).rejects.toThrow('Platform Admin access required');
    await expect(
      adminProvisioning.getOrganizationWorkspace({ id: temporaryAdmin }, atlas),
    ).rejects.toThrow('Platform Admin access required');
  } finally {
    release();
    await admin`DELETE FROM private.platform_admins WHERE auth_user_id = ${temporaryAdmin}`;
    await admin`DELETE FROM auth.users WHERE id = ${temporaryAdmin}`;
  }
});

it('fails the summary closed when the Admin directory readiness policy is unavailable', async () => {
  await admin`ALTER POLICY admin_directory_owner_readiness_select ON app.staff_memberships
    RENAME TO admin_directory_owner_readiness_select_unavailable`;
  try {
    const uncached = new AdminProvisioningService(
      database,
      new AdminAuditService(),
      new PlatformAdminService(),
    );
    await expect(
      uncached.listOrganizationSummaries({ id: platformAdmin }, { page: '1' }),
    ).rejects.toThrow('Organization summary unavailable');
  } finally {
    await admin`ALTER POLICY admin_directory_owner_readiness_select_unavailable
      ON app.staff_memberships RENAME TO admin_directory_owner_readiness_select`;
  }
  await expect(
    adminProvisioning.listOrganizationSummaries({ id: platformAdmin }, { page: '1' }),
  ).resolves.toMatchObject({ page: 1 });
});

it('fails the workspace closed when the lifecycle readiness policy is unavailable', async () => {
  await admin`ALTER POLICY admin_active_owner_readiness_select ON app.staff_memberships
    RENAME TO admin_active_owner_readiness_select_unavailable`;
  try {
    const uncached = new AdminProvisioningService(
      database,
      new AdminAuditService(),
      new PlatformAdminService(),
    );
    await expect(
      uncached.getOrganizationWorkspace({ id: platformAdmin }, atlas),
    ).rejects.toThrow('Organization workspace unavailable');
  } finally {
    await admin`ALTER POLICY admin_active_owner_readiness_select_unavailable
      ON app.staff_memberships RENAME TO admin_active_owner_readiness_select`;
  }
  await expect(
    adminProvisioning.getOrganizationWorkspace({ id: platformAdmin }, atlas),
  ).resolves.toMatchObject({ organization: { id: atlas } });
});

it('returns the same pending Owner invitations as the detail read, scoped to each organization', async () => {
  const atlasEmail = 'directory-atlas@example.test';
  const rifEmail = 'directory-rif@example.test';
  try {
    const atlasInvite = await seedLegacyInvitation(platformAdmin, atlas, { email: atlasEmail });
    const rifInvite = await seedLegacyInvitation(platformAdmin, rif, { email: rifEmail });

    const readSummaries = async () => {
      const { items } = await adminProvisioning.listOrganizationSummaries({ id: platformAdmin }, { page: '1' });
      return {
        atlas: items.find((item) => item.organization.id === atlas)?.invitations,
        rif: items.find((item) => item.organization.id === rif)?.invitations,
      };
    };

    const pending = await readSummaries();
    expect(pending.atlas).toMatchObject([{ id: atlasInvite.id, targetEmail: atlasEmail }]);
    expect(pending.rif).toMatchObject([{ id: rifInvite.id, targetEmail: rifEmail }]);
    expect(pending.atlas).toEqual(await ownerInvitations.listPending({ id: platformAdmin }, atlas));
    expect(pending.rif).toEqual(await ownerInvitations.listPending({ id: platformAdmin }, rif));

    await admin`UPDATE private.staff_invitations SET expires_at = now() - interval '1 hour' WHERE id = ${rifInvite.id}`;
    expect(await readSummaries()).toEqual({ atlas: pending.atlas, rif: [] });

    await admin`UPDATE private.staff_invitations
      SET expires_at = ${rifInvite.expiresAt}, consumed_at = now() WHERE id = ${rifInvite.id}`;
    expect(await readSummaries()).toEqual({ atlas: pending.atlas, rif: [] });

    await admin`UPDATE private.staff_invitations
      SET consumed_at = NULL, revoked_at = now() WHERE id = ${rifInvite.id}`;
    expect(await readSummaries()).toEqual({ atlas: pending.atlas, rif: [] });
  } finally {
    await admin`DELETE FROM private.staff_invitations WHERE target_email IN (${atlasEmail}, ${rifEmail})`;
  }
});

it('returns every organization once across stable summary pages', async () => {
  await admin`INSERT INTO app.organizations (name, slug)
    SELECT 'Directory fixture ' || lpad(n::text, 3, '0'), 'directory-fixture-' || n
    FROM generate_series(1, 100) n`;
  try {
    const expected = await admin`SELECT id FROM app.organizations ORDER BY name, id`;
    const actual: string[] = [];
    for (let page = 1; ; page++) {
      const result = await adminProvisioning.listOrganizationSummaries({ id: platformAdmin }, { page: String(page) });
      expect(result.items.length).toBeLessThanOrEqual(20);
      actual.push(...result.items.map((item) => item.organization.id));
      if (!result.hasMore) break;
      expect(page).toBeLessThan(100);
    }
    expect(actual).toEqual(expected.map((row) => row.id));
    expect(new Set(actual).size).toBe(actual.length);
  } finally {
    await admin`DELETE FROM app.organizations WHERE slug LIKE 'directory-fixture-%'`;
  }
});

it('filters Admin summaries before pagination by literal prefix and lifecycle', async () => {
  await admin`INSERT INTO app.organizations (name, slug, status)
    SELECT 'ZZ Directory search ' || lpad(n::text, 3, '0'), 'filtered-directory-' || n,
      CASE WHEN n = 22 THEN 'suspended' ELSE 'active' END
    FROM generate_series(1, 22) n`;
  try {
    const all = await adminProvisioning.listOrganizationSummaries(
      { id: platformAdmin },
      {
        query: '  ZZ DIRECTORY SEARCH  ',
      },
    );
    expect(all.items).toHaveLength(20);
    expect(all.hasMore).toBe(true);
    expect(
      all.items.some(({ organization }) => organization.status === 'suspended'),
    ).toBe(false);

    const byName = await adminProvisioning.listOrganizationSummaries(
      { id: platformAdmin },
      {
        query: 'zz directory search 022',
      },
    );
    expect(byName.items.map(({ organization }) => organization.slug)).toEqual([
      'filtered-directory-22',
    ]);

    const byStatusAndSlug = await adminProvisioning.listOrganizationSummaries(
      { id: platformAdmin },
      {
        query: 'FILTERED-DIRECTORY-',
        status: 'suspended',
      },
    );
    expect(
      byStatusAndSlug.items.map(({ organization }) => organization.slug),
    ).toEqual(['filtered-directory-22']);
    expect(byStatusAndSlug.hasMore).toBe(false);

    const secondActivePage = await adminProvisioning.listOrganizationSummaries(
      { id: platformAdmin },
      {
        page: '2',
        query: 'filtered-directory-',
        status: 'active',
      },
    );
    expect(
      secondActivePage.items.map(({ organization }) => organization.slug),
    ).toEqual(['filtered-directory-21']);
    expect(secondActivePage.hasMore).toBe(false);

    for (const query of ['directory search 022', 'directory-22', 'filtered-directory-%', 'filtered-directory-_']) {
      const literal = await adminProvisioning.listOrganizationSummaries(
        { id: platformAdmin },
        { query },
      );
      expect(literal.items).toEqual([]);
    }
    await expect(
      adminProvisioning.listOrganizationSummaries({ id: platformAdmin }, {
        query: ['duplicate', 'query'],
      }),
    ).rejects.toThrow('Invalid organization search');
    await expect(
      adminProvisioning.listOrganizationSummaries({ id: platformAdmin }, {
        status: 'unknown',
      }),
    ).rejects.toThrow('Invalid lifecycle status');
  } finally {
    await admin`DELETE FROM app.organizations WHERE slug LIKE 'filtered-directory-%'`;
  }
});

it('uses one snapshot for Admin summary authorization and readiness reads', async () => {
  const platformAdmins = new PlatformAdminService();
  const summaryService = new AdminProvisioningService(
    database,
    new AdminAuditService(),
    platformAdmins,
  );
  const baseline = await summaryService.listOrganizationSummaries(
    { id: platformAdmin },
    {},
  );
  expect(
    baseline.items.find(({ organization }) => organization.id === atlas)
      ?.readiness,
  ).toMatchObject(await adminLifecycle.getReadiness({ id: platformAdmin }, atlas));
  expect(
    baseline.items.find(({ organization }) => organization.id === atlas)
      ?.readiness.activeOwnerCount,
  ).toBe(1);

  const isEligible = platformAdmins.isEligible.bind(platformAdmins);
  const revokeDuringRead = vi
    .spyOn(platformAdmins, 'isEligible')
    .mockImplementationOnce(async (tx, authUserId) => {
      const eligible = await isEligible(tx, authUserId);
      // Commit the revocation on a second connection while the read is open.
      await admin`UPDATE private.platform_admins SET revoked_at = now() WHERE auth_user_id = ${authUserId}`;
      return eligible;
    });
  try {
    await expect(
      summaryService.listOrganizationSummaries({ id: platformAdmin }, {}),
    ).resolves.toEqual(baseline);
    expect(revokeDuringRead).toHaveBeenCalledOnce();
    await expect(
      summaryService.listOrganizationSummaries({ id: platformAdmin }, {}),
    ).rejects.toMatchObject({ status: 403 });
  } finally {
    revokeDuringRead.mockRestore();
    await admin`UPDATE private.platform_admins SET revoked_at = NULL WHERE auth_user_id = ${platformAdmin}`;
  }
});

it('counts active Owners for readiness and commits lifecycle status with audit atomically', async () => {
  const organization = await adminProvisioning.createOrganization({ id: platformAdmin }, {
    name: 'Lifecycle readiness',
    slug: 'lifecycle-readiness',
  });
  const noSite = await adminLifecycle.getReadiness({ id: platformAdmin }, organization.id);
  await database.withIdentity(platformAdmin, async (tx) => {
    expect(await tx.execute(sql`SELECT id FROM app.staff_memberships WHERE organization_id = ${organization.id}`))
      .toHaveLength(0);
  });
  expect(noSite).toEqual({
    siteCount: 0,
    activeOwnerCount: 0,
    ready: false,
    missing: ['site_required', 'active_owner_required'],
  });
  await expect(adminLifecycle.activate({ id: platformAdmin }, organization.id)).rejects.toThrow(
    'Organization requires at least one site',
  );
  await expect(adminProvisioning.createSite({ id: platformAdmin }, organization.id, { name: 'Ready site' }))
    .rejects.toThrow('The Owner must complete first-site onboarding');
  // This lifecycle regression exercises a site that predates the cutover.
  const [site] = await admin`INSERT INTO app.sites(organization_id,name)
    VALUES (${organization.id},'Historical site') RETURNING id`;
  await expect(adminLifecycle.activate({ id: platformAdmin }, organization.id)).rejects.toThrow(
    'Organization requires exactly one active Owner',
  );

  await admin`INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
    VALUES (${organization.id}, ${activationOwner}, 'owner')`;
  expect(await adminLifecycle.getReadiness({ id: platformAdmin }, organization.id)).toEqual({
    siteCount: 1,
    activeOwnerCount: 1,
    ready: true,
    missing: [],
  });

  await expect(admin`INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
    VALUES (${organization.id}, ${secondActivationOwner}, 'owner')`).rejects.toMatchObject({
    code: '23505',
  });
  expect(await adminLifecycle.getReadiness({ id: platformAdmin }, organization.id)).toMatchObject({
    activeOwnerCount: 1,
    ready: true,
    missing: [],
  });

  await database.withIdentity(manager, async (tx) => {
    expect(await tx.execute(sql`SELECT id FROM app.staff_memberships WHERE organization_id = ${organization.id}`))
      .toHaveLength(0);
  });

  // If audit insertion fails, the status update must roll back with it.
  await admin.unsafe(`CREATE FUNCTION private.reject_lifecycle_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic lifecycle audit failure'; END $$;
    CREATE TRIGGER reject_lifecycle_audit BEFORE INSERT ON private.audit_events
    FOR EACH ROW WHEN (NEW.event_type IN ('organization.activated', 'organization.suspended'))
    EXECUTE FUNCTION private.reject_lifecycle_audit()`);
  try {
    await expect(adminLifecycle.activate({ id: platformAdmin }, organization.id)).rejects.toThrow();
  } finally {
    await admin.unsafe(`DROP TRIGGER reject_lifecycle_audit ON private.audit_events;
      DROP FUNCTION private.reject_lifecycle_audit()`);
  }
  const [stillProvisioning] = await admin`SELECT status FROM app.organizations WHERE id = ${organization.id}`;
  expect(stillProvisioning?.['status']).toBe('provisioning');

  await adminLifecycle.activate({ id: platformAdmin }, organization.id);
  await expect(adminLifecycle.activate({ id: platformAdmin }, organization.id)).rejects.toThrow(
    'Only provisioning or suspended organizations can be activated',
  );
  await adminLifecycle.suspend({ id: platformAdmin }, organization.id, { reason: 'Lifecycle security test' });
  await adminLifecycle.activate({ id: platformAdmin }, organization.id);
  await admin`UPDATE app.staff_memberships SET revoked_at = now()
    WHERE organization_id = ${organization.id} AND auth_user_id = ${activationOwner}`;
  await adminLifecycle.suspend({ id: platformAdmin }, organization.id, { reason: 'Lifecycle security test' });
  expect(await adminLifecycle.getReadiness({ id: platformAdmin }, organization.id)).toMatchObject({
    activeOwnerCount: 0,
    ready: false,
    missing: ['active_owner_required'],
  });
  await expect(adminLifecycle.activate({ id: platformAdmin }, organization.id)).rejects.toThrow(
    'Organization requires exactly one active Owner',
  );

  let firstLocked!: () => void;
  let releaseFirst!: () => void;
  const acquired = new Promise<void>((resolve) => { firstLocked = resolve; });
  const hold = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const firstMutation = database.withIdentityWrite(platformAdmin, async (tx) => {
    await acquireOrganizationMutex(tx, organization.id);
    firstLocked();
    await hold;
  });
  await acquired;
  let secondLocked = false;
  const secondMutation = database.withIdentityWrite(platformAdmin, async (tx) => {
    await acquireOrganizationMutex(tx, organization.id);
    secondLocked = true;
  });
  // quarantine: #109 existing real-time sleep in test
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(secondLocked).toBe(false);
  releaseFirst();
  await Promise.all([firstMutation, secondMutation]);
  expect(secondLocked).toBe(true);

  const audits = await admin`SELECT event_type FROM private.audit_events
    WHERE organization_id = ${organization.id} ORDER BY event_type`;
  expect(audits.map((row) => row['event_type'])).toEqual([
    'organization.activated',
    'organization.activated',
    'organization.created',
    'organization.suspended',
    'organization.suspended',
  ]);
  await admin`DELETE FROM private.audit_events WHERE organization_id = ${organization.id}`;
  await admin`DELETE FROM app.staff_memberships WHERE organization_id = ${organization.id}`;
  await admin`DELETE FROM app.sites WHERE id = ${site.id}`;
  await admin`DELETE FROM app.organizations WHERE id = ${organization.id}`;
});

// Historical rows are privileged fixtures, never newly issued by runtime code.
async function seedLegacyInvitation(issuer: string, organizationId: string, input: { email: string }) {
  const token = randomBytes(32).toString('base64url');
  const digest = createHash('sha256').update(token).digest('hex');
  const [row] = await admin`INSERT INTO private.staff_invitations
    (organization_id,target_email,target_role,token_hash,issued_by_auth_user_id,expires_at)
    VALUES (${organizationId},${input.email.trim().toLowerCase()},'owner',${digest},${issuer},now()+interval '24 hours')
    RETURNING id, expires_at AS "expiresAt", created_at AS "createdAt"`;
  return { id: row!.id as string, expiresAt: row!.expiresAt as Date, createdAt: row!.createdAt as Date, token };
}

it('retires issuance without changing outstanding history, and preserves list/revoke atomicity', async () => {
  const target = await adminProvisioning.createOrganization({ id: platformAdmin }, {
    name: 'Frozen invitations', slug: 'frozen-invitations',
  });
  const invitation = await seedLegacyInvitation(platformAdmin, target.id, { email: 'legacy@example.test' });
  const before = await admin`SELECT * FROM private.staff_invitations WHERE id=${invitation.id}`;
  await expect(ownerInvitations.issueOrReplace({ id: platformAdmin }, target.id, { email: 'replacement@example.test' }))
    .rejects.toMatchObject({ status: 410 });
  await expect(database.withIdentityWrite(platformAdmin, tx => tx.execute(sql`
    INSERT INTO private.staff_invitations(organization_id,target_email,target_role,token_hash,issued_by_auth_user_id,expires_at)
    VALUES (${target.id},'new@example.test','owner',${'f'.repeat(64)},${platformAdmin},now()+interval '1 day')
  `))).rejects.toThrow();
  expect(await admin`SELECT * FROM private.staff_invitations WHERE id=${invitation.id}`).toEqual(before);
  expect(await ownerInvitations.listPending({ id: platformAdmin }, target.id)).toHaveLength(1);
  await admin.unsafe(`CREATE FUNCTION private.reject_owner_invitation_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$;
    CREATE TRIGGER reject_owner_invitation_audit BEFORE INSERT ON private.audit_events
    FOR EACH ROW WHEN (NEW.event_type LIKE 'owner_invitation.%')
    EXECUTE FUNCTION private.reject_owner_invitation_audit()`);
  try {
    await expect(ownerInvitations.revoke({ id: platformAdmin }, invitation.id)).rejects.toThrow();
    expect(await admin`SELECT * FROM private.staff_invitations WHERE id=${invitation.id}`).toEqual(before);
  } finally {
    await admin.unsafe(`DROP TRIGGER reject_owner_invitation_audit ON private.audit_events;
      DROP FUNCTION private.reject_owner_invitation_audit()`);
  }
  const race = await Promise.allSettled([
    ownerInvitations.revoke({ id: platformAdmin }, invitation.id),
    ownerInvitations.revoke({ id: platformAdmin }, invitation.id),
  ]);
  expect(race.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(race.filter(r => r.status === 'rejected')).toHaveLength(1);
  const [after] = await admin`SELECT expires_at,consumed_at,revoked_at FROM private.staff_invitations WHERE id=${invitation.id}`;
  expect(after?.expires_at).toEqual(invitation.expiresAt);
  expect(after?.consumed_at).toBeNull();
  expect(after?.revoked_at).toBeInstanceOf(Date);
  expect(await ownerInvitations.listPending({ id: platformAdmin }, target.id)).toEqual([]);
  await admin`DELETE FROM private.audit_events WHERE organization_id=${target.id}`;
  await admin`DELETE FROM private.staff_invitations WHERE organization_id=${target.id}`;
  await admin`DELETE FROM app.organizations WHERE id=${target.id}`;
});

it('resolves and accepts an Owner invitation only for the confirmed invited Auth account', async () => {
  const invitee = id(1101);
  const wrongEmail = id(1102);
  const unconfirmed = id(1103);
  await admin`INSERT INTO auth.users VALUES (${invitee}), (${wrongEmail}), (${unconfirmed})`;
  testAuthAccounts.set(invitee, { id: invitee, email: 'new.owner@example.test', confirmed: true });
  testAuthAccounts.set(wrongEmail, { id: wrongEmail, email: 'other@example.test', confirmed: true });
  testAuthAccounts.set(unconfirmed, { id: unconfirmed, email: 'new.owner@example.test', confirmed: false });

  const organization = await adminProvisioning.createOrganization({ id: platformAdmin }, {
    name: 'First Owner acceptance', slug: 'first-owner-acceptance',
  });
  const invitation = await seedLegacyInvitation(platformAdmin, organization.id, {
    email: 'new.owner@example.test',
  });
  const noAccess = await database.withIdentity(invitee, async (tx) => ({
    organizations: await tx.execute(sql`SELECT id FROM app.organizations WHERE id = ${organization.id}`),
    sites: await tx.execute(sql`SELECT id FROM app.sites WHERE organization_id = ${organization.id}`),
    memberships: await tx.execute(sql`SELECT id FROM app.staff_memberships WHERE organization_id = ${organization.id}`),
  }));
  expect(noAccess).toEqual({ organizations: [], sites: [], memberships: [] });

  const unrelatedOrg = await adminProvisioning.createOrganization({ id: platformAdmin }, {
    name: 'Invitation RLS boundary', slug: 'invitation-rls-boundary',
  });
  const unrelatedInvite = await seedLegacyInvitation(platformAdmin, unrelatedOrg.id, {
    email: 'new.owner@example.test',
  });
  const unrelatedHash = createHash('sha256').update(unrelatedInvite.token).digest('hex');
  await expect(database.withIdentityWrite(invitee, async (tx) => {
    await tx.execute(sql`SELECT
      set_config('gymtrack.auth_email', 'new.owner@example.test', true),
      set_config('gymtrack.invitation_token_hash', ${unrelatedHash}, true),
      set_config('gymtrack.invitation_organization_id', ${unrelatedOrg.id}, true)`);
    return tx.execute(sql`UPDATE private.staff_invitations
      SET revoked_at = now(), updated_at = now()
      WHERE id = ${unrelatedInvite.id} RETURNING id`);
  })).rejects.toThrow();
  expect((await admin`SELECT revoked_at FROM private.staff_invitations WHERE id = ${unrelatedInvite.id}`)[0]?.revoked_at)
    .toBeNull();

  await expect(ownerAcceptance.resolve('synthetic-bearer', wrongEmail, invitation.token))
    .rejects.toMatchObject({ response: { code: 'INVITATION_INVALID' } });
  await expect(ownerAcceptance.accept('synthetic-bearer', wrongEmail, invitation.token))
    .rejects.toMatchObject({ response: { code: 'INVITATION_INVALID' } });
  await expect(ownerAcceptance.resolve('synthetic-bearer', invitee, 'invalid-token'))
    .rejects.toMatchObject({ response: { code: 'INVITATION_INVALID' } });
  await expect(ownerAcceptance.accept('synthetic-bearer', unconfirmed, invitation.token))
    .rejects.toMatchObject({ status: 403, response: { code: 'ACCOUNT_UNCONFIRMED' } });
  await expect(ownerAcceptance.resolve('synthetic-bearer', invitee, invitation.token))
    .resolves.toMatchObject({
      organization: { id: organization.id, name: 'First Owner acceptance', status: 'provisioning' },
      targetEmail: 'new.owner@example.test', targetRole: 'owner',
    });

  const results = await Promise.allSettled([
    ownerAcceptance.accept('synthetic-bearer', invitee, invitation.token),
    ownerAcceptance.accept('synthetic-bearer', invitee, invitation.token),
  ]);
  if (!results.some((result) => result.status === 'fulfilled')) {
    const safeReasons = results.map((result) => result.status === 'rejected'
      ? {
          status: result.status,
          name: (result.reason as { name?: string }).name,
          message: (result.reason as { message?: string }).message,
          code: (result.reason as { response?: { code?: string }; cause?: { code?: string } }).response?.code
            ?? (result.reason as { cause?: { code?: string } }).cause?.code
            ?? 'UNKNOWN',
          causeMessage: (result.reason as { cause?: { message?: string } }).cause?.message,
        }
      : { status: result.status });
    throw new Error(`Synthetic concurrent acceptance failed: ${JSON.stringify(safeReasons)}`);
  }
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
  await expect(ownerAcceptance.accept('synthetic-bearer', invitee, invitation.token))
    .rejects.toMatchObject({ response: { code: 'INVITATION_INVALID' } });
  const state = await admin`SELECT
    (SELECT count(*)::int FROM app.staff_memberships WHERE organization_id = ${organization.id}
      AND auth_user_id = ${invitee} AND role = 'owner' AND revoked_at IS NULL) AS owners,
    (SELECT contact_email FROM app.staff_memberships WHERE organization_id = ${organization.id}
      AND auth_user_id = ${invitee} AND role = 'owner' AND revoked_at IS NULL) AS contact_email,
    (SELECT consumed_at IS NOT NULL FROM private.staff_invitations WHERE id = ${invitation.id}) AS consumed,
    (SELECT count(*)::int FROM private.audit_events WHERE organization_id = ${organization.id}
      AND event_type = 'owner_invitation.accepted') AS audit_count`;
  expect(state[0]).toMatchObject({ owners: 1, contact_email: 'new.owner@example.test', consumed: true, audit_count: 1 });

  const existingOwnerOrg = await adminProvisioning.createOrganization({ id: platformAdmin }, {
    name: 'Existing Owner guard', slug: 'existing-owner-invitation-guard',
  });
  const existingOwnerInvite = await seedLegacyInvitation(platformAdmin, existingOwnerOrg.id, {
    email: 'new.owner@example.test',
  });
  const existingOwnerId = id(1104);
  await admin`INSERT INTO auth.users VALUES (${existingOwnerId})`;
  await admin`INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
    VALUES (${existingOwnerOrg.id}, ${existingOwnerId}, 'owner')`;
  await expect(ownerAcceptance.accept('synthetic-bearer', invitee, existingOwnerInvite.token))
    .rejects.toMatchObject({ response: { code: 'INVITATION_INVALID' } });
  const existingOwnerState = await admin`SELECT
    (SELECT count(*)::int FROM app.staff_memberships WHERE organization_id = ${existingOwnerOrg.id}
      AND role = 'owner' AND revoked_at IS NULL) AS owners,
    (SELECT consumed_at IS NULL FROM private.staff_invitations WHERE id = ${existingOwnerInvite.id}) AS unconsumed,
    (SELECT count(*)::int FROM private.audit_events WHERE organization_id = ${existingOwnerOrg.id}
      AND event_type = 'owner_invitation.accepted') AS audit_count`;
  expect(existingOwnerState[0]).toMatchObject({ owners: 1, unconsumed: true, audit_count: 0 });

  const revokedOrg = await adminProvisioning.createOrganization({ id: platformAdmin }, {
    name: 'Revoked invite', slug: 'revoked-invite-acceptance',
  });
  const revokedInvite = await seedLegacyInvitation(platformAdmin, revokedOrg.id, {
    email: 'new.owner@example.test',
  });
  await ownerInvitations.revoke({ id: platformAdmin }, revokedInvite.id);
  await expect(ownerAcceptance.accept('synthetic-bearer', invitee, revokedInvite.token))
    .rejects.toMatchObject({ response: { code: 'INVITATION_INVALID' } });

  const expiredOrg = await adminProvisioning.createOrganization({ id: platformAdmin }, {
    name: 'Expired invite', slug: 'expired-invite-acceptance',
  });
  const expiredInvite = await seedLegacyInvitation(platformAdmin, expiredOrg.id, {
    email: 'new.owner@example.test',
  });
  await admin`UPDATE private.staff_invitations SET expires_at = now() - interval '1 minute' WHERE id = ${expiredInvite.id}`;
  await expect(ownerAcceptance.accept('synthetic-bearer', invitee, expiredInvite.token))
    .rejects.toMatchObject({ response: { code: 'INVITATION_INVALID' } });

  const activeOrg = await adminProvisioning.createOrganization({ id: platformAdmin }, {
    name: 'Active lifecycle guard', slug: 'active-owner-invitation-guard',
  });
  const suspendedOrg = await adminProvisioning.createOrganization({ id: platformAdmin }, {
    name: 'Suspended lifecycle guard', slug: 'suspended-owner-invitation-guard',
  });
  const activeInvite = await seedLegacyInvitation(platformAdmin, activeOrg.id, {
    email: 'new.owner@example.test',
  });
  const suspendedInvite = await seedLegacyInvitation(platformAdmin, suspendedOrg.id, {
    email: 'new.owner@example.test',
  });
  await admin`UPDATE app.organizations SET status = 'active' WHERE id = ${activeOrg.id}`;
  await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${suspendedOrg.id}`;
  for (const [organization, invitation] of [
    [activeOrg, activeInvite],
    [suspendedOrg, suspendedInvite],
  ] as const) {
    await expect(ownerAcceptance.accept('synthetic-bearer', invitee, invitation.token))
      .rejects.toMatchObject({ response: { code: 'INVITATION_INVALID' } });
    const tokenHash = createHash('sha256').update(invitation.token).digest('hex');
    let insertFailure: unknown;
    try {
      await database.withIdentityWrite(invitee, async (tx) => {
      await tx.execute(sql`SELECT
        set_config('gymtrack.auth_email', 'new.owner@example.test', true),
        set_config('gymtrack.invitation_token_hash', ${tokenHash}, true),
        set_config('gymtrack.invitation_organization_id', ${organization.id}, true)`);
      await tx.execute(sql`INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
        VALUES (${organization.id}, ${invitee}, 'owner')`);
      });
    } catch (error) {
      insertFailure = error;
    }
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

  const rollbackOrg = await adminProvisioning.createOrganization({ id: platformAdmin }, {
    name: 'Audit rollback invite', slug: 'audit-rollback-invite-acceptance',
  });
  const rollbackInvite = await seedLegacyInvitation(platformAdmin, rollbackOrg.id, {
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
    { id: atlas, name: 'Atlas', role: 'manager', status: 'active', sites: [],
      cashPinRequired: false, hasCashPin: false },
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

it('missing identity denies all four tables, including after sequential requests on the same connection', async ({ onTestFinished }) => {
  const releaseSlots = await holdPoolSlots(database, RUNTIME_DATABASE_CLIENT_OPTIONS.max - 1);
  onTestFinished(releaseSlots);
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
  const guardClusterRoles = (sqlText: string) =>
    sqlText.replace(
      /CREATE ROLE (gymtrack_(?:runtime|archive))[\s\S]*?NOINHERIT;/,
      (statement: string, role: string) => `DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN
          ${statement}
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
    await transitional.unsafe(`CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY); ${sessionPlatformFixture}
      CREATE SCHEMA storage;
      CREATE TABLE storage.objects (id uuid PRIMARY KEY, bucket_id text NOT NULL);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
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
    await transitional.unsafe(guardClusterRoles(readMigration('20261001100914')));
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
      await transitional.unsafe(guardClusterRoles(readFileSync(new URL(name, migrationDir), 'utf8')));
      await transitional`INSERT INTO supabase_migrations.schema_migrations VALUES (${name.slice(0, 14)})`;
      await expect(verifyBefore()).resolves.toMatchObject({ runtimeApplied: true });
    }
    await expect(verifyAfter()).resolves.toMatchObject({ runtimeApplied: true });
    const adminsAfter = await transitional`SELECT auth_user_id FROM private.platform_admins`;
    expect(adminsAfter.map((row) => row['auth_user_id'])).toEqual([platformAdmin]);
    const organizationsAfter = await transitional`SELECT id, status FROM app.organizations ORDER BY id`;
    expect(organizationsAfter).toEqual(organizations);
  });
});
