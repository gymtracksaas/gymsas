import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import { MeController } from '../src/me/me.controller.js';
import { MeService } from '../src/me/me.service.js';
import { MembersController } from '../src/members/members.controller.js';
import { MembersReadService } from '../src/members/members-read.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { RegisterAndCollectService } from '../src/members/register-and-collect.service.js';
import { MembershipPlansController } from '../src/membership-plans/membership-plans.controller.js';
import { MembershipPlansReadService } from '../src/membership-plans/membership-plans-read.service.js';
import { MembershipPlansWriteService } from '../src/membership-plans/membership-plans-write.service.js';
import { MembershipsController } from '../src/memberships/memberships.controller.js';
import { MembershipsReadService } from '../src/memberships/memberships-read.service.js';
import { MembershipsWriteService } from '../src/memberships/memberships-write.service.js';
import { MembershipPaymentService } from '../src/memberships/membership-payment.service.js';
import { CoverageBatchService } from '../src/memberships/coverage-batch.service.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { PaymentsController } from '../src/payments/financial.controller.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { StaffController } from '../src/staff/staff.controller.js';
import { StaffReadService } from '../src/staff/staff-read.service.js';
import { StaffWriteService } from '../src/staff/staff-write.service.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas, rif, suspendedOrg } = customerFixture;
let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;
let app: INestApplication;

const jwtUsers: Record<string, string> = {
  owner: id(11),
  dualManager: id(10),
  atlasManager: id(12),
  zeroSiteManager: id(13),
  platformOnly: id(14),
  revokedManager: id(15),
  suspendedOwner: id(16),
  noStaff: id(19),
};
const verifyJwt = async (token: string) => {
  const userId = jwtUsers[token];
  if (!userId) throw new Error('Invalid synthetic JWT');
  return { id: userId };
};

const forbiddenBody = {
  statusCode: 403,
  error: 'Forbidden',
  code: 'FORBIDDEN',
  message: 'Access denied',
};
const notFoundBody = {
  statusCode: 404,
  error: 'Not Found',
  code: 'NOT_FOUND',
  message: 'Resource not found',
};

