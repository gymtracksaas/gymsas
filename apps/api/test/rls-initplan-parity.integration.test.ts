import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';

import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import type { CurrentAuthAccountService } from '../src/owner-invitations/current-auth-account.service.js';
import { OwnerInvitationAcceptanceService } from '../src/owner-invitations/owner-invitation-acceptance.service.js';
import { OwnerInvitationsService } from '../src/owner-invitations/owner-invitations.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import { applyCustomerMigrations, installSessionBootstrap } from './support/isolated-customer-db.js';
import {
  collectParityMatrix,
  installParityProbes,
  parityActors,
  parityDifferences,
  paritySettings,
  seedParityFixture,
  type ParityMatrix,
} from './support/rls-parity.js';

const {
  atlas, rif, suspendedOrg, provisioningOrg, atlasOwner, atlasManager, platformOnly, dualUser,
} = customerFixture;

type AdminConnection = CustomerPostgresHarness['admin'];

async function unwrappedSettings(admin: AdminConnection) {
  const policies = await admin<{ policyname: string; expression: string }[]>`
    SELECT schemaname || '.' || tablename || '.' || policyname AS policyname,
      coalesce(qual, '') || ' ' || coalesce(with_check, '') AS expression
    FROM pg_policies
    WHERE schemaname IN ('app', 'private')
    ORDER BY schemaname, tablename, policyname`;
  return policies
    .filter((row) => /(?<!SELECT\s)current_setting\(/i.test(row.expression))
    .map((row) => row.policyname);
}

async function compareVersions<T>(
  previousVersion: string,
  candidateVersion: string,
  withWrites: boolean,
  inspect: (harness: CustomerPostgresHarness) => Promise<T>,
) {
  const harness = await startCustomerPostgres({
    isolation: 'cluster', throughVersion: previousVersion, runtimeConnections: 2,
  });
  try {
    await installSessionBootstrap(harness.admin);
    await seedParityFixture(harness.admin);
    const tables = await installParityProbes(harness.admin);
    const previous = {
      inspected: await inspect(harness), matrix: await collectParityMatrix(harness.runtimeDatabases, withWrites),
    };
    await applyCustomerMigrations(harness.admin, { afterVersion: previousVersion, throughVersion: candidateVersion });
    const candidate = {
      matrix: await collectParityMatrix(harness.runtimeDatabases, withWrites), inspected: await inspect(harness),
    };
    return { tables, previous, candidate };
  } finally {
    await harness.close();
  }
}

function visibleIds(matrix: ParityMatrix, actor: string, setting: string, relation: string, column = 'id') {
  return (matrix[actor]?.[setting]?.[relation]?.visible ?? [])
    .map((line) => (JSON.parse(line) as Record<string, string>)[column]);
}

function expectCompleteEvidence(tables: { relation: string }[], matrix: ParityMatrix) {
  expect(Object.keys(matrix)).toEqual(Object.keys(parityActors));
  for (const settings of Object.values(matrix)) {
    expect(Object.keys(settings).sort()).toEqual(Object.keys(paritySettings).sort());
    for (const probe of Object.values(settings)) {
      expect(Object.keys(probe).sort()).toEqual(tables.map((table) => table.relation).sort());
    }
  }
  for (const relation of ['app.customers', 'app.memberships', 'app.payments', 'app.organizations']) {
    expect(visibleIds(matrix, 'owner', 'none', relation).length).toBeGreaterThan(0);
    for (const actor of ['null actor', 'revoked staff', 'user without a gym', 'revoked platform admin']) {
      expect(visibleIds(matrix, actor, 'none', relation)).toEqual([]);
    }
  }
}

function expectWriteEvidence(matrix: ParityMatrix) {
  const outcomes = Object.values(matrix).flatMap((settings) => Object.values(settings))
    .flatMap((probe) => Object.values(probe)).flatMap((table) => table.outcomes);
  for (const outcome of ['update 0', 'update 1', 'insert 42501', 'insert 23505', 'insert returning 42501',
    'insert returning 23505', 'delete 0', 'delete 1']) {
    expect(outcomes).toContain(outcome);
  }
}

describe.concurrent('RLS settings wrapped in initplans', () => {
  const compare = () => compareVersions(
    '20261217113958', '20261217140000', false, ({ admin }) => unwrappedSettings(admin),
  );
  let compared: Awaited<ReturnType<typeof compare>>;
  beforeAll(async () => {
    compared = await compare();
  }, 360_000);

  it('keeps every visible row', () => {
    const { tables, previous, candidate } = compared;
    expectCompleteEvidence(tables, previous.matrix);
    expect(parityDifferences(previous.matrix, candidate.matrix)).toEqual([]);
    expect(previous.inspected.length).toBeGreaterThan(0);
    expect(candidate.inspected).toEqual([]);
  });
});

describe.concurrent('platform admin policy helper', () => {
  async function invitationFlow({ admin, database }: CustomerPostgresHarness) {
    const audit = new AdminAuditService();
    const administration = new OwnerInvitationsService(database, audit, new PlatformAdminService());
    const accounts = new Map<string, string>();
    const acceptance = new OwnerInvitationAcceptanceService(database, {
      getCurrentAccount: (_bearer: string, accountId: string) =>
        Promise.resolve({ id: accountId, email: accounts.get(accountId) ?? '', confirmed: true }),
    } as CurrentAuthAccountService, audit);
    const invite = async () => {
      const organizationId = randomUUID();
      const authUserId = randomUUID();
      const email = `${authUserId}@example.test`;
      const token = randomBytes(32).toString('base64url');
      accounts.set(authUserId, email);
      await admin`INSERT INTO auth.users VALUES (${authUserId})`;
      await admin`INSERT INTO app.organizations(id, name, slug, status)
        VALUES (${organizationId}, 'Invited', ${`invited-${organizationId}`}, 'provisioning')`;
      const [row] = await admin<{ id: string }[]>`INSERT INTO private.staff_invitations
        (organization_id, target_email, target_role, token_hash, issued_by_auth_user_id, expires_at)
        VALUES (${organizationId}, ${email}, 'owner', ${createHash('sha256').update(token).digest('hex')},
          ${platformOnly}, now() + interval '1 hour') RETURNING id`;
      if (!row) throw new Error('The synthetic invitation was not created');
      return { organizationId, authUserId, token, invitationId: row.id };
    };
    const outcome = async (work: Promise<unknown>) => work.then(
      () => 'allowed',
      (error: unknown) => (error instanceof Error ? error.constructor.name : 'unknown'),
    );
    const accepted = await invite();
    const revoked = await invite();
    try {
      const pending = await administration.listPending({ id: platformOnly }, accepted.organizationId);
      const refusedList = await outcome(
        administration.listPending({ id: parityActors['revoked platform admin'] ?? '' }, accepted.organizationId),
      );
      const refusedRevoke = await outcome(administration.revoke({ id: atlasOwner }, revoked.invitationId));
      const resolved = await acceptance.resolve('synthetic', accepted.authUserId, accepted.token);
      const wrongRecipient = await outcome(acceptance.accept('synthetic', revoked.authUserId, accepted.token));
      const membership = await acceptance.accept('synthetic', accepted.authUserId, accepted.token);
      const second = await outcome(acceptance.accept('synthetic', accepted.authUserId, accepted.token));
      const revocation = await administration.revoke({ id: platformOnly }, revoked.invitationId);
      const afterRevocation = await outcome(acceptance.accept('synthetic', revoked.authUserId, revoked.token));
      const owners = await admin<{ organization_id: string; auth_user_id: string; role: string }[]>`
        SELECT organization_id, auth_user_id, role FROM app.staff_memberships
        WHERE organization_id IN (${accepted.organizationId}, ${revoked.organizationId})`;
      return {
        listed: pending.map((row) => row.id === accepted.invitationId),
        resolved: resolved.organization.id === accepted.organizationId,
        accepted: membership.organizationId === accepted.organizationId && membership.role === 'owner',
        revoked: revocation.id === revoked.invitationId,
        owners: owners.map((row) => ({
          organization: row.organization_id === accepted.organizationId,
          recipient: row.auth_user_id === accepted.authUserId,
          role: row.role,
        })),
        refusedList, refusedRevoke, wrongRecipient, second, afterRevocation,
      };
    } finally {
      const organizations = [accepted.organizationId, revoked.organizationId];
      await admin`DELETE FROM private.audit_events WHERE organization_id = ANY (${organizations})`;
      await admin`DELETE FROM private.staff_invitations WHERE organization_id = ANY (${organizations})`;
      await admin`DELETE FROM app.staff_memberships WHERE organization_id = ANY (${organizations})`;
      await admin`DELETE FROM app.organizations WHERE id = ANY (${organizations})`;
    }
  }

  async function helperAnswers({ admin, database }: CustomerPostgresHarness) {
    const [installed] = await admin`SELECT to_regprocedure('private.actor_is_platform_admin()') IS NOT NULL AS present`;
    if (!installed?.present) return null;
    const answers: Record<string, boolean | undefined> = {};
    for (const [actor, authUserId] of Object.entries(parityActors)) {
      answers[actor] = await database.withIdentity(authUserId, async (tx) => {
        const [row] = await tx.execute<{ admin: boolean }>(sql`SELECT private.actor_is_platform_admin() AS admin`);
        return row?.admin;
      });
    }
    return answers;
  }

  const compare = () => compareVersions(
    '20261220182652', '20261221225005', true,
    async (harness) => ({ flow: await invitationFlow(harness), answers: await helperAnswers(harness) }),
  );
  let compared: Awaited<ReturnType<typeof compare>>;
  beforeAll(async () => {
    compared = await compare();
  }, 360_000);

  it('keeps every visible row, write outcome and invitation step', () => {
    const { tables, previous, candidate } = compared;
    expectCompleteEvidence(tables, previous.matrix);
    expectWriteEvidence(previous.matrix);
    expect(parityDifferences(previous.matrix, candidate.matrix)).toEqual([]);
    expect(candidate.inspected.flow).toEqual(previous.inspected.flow);
    expect(candidate.inspected.flow).toEqual({
      listed: [true],
      resolved: true,
      accepted: true,
      revoked: true,
      owners: [{ organization: true, recipient: true, role: 'owner' }],
      refusedList: 'PlatformAdminDenied',
      refusedRevoke: 'PlatformAdminDenied',
      wrongRecipient: 'BadRequestException',
      second: 'BadRequestException',
      afterRevocation: 'BadRequestException',
    });
    expect(previous.inspected.answers).toBeNull();
    expect(candidate.inspected.answers).toEqual(
      Object.fromEntries(Object.keys(parityActors).map((actor) => [actor, actor === 'platform admin'])),
    );

    const { matrix } = candidate;
    const organizations = [atlas, rif, suspendedOrg, provisioningOrg];
    expect(visibleIds(matrix, 'platform admin', 'none', 'app.organizations').sort()).toEqual(organizations.sort());
    expect(visibleIds(matrix, 'owner', 'none', 'app.organizations')).toEqual([atlas]);
    expect(visibleIds(matrix, 'owner', 'readiness, wrong tenant', 'app.organizations')).toEqual([atlas]);
    expect(visibleIds(matrix, 'platform admin', 'none', 'app.staff_memberships')).toEqual([]);
    expect(visibleIds(matrix, 'platform admin', 'none', 'app.customers')).toEqual([]);
    expect(visibleIds(matrix, 'platform admin', 'readiness, valid', 'app.staff_memberships')).toContain(id(32));
    for (const setting of ['readiness, wrong tenant', 'readiness, empty', 'directory, wrong tenant',
      'directory, empty list', 'directory, empty']) {
      expect(visibleIds(matrix, 'platform admin', setting, 'app.staff_memberships')).toEqual([]);
    }
    expect(visibleIds(matrix, 'platform admin', 'directory, valid', 'app.staff_memberships').sort()).toEqual([id(32), id(36), id(825)]);
    expect(visibleIds(matrix, 'revoked platform admin', 'readiness, valid', 'app.staff_memberships')).toEqual([]);
    expect(visibleIds(matrix, 'revoked platform admin', 'directory, valid', 'app.staff_memberships')).toEqual([]);
    expect(visibleIds(matrix, 'platform admin', 'none', 'private.credential_gates', 'auth_user_id')).toHaveLength(3);
    expect(visibleIds(matrix, 'manager with a pending password change', 'none', 'private.credential_gates', 'auth_user_id'))
      .toHaveLength(1);
    for (const authUserId of [atlasOwner, atlasManager, dualUser]) {
      const actor = Object.keys(parityActors).find((name) => parityActors[name] === authUserId) ?? '';
      expect(visibleIds(matrix, actor, 'none', 'private.credential_gates', 'auth_user_id')).toEqual([]);
    }
  });
});

describe.concurrent('read policies through cached actor scopes', () => {
  const directMembershipPolicies = async (admin: AdminConnection) => {
    const policies = await admin<{ policy: string }[]>`
      SELECT tablename || '.' || policyname AS policy FROM pg_policies
      WHERE schemaname = 'app' AND cmd = 'SELECT' AND qual LIKE '%app.staff_memberships%' ORDER BY 1`;
    return policies.map((row) => row.policy);
  };

  async function liveAccess({ admin, runtimeDatabases }: CustomerPostgresHarness) {
    const [database] = runtimeDatabases;
    if (!database) throw new Error('The harness opened no runtime connection');
    const desk = parityActors['custom role, members only'] ?? '';
    const summaryDesk = parityActors['custom role, cash summary only'] ?? '';
    const backends = new Set<number>();
    const visible = (actor: string, relation: string, column = 'id') => database.withIdentity(actor, async (tx) => {
      const rows = await tx.execute<{ key: string; backend: number }>(sql`
        SELECT DISTINCT ${sql.identifier(column)}::text AS key, pg_backend_pid() AS backend
        FROM app.${sql.identifier(relation)} ORDER BY 1`);
      for (const row of rows) backends.add(row.backend);
      return rows.map((row) => row.key);
    });
    const customers = (actor: string) => visible(actor, 'customers');
    const cashSites = (actor: string) => visible(actor, 'dashboard_cash_daily', 'site_id');
    const change = async <T>(apply: () => Promise<unknown>, undo: () => Promise<unknown>, read: () => Promise<T>) => {
      await apply();
      try {
        return await read();
      } finally {
        await undo();
      }
    };
    return {
      sequence: [
        await customers(atlasManager), await customers(parityActors['user without a gym'] ?? ''),
        await customers(atlasOwner), await customers(''), await customers(dualUser), await customers(atlasManager),
      ],
      assignmentRevoked: await change(
        () => admin`UPDATE app.site_assignments SET revoked_at = now() WHERE id = ${id(42)}`,
        () => admin`UPDATE app.site_assignments SET revoked_at = NULL WHERE id = ${id(42)}`,
        () => customers(atlasManager),
      ),
      membershipRevoked: await change(
        () => admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${id(32)}`,
        () => admin`UPDATE app.staff_memberships SET revoked_at = NULL WHERE id = ${id(32)}`,
        async () => [await customers(atlasOwner), await visible(atlasOwner, 'organizations')],
      ),
      permissionRemoved: await change(
        () => admin`DELETE FROM app.staff_role_permissions WHERE staff_role_id = ${id(810)}`,
        () => admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES (${id(810)}, 'members.read')`,
        () => customers(desk),
      ),
      organizationNotOperational: await change(
        () => admin`UPDATE app.organizations SET status = 'provisioning' WHERE id = ${atlas}`,
        () => admin`UPDATE app.organizations SET status = 'active' WHERE id = ${atlas}`,
        async () => [await cashSites(atlasOwner), await cashSites(summaryDesk)],
      ),
      restored: [
        await customers(atlasManager), await customers(atlasOwner), await customers(desk),
        await cashSites(atlasOwner), await cashSites(summaryDesk),
      ],
      backends: backends.size,
    };
  }

  const compare = () => compareVersions(
    '20261221225010', '20261222105720', true,
    async (harness) => ({ live: await liveAccess(harness), direct: await directMembershipPolicies(harness.admin) }),
  );
  let compared: Awaited<ReturnType<typeof compare>>;
  beforeAll(async () => {
    compared = await compare();
  }, 360_000);

  it('keeps every visible row and write outcome', () => {
    const { tables, previous, candidate } = compared;
    expectCompleteEvidence(tables, previous.matrix);
    expectWriteEvidence(previous.matrix);
    expect(parityDifferences(previous.matrix, candidate.matrix)).toEqual([]);

    const { matrix } = candidate;
    const summaryDesk = 'custom role, cash summary only';
    const ownerAndDesk = 'owner of one gym, custom role in another';
    expect(visibleIds(matrix, summaryDesk, 'none', 'app.payments')).toEqual([id(851)]);
    expect(visibleIds(matrix, summaryDesk, 'none', 'app.dashboard_cash_daily', 'site_id')).toEqual([customerFixture.atlasTwo]);
    for (const relation of ['app.customers', 'app.memberships', 'app.membership_periods', 'app.membership_plans']) {
      expect(visibleIds(matrix, summaryDesk, 'none', relation)).toEqual([]);
    }
    expect(visibleIds(matrix, ownerAndDesk, 'none', 'app.organizations').sort()).toEqual([atlas, rif].sort());
    expect(visibleIds(matrix, ownerAndDesk, 'none', 'app.customers').sort()).toEqual([id(50), id(52)]);
    expect(visibleIds(matrix, ownerAndDesk, 'none', 'app.memberships')).toEqual([id(72)]);
    expect(visibleIds(matrix, 'custom role, members only', 'none', 'app.customers')).toEqual([id(50)]);
    expect(visibleIds(matrix, 'manager', 'none', 'app.customers')).toEqual([id(50)]);
    expect(visibleIds(matrix, 'manager of two gyms', 'none', 'app.customers').sort()).toEqual([id(50), id(52)]);
    expect(visibleIds(matrix, 'manager with a pending password change', 'none', 'app.customers')).toEqual([]);
  });

  it('follows the caller and live access rows on one reused connection', () => {
    const { previous, candidate } = compared;
    const atlasCustomers = [id(50), id(51), id(54)];
    const { atlasOne, atlasTwo } = customerFixture;
    expect(candidate.inspected.live).toEqual(previous.inspected.live);
    expect(candidate.inspected.live).toEqual({
      sequence: [[id(50)], [], atlasCustomers, [], [id(50), id(52)], [id(50)]],
      assignmentRevoked: [],
      membershipRevoked: [[], []],
      permissionRemoved: [],
      organizationNotOperational: [[], []],
      restored: [[id(50)], atlasCustomers, [id(50)], [atlasOne, atlasTwo], [atlasTwo]],
      backends: 1,
    });
  });

  it('keeps membership lookups out of the policies of business tables', () => {
    expect(compared.previous.inspected.direct.length).toBeGreaterThan(10);
    expect(compared.candidate.inspected.direct).toEqual(['site_assignments.context_assignments_select']);
  });
});

describe.concurrent('announcement reads for every active staff member', () => {
  const compare = () => compareVersions('20261222105720', '20261222215217', true, () => Promise.resolve(null));
  let compared: Awaited<ReturnType<typeof compare>>;
  beforeAll(async () => {
    compared = await compare();
  }, 360_000);

  it('adds only the custom-role reads and changes no write outcome', () => {
    const { tables, previous, candidate } = compared;
    expectCompleteEvidence(tables, previous.matrix);
    expectWriteEvidence(previous.matrix);
    const membersDesk = 'custom role, members only';
    const fullDesk = 'custom role, every permission';
    const summaryDesk = 'custom role, cash summary only';
    const ownerAndDesk = 'owner of one gym, custom role in another';
    const expected = Object.keys(paritySettings).flatMap((setting) => [
      ...[membersDesk, fullDesk, summaryDesk, ownerAndDesk]
        .map((actor) => `${actor} / ${setting} / app.announcements / visible`),
      ...(setting === 'staff admin' ? [] : [`${summaryDesk} / ${setting} / app.announcement_sites / visible`]),
    ]);
    expect(parityDifferences(previous.matrix, candidate.matrix).sort()).toEqual(expected.sort());

    const { matrix } = candidate;
    for (const setting of Object.keys(paritySettings)) {
      for (const actor of [membersDesk, fullDesk]) {
        expect(visibleIds(matrix, actor, setting, 'app.announcements')).toEqual([id(880)]);
      }
      expect(visibleIds(matrix, ownerAndDesk, setting, 'app.announcements').sort()).toEqual([id(880), id(882)]);
      const ownSites = setting === 'staff admin' ? [] : [id(881)];
      expect(visibleIds(matrix, summaryDesk, setting, 'app.announcement_sites', 'announcement_id')).toEqual(ownSites);
      expect(visibleIds(matrix, summaryDesk, setting, 'app.announcements').sort()).toEqual([id(880), ...ownSites]);
    }
  });
});

describe.concurrent('announcement audiences for roles and people', () => {
  const compare = () => compareVersions('20261223014539', '20261223235800', true, () => Promise.resolve(null));
  let compared: Awaited<ReturnType<typeof compare>>;
  beforeAll(async () => {
    compared = await compare();
  }, 360_000);

  it('keeps the readers and the write outcomes of announcements that already exist', () => {
    const { tables, previous, candidate } = compared;
    expectCompleteEvidence(tables, previous.matrix);
    expectWriteEvidence(previous.matrix);
    expect(parityDifferences(previous.matrix, candidate.matrix)).toEqual([]);
    expect(visibleIds(candidate.matrix, 'custom role, cash summary only', 'none', 'app.announcements').sort()).toEqual([id(880), id(881)]);
    expect(visibleIds(candidate.matrix, 'custom role, members only', 'none', 'app.announcements')).toEqual([id(880)]);
  });
});
