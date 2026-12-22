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
import { applyCustomerMigrations } from './support/isolated-customer-db.js';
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

describe('RLS settings wrapped in initplans', () => {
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

describe('platform admin policy helper', () => {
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
    expect(visibleIds(matrix, 'platform admin', 'directory, valid', 'app.staff_memberships').sort()).toEqual([id(32), id(36)]);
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