const api = (token = 'owner', organizationId = atlas) => ({
  get: (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
  post: (path: string) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
});

type StaffBody = {
  id: string;
  organizationId: string;
  authUserId: string;
  role: 'owner' | 'manager';
  status: 'active' | 'deactivated';
  revokedAt: string | null;
  siteIds: string[];
  createdAt: string;
};

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  admin = harness.admin;
  database = harness.database;

  const module = await Test.createTestingModule({
    controllers: [
      StaffController,
      MembersController,
      MembershipPlansController,
      MembershipsController,
      PaymentsController,
      MeController,
    ],
    providers: [
      SupabaseJwtGuard,
      PlatformAdminService,
      { provide: DatabaseService, useValue: database },
      realCredentialGateProvider(database),
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: StaffReadService, useValue: new StaffReadService(database) },
      { provide: StaffWriteService, useValue: new StaffWriteService(database) },
      { provide: MembersReadService, useValue: new MembersReadService(database) },
      { provide: MembersWriteService, useValue: new MembersWriteService(database) },
      { provide: RegisterAndCollectService, useValue: new RegisterAndCollectService(database) },
      { provide: MembershipPlansReadService, useValue: new MembershipPlansReadService(database) },
      { provide: MembershipPlansWriteService, useValue: new MembershipPlansWriteService(database) },
      { provide: MembershipsReadService, useValue: new MembershipsReadService(database) },
      { provide: MembershipsWriteService, useValue: new MembershipsWriteService(database) },
      { provide: MembershipPaymentService, useValue: new MembershipPaymentService(database) },
      { provide: CoverageBatchService, useValue: new CoverageBatchService(database) },
      { provide: FinancialReadService, useValue: new FinancialReadService(database) },
      { provide: MeService, useValue: new MeService(new CredentialGateService(database)) },
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

describe('Owner deactivates staff through real restricted-role PostgreSQL', () => {
  it('connects through the real restricted runtime role', async () => {
    const roles = await database.db.execute(
      sql.raw('SELECT current_user, session_user'),
    );
    expect(roles[0]).toMatchObject({
      current_user: 'gymtrack_runtime',
      session_user: 'gymtrack_runtime',
    });
  });

  it('lets only the Organization Owner read the staff directory', async () => {
    const owner = await api().get('/staff').expect(200)
      .expect('Cache-Control', 'private, no-store');
    const ids = owner.body.items.map((item: StaffBody) => item.id);
    expect(ids).toContain(id(30));
    expect(ids).toContain(id(32));
    expect(ids).toContain(id(33));
    expect(ids).toContain(id(34));
    expect(ids).toContain(id(35));
    expect(ids).not.toContain(id(31)); // Rif, another organization
    expect(ids).not.toContain(id(36)); // suspended organization
    expect(ids).not.toContain(id(37)); // provisioning organization
    expect(Object.keys(owner.body.items[0]).sort()).toEqual([
      'assignmentRevision', 'authUserId', 'contactEmail', 'createdAt', 'customRoleId',
      'customRoleName', 'displayName', 'id', 'organizationId', 'revokedAt', 'role',
      'siteIds', 'status',
    ]);

    const byId = new Map<string, StaffBody>(
      owner.body.items.map((item: StaffBody) => [item.id, item]),
    );
    // Truthful existing state: an already-revoked Manager reads as deactivated.
    expect(byId.get(id(35))?.status).toBe('deactivated');
    expect(byId.get(id(35))?.revokedAt).not.toBeNull();
    // A Manager with no site assignment is visible with an empty site list.
    expect(byId.get(id(34))?.siteIds).toEqual([]);
    expect(byId.get(id(30))?.siteIds).toEqual([id(20)]);
    expect(byId.get(id(32))?.role).toBe('owner');

    // Nobody without an Owner membership in this organization sees staff.
    await api('dualManager', atlas).get('/staff').expect(403).expect(forbiddenBody);
    await api('zeroSiteManager', atlas).get('/staff').expect(403);
    await api('platformOnly', atlas).get('/staff').expect(403);
    await api('revokedManager', atlas).get('/staff').expect(403);
    await api('noStaff', atlas).get('/staff').expect(403);
    await api('dualManager', atlas)
      .post('/staff/' + id(33) + '/deactivate').expect(403).expect(forbiddenBody);
    await api('platformOnly', atlas)
      .post('/staff/' + id(33) + '/deactivate').expect(403);
  });

  it('scopes staff detail to the selected tenant and validates input', async () => {
    const detail = await api().get('/staff/' + id(34)).expect(200);
    expect(detail.body).toMatchObject({
      id: id(34),
      organizationId: atlas,
      authUserId: id(13),
      role: 'manager',
      status: 'active',
      revokedAt: null,
      siteIds: [],
    });
    // Guessed ids from another organization or unknown ids are indistinguishable.
    const foreign = await api().get('/staff/' + id(31)).expect(404);
    const absent = await api().get('/staff/' + id(999)).expect(404);
    expect(foreign.body).toEqual(absent.body);
    expect(foreign.body).toEqual(notFoundBody);

    await api().get('/staff/not-a-uuid').expect(400);
    await api().get('/staff?limit=0').expect(400);
    await api().get('/staff?limit=101').expect(400);
    await api().get('/staff?offset=-1').expect(400);
    await api().get('/staff?unknown=1').expect(400);
    await request(app.getHttpServer()).get('/staff')
      .set('Authorization', 'Bearer owner').expect(400);
    await request(app.getHttpServer()).get('/staff')
      .set('X-Organization-Id', atlas).expect(401);
  });

  it('refuses a cross-tenant or unknown organization header before touching staff', async () => {
    // The organization is resolved against the caller's live memberships, never
    // trusted from the header. The Atlas Owner has no membership in Rif, so
    // another tenant's id and a well-formed but unknown id both fail closed with
    // the same 403 and neither reads nor revokes anything.
    await api('owner', rif).get('/staff').expect(403).expect(forbiddenBody);
    await api('owner', id(999)).get('/staff').expect(403).expect(forbiddenBody);
    await api('owner', rif)
      .post('/staff/' + id(31) + '/deactivate').expect(403).expect(forbiddenBody);
    await api('owner', id(999))
      .post('/staff/' + id(31) + '/deactivate').expect(403).expect(forbiddenBody);

    // Neither the Rif membership nor the Rif-only audit trail changed.
    const rifMembership = await admin`
      SELECT revoked_at FROM app.staff_memberships WHERE id = ${id(31)}`;
    expect(rifMembership[0]?.revoked_at).toBeNull();
    const audit = await admin`
      SELECT count(*)::int AS count FROM private.audit_events
      WHERE resource_id = ${id(31)}`;
    expect(audit[0]?.count).toBe(0);
  });

  it('deactivates an own-organization Manager, audits once, and repeats safely', async () => {
    const auditsBefore = await admin`
      SELECT count(*)::int AS count FROM private.audit_events WHERE organization_id = ${atlas}`;

    const first = await api().post('/staff/' + id(33) + '/deactivate').expect(200)
      .expect('Cache-Control', 'private, no-store');
    expect(first.body.changed).toBe(true);
    const deactivated: StaffBody = first.body.staff;
    expect(deactivated).toMatchObject({
      id: id(33),
      organizationId: atlas,
      authUserId: id(12),
      role: 'manager',
      status: 'deactivated',
    });
    expect(deactivated.revokedAt).not.toBeNull();
    expect(Number.isFinite(Date.parse(deactivated.revokedAt ?? ''))).toBe(true);

    const audits = await admin`
      SELECT actor_auth_user_id, event_type, resource_type, resource_id, metadata
      FROM private.audit_events WHERE resource_id = ${id(33)}`;
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_auth_user_id: id(11),
      event_type: 'staff_membership.deactivated',
      resource_type: 'staff_membership',
      metadata: { role: 'manager' },
    });
    const auditsAfter = await admin`
      SELECT count(*)::int AS count FROM private.audit_events WHERE organization_id = ${atlas}`;
    expect(auditsAfter[0]?.count).toBe(auditsBefore[0].count + 1);

    // Repeat deactivation: same observable outcome, no second audit row.
    const second = await api().post('/staff/' + id(33) + '/deactivate').expect(200);
    expect(second.body.changed).toBe(false);
    expect(second.body.staff.revokedAt).toBe(deactivated.revokedAt);
    const auditsAfterRepeat = await admin`
      SELECT count(*)::int AS count FROM private.audit_events WHERE resource_id = ${id(33)}`;
    expect(auditsAfterRepeat[0]?.count).toBe(1);
  });

  it('refuses the protected Owner, other organizations, and no reactivation route', async () => {
    // Self / sole protected Owner (Q12/Q13): refused, and the Owner row is intact.
    await api().post('/staff/' + id(32) + '/deactivate').expect(403).expect(forbiddenBody);
    const ownerRow = await admin`
      SELECT revoked_at FROM app.staff_memberships WHERE id = ${id(32)}`;
    expect(ownerRow[0]?.revoked_at).toBeNull();

    await api().post('/staff/' + id(31) + '/deactivate').expect(404).expect(notFoundBody);
    await api().post('/staff/' + id(36) + '/deactivate').expect(404);
    await api().post('/staff/' + id(999) + '/deactivate').expect(404);

    // Reactivation is not approved (Q14) and has no route.
    await api().post('/staff/' + id(33) + '/reactivate').expect(404);
  });

  it('denies a still-valid token on the next protected request after deactivation', async () => {
    // The token was minted before deactivation and stays cryptographically valid.
    await api('atlasManager', atlas).get('/members').expect(403).expect(forbiddenBody);
    await api('atlasManager', atlas).get('/membership-plans').expect(403);
    await api('atlasManager', atlas).get('/memberships').expect(403);
    await api('atlasManager', atlas).get('/payments').expect(403);
    await api('atlasManager', atlas).get('/staff').expect(403);

    // Next login: the revoked organization is gone from the live context.
    const context = await api('atlasManager', atlas).get('/v1/me/context').expect(200);
    expect(context.body.organizations).toEqual([]);
  });

  it('keeps a second organization membership active for the same person', async () => {
    const before = await admin`
      SELECT revoked_at FROM app.staff_memberships WHERE id = ${id(31)}`;
    expect(before[0]?.revoked_at).toBeNull();

    await api().post('/staff/' + id(30) + '/deactivate').expect(200);

    const rifMembership = await admin`
      SELECT revoked_at FROM app.staff_memberships WHERE id = ${id(31)}`;
    expect(rifMembership[0]?.revoked_at).toBeNull();

    // Their Rif access is untouched.
    const rifMembers = await api('dualManager', rif).get('/members').expect(200);
    expect(rifMembers.body.items.map((item: { id: string }) => item.id))
      .toContain(id(52));
    // Their Atlas access is gone.
    await api('dualManager', atlas).get('/members').expect(403);
    const audit = await admin`
      SELECT count(*)::int AS count FROM private.audit_events WHERE resource_id = ${id(30)}`;
    expect(audit[0]?.count).toBe(1);
  });

  it('preserves historic business records, site assignments and never clears revoked_at', async () => {
    const counts = async () => {
      const [members, plans, memberships, assignments, sites] = await Promise.all([
        admin`SELECT count(*)::int AS count FROM app.customers`,
        admin`SELECT count(*)::int AS count FROM app.membership_plans`,
        admin`SELECT count(*)::int AS count FROM app.memberships`,
        admin`SELECT count(*)::int AS count FROM app.site_assignments`,
        admin`SELECT count(*)::int AS count FROM app.sites`,
      ]);
      return {
        members: members[0]?.count,
        plans: plans[0]?.count,
        memberships: memberships[0]?.count,
        assignments: assignments[0]?.count,
        sites: sites[0]?.count,
      };
    };
    const before = await counts();
    await api().post('/staff/' + id(34) + '/deactivate').expect(200);
    expect(await counts()).toEqual(before);
    // The deactivated Manager's historical site assignment is retained.
    const assignment = await admin`
      SELECT revoked_at FROM app.site_assignments WHERE id = ${id(40)}`;
    expect(assignment).toHaveLength(1);

    // No runtime path clears revoked_at: the RLS UPDATE policy admits only the
    // transition NULL -> NOT NULL for a Manager.
    const cleared = await database.withIdentityWrite(id(11), async (tx) => {
      await tx.execute(
        sql`SELECT set_config('gymtrack.staff_admin_organization_id', ${atlas}, true)`,
      );
      return tx.execute(sql`
        UPDATE app.staff_memberships SET revoked_at = NULL
        WHERE id = ${id(34)} RETURNING id`);
    });
    expect(cleared).toHaveLength(0);
    const stillRevoked = await admin`
      SELECT revoked_at FROM app.staff_memberships WHERE id = ${id(34)}`;
    expect(stillRevoked[0]?.revoked_at).not.toBeNull();

    // A concurrent role-shaped write cannot re-enable the account either.
    await admin`UPDATE app.staff_memberships SET role = 'manager' WHERE id = ${id(34)}`;
    const afterRoleEdit = await admin`
      SELECT revoked_at FROM app.staff_memberships WHERE id = ${id(34)}`;
    expect(afterRoleEdit[0]?.revoked_at).not.toBeNull();
    await api('zeroSiteManager', atlas).get('/members').expect(403);
  });

  it('reports a suspended organization as a distinguishable conflict, not a silent no-op', async () => {
    const readable = await api('suspendedOwner', suspendedOrg).get('/staff').expect(200);
    expect(readable.body.items.map((item: StaffBody) => item.id))
      .toContain(id(36));
    const response = await api('suspendedOwner', suspendedOrg)
      .post('/staff/' + id(36) + '/deactivate').expect(409);
    expect(response.body.code).toBe('ORGANIZATION_NOT_ACTIVE');
  });
});

/** Sentinel: roll a probe transaction back so no probe mutates fixture state. */
class ProbeRollback extends Error {}

/** Minimal shape of the postgres.js transaction tag the probes use. */
type ProbeSql = <T extends Record<string, unknown> = Record<string, unknown>>(
  strings: TemplateStringsArray,
  ...values: readonly unknown[]
) => Promise<T[]>;

/**
 * Run one statement as the real restricted runtime role inside a transaction
 * whose identity and staff-admin scope are supplied by hand, then roll back.
 */
async function staffScopeProbe<T>(
  actorAuthUserId: string,
  scopeOrganizationId: string,
  run: (tx: ProbeSql) => Promise<T>,
): Promise<T> {
  let value!: T;
  await admin
    .begin(async (tx) => {
      await tx`SET LOCAL ROLE gymtrack_runtime`;
      await tx`SELECT set_config('gymtrack.auth_user_id', ${actorAuthUserId}, true)`;
      await tx`SELECT set_config('gymtrack.staff_admin_organization_id', ${scopeOrganizationId}, true)`;
      value = await run(tx as unknown as ProbeSql);
      throw new ProbeRollback();
    })
    .catch((error: unknown) => {
      if (!(error instanceof ProbeRollback)) throw error;
    });
  return value;
}

/**
 * Independent challenge of the RLS design for the Owner staff directory
 * (GYM-85 review, mandatory checks 2 and 3).
 *
 * `owner_staff_directory_select` and `owner_staff_deactivate_update` authorize
 * purely on the transaction-local `gymtrack.staff_admin_organization_id` plus a
 * non-empty `gymtrack.auth_user_id`. They do not themselves verify that the
 * caller is an Owner, and the scope is never cross-checked against the actor's
 * own membership. These tests bind a NON-Owner (Manager) identity and set the
 * staff-admin setting by hand to pin exactly what the database does and does
 * not enforce. Every probe runs inside a rolled-back transaction as the real
 * restricted `gymtrack_runtime` role, so the evidence never leaves fixture
 * state changed.
 *
 * What the application is responsible for: only `bindStaffAdminScope` writes
 * that setting, and it refuses any scope that `withCustomerRead` /
 * `withCustomerWrite` did not already resolve as a live Owner. No request path
 * lets a Manager set it, so the gap below is a defence-in-depth limit, not a
 * live cross-tenant bypass. It must not be "repaired" with a self-referencing
 * policy (see the recursion probe) or with a `SECURITY DEFINER` helper.
 */
describe('RLS boundary of the transaction-local staff-admin scope', () => {
  it('lets a Manager identity read and revoke inside any hand-set organization', async () => {
    // A dedicated Atlas Manager that no other test touches or asserts on.
    await admin`INSERT INTO auth.users VALUES (${id(18)})`;
    await admin`INSERT INTO app.staff_memberships
      (id,organization_id,auth_user_id,role,revoked_at)
      VALUES (${id(38)},${atlas},${id(18)},'manager',NULL)`;

    // (a) Directory read as a Manager: the whole organization is returned,
    // including the protected Owner row the API never exposes to a Manager.
    const visible = await staffScopeProbe(id(12), atlas, (tx) =>
      tx<{ id: string }>`SELECT id FROM app.staff_memberships ORDER BY id`);
    expect(visible.map((row) => row.id)).toContain(id(32)); // Atlas Owner
    expect(visible.map((row) => row.id)).toContain(id(38)); // the Manager itself

    // (b) The same Manager revokes an unrelated Manager of the same organization.
    const revoked = await staffScopeProbe(id(12), atlas, (tx) =>
      tx<{ id: string }>`UPDATE app.staff_memberships SET revoked_at = now()
        WHERE id = ${id(38)} RETURNING id`);
    expect(revoked.map((row) => row.id)).toEqual([id(38)]);
    const rolledBack = await admin`
      SELECT revoked_at FROM app.staff_memberships WHERE id = ${id(38)}`;
    expect(rolledBack[0]?.revoked_at).toBeNull();

    // (c) The setting is never cross-checked against the actor's own
    // membership: an Atlas-only Manager with the scope pointed at Rif reads
    // Rif's staff directory.
    const foreign = await staffScopeProbe(id(12), rif, (tx) =>
      tx<{ id: string }>`SELECT id FROM app.staff_memberships ORDER BY id`);
    expect(foreign.map((row) => row.id)).toContain(id(31)); // Rif membership
  });

  it('still holds tenant, protected-Owner and one-way guards', async () => {
    // The guards the policies DO enforce, probed the same way.
    const crossOrganization = await staffScopeProbe(id(12), atlas, (tx) =>
      tx<{ id: string }>`UPDATE app.staff_memberships SET revoked_at = now()
        WHERE id = ${id(31)} RETURNING id`);
    expect(crossOrganization).toHaveLength(0);
    // Protected Owner target: `role = 'manager'` in USING.
    const protectedOwner = await staffScopeProbe(id(12), atlas, (tx) =>
      tx<{ id: string }>`UPDATE app.staff_memberships SET revoked_at = now()
        WHERE id = ${id(32)} RETURNING id`);
    expect(protectedOwner).toHaveLength(0);
    // One-way: an already-revoked Manager is not reachable again.
    const cleared = await staffScopeProbe(id(12), atlas, (tx) =>
      tx<{ id: string }>`UPDATE app.staff_memberships SET revoked_at = NULL
        WHERE id = ${id(35)} RETURNING id`);
    expect(cleared).toHaveLength(0);
  });

  it('keeps the staff-admin scope transaction-local', async () => {
    await api().get('/staff').expect(200);
    const [state] = await database.db.execute(sql`
      SELECT NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '') AS scope,
             NULLIF(current_setting('gymtrack.auth_user_id', true), '') AS actor`);
    expect(state).toEqual({ scope: null, actor: null });
  });

  it('clears the staff-admin scope on rollback as well as on commit', async () => {
    // The setting is transaction-local (`set_config(..., true)`), so a rolled
    // back transaction must not leave it bound on the pooled connection either.
    // The probe is visible inside the transaction and gone on the same session
    // after it aborts with ProbeRollback.
    const inside = await staffScopeProbe(id(12), atlas, async (tx) => {
      const [state] = await tx<{ scope: string | null }>`
        SELECT NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '') AS scope`;
      return state.scope;
    });
    expect(inside).toBe(atlas);
    const [after] = await admin`
      SELECT NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '') AS scope,
             NULLIF(current_setting('gymtrack.auth_user_id', true), '') AS actor`;
    expect(after).toEqual({ scope: null, actor: null });
  });

  it('cannot prove Owner-ness with a self-referencing staff_memberships policy', async () => {
    // The reviewed migration's stated rationale: a policy on
    // app.staff_memberships that subqueries app.staff_memberships is rejected by
    // PostgreSQL, so the database cannot re-derive Owner-ness itself.
    await expect(
      admin.begin(async (tx) => {
        await tx`CREATE POLICY __gym85_self_reference_probe ON app.staff_memberships
          FOR SELECT TO gymtrack_runtime
          USING (EXISTS (SELECT 1 FROM app.staff_memberships owner_row
            WHERE owner_row.organization_id = staff_memberships.organization_id
              AND owner_row.auth_user_id =
                NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
              AND owner_row.role = 'owner'
              AND owner_row.revoked_at IS NULL))`;
        await tx`SET LOCAL ROLE gymtrack_runtime`;
        await tx`SELECT set_config('gymtrack.auth_user_id', ${id(11)}, true)`;
        await tx`SELECT id FROM app.staff_memberships LIMIT 1`;
        throw new ProbeRollback();
      }),
    ).rejects.toThrow(/infinite recursion detected in policy/);
  });
});


