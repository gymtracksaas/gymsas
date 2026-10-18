import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { MeController } from '../src/me/me.controller.js';
import { MeService } from '../src/me/me.service.js';
import { MembersController } from '../src/members/members.controller.js';
import { MembersReadService } from '../src/members/members-read.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { MembershipPlansController } from '../src/membership-plans/membership-plans.controller.js';
import { MembershipPlansReadService } from '../src/membership-plans/membership-plans-read.service.js';
import { MembershipPlansWriteService } from '../src/membership-plans/membership-plans-write.service.js';
import { MembershipsController } from '../src/memberships/memberships.controller.js';
import { MembershipsReadService } from '../src/memberships/memberships-read.service.js';
import { MembershipsWriteService } from '../src/memberships/memberships-write.service.js';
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
  harness = await startCustomerPostgres();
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
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: StaffReadService, useValue: new StaffReadService(database) },
      { provide: StaffWriteService, useValue: new StaffWriteService(database) },
      { provide: MembersReadService, useValue: new MembersReadService(database) },
      { provide: MembersWriteService, useValue: new MembersWriteService(database) },
      { provide: MembershipPlansReadService, useValue: new MembershipPlansReadService(database) },
      { provide: MembershipPlansWriteService, useValue: new MembershipPlansWriteService(database) },
      { provide: MembershipsReadService, useValue: new MembershipsReadService(database) },
      { provide: MembershipsWriteService, useValue: new MembershipsWriteService(database) },
      { provide: FinancialReadService, useValue: new FinancialReadService(database) },
      { provide: MeService, useValue: new MeService(database, new PlatformAdminService()) },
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
      'authUserId', 'createdAt', 'id', 'organizationId', 'revokedAt', 'role',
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
