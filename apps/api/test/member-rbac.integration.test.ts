import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { MembersController } from '../src/members/members.controller.js';
import { MembersReadService } from '../src/members/members-read.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { MembershipsController } from '../src/memberships/memberships.controller.js';
import { MembershipsReadService } from '../src/memberships/memberships-read.service.js';
import { MembershipsWriteService } from '../src/memberships/memberships-write.service.js';
import { MeController } from '../src/me/me.controller.js';
import { MeService } from '../src/me/me.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { StaffController } from '../src/staff/staff.controller.js';
import { StaffReadService } from '../src/staff/staff-read.service.js';
import { StaffWriteService } from '../src/staff/staff-write.service.js';
import {
  customerFixture,
  expectDatabaseCode,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

/**
 * GYM-90 — action-specific custom-role enforcement on all four Member routes.
 *
 * Extends the GYM-81 read canary (rbac-canary.integration.test.ts) to POST and
 * PATCH: every route declares its exact catalogue action, compatible forward
 * RLS policies back the write actions at the database, and read/write grants
 * stay independent — a read grant never authorizes a write and a write grant
 * never implies general read visibility (the SELECT policy stays keyed on
 * members.read only).
 *
 * Write-without-read boundary (decided: require the read co-grant). A role
 * holding members.create/members.update without members.read satisfies the
 * INSERT/UPDATE policies, but PostgreSQL applies the SELECT policy to UPDATE
 * row visibility and to INSERT/UPDATE ... RETURNING output, and the contracted
 * POST/PATCH responses echo the affected row. The SELECT policy stays keyed
 * on members.read only, so the API denies a write lacking the read co-grant
 * fail-closed with FORBIDDEN and persists nothing. The uWriteOnly probe
 * exercises this contract end-to-end (HTTP denial) and at the database (the
 * INSERT branch works independently of the echo).
 */
const {
  atlas,
  rif,
  suspendedOrg,
  atlasOne,
  atlasTwo,
  rifOnly,
  suspendedSite,
  atlasOwner,
  atlasManager,
} = customerFixture;

// Dedicated synthetic identities for this suite, outside the shared fixture.
const uRead = id(130);
const uCreate = id(131);
const uUpdate = id(132);
const uFull = id(133);
const uNoGrant = id(134);
const uZeroSite = id(135);
const uTarget = id(136);
const uSuspended = id(137);
const uRevoke = id(138);
const uWriteOnly = id(139);
const roleRead = id(140);
const roleCreate = id(141);
const roleUpdate = id(142);
const roleFull = id(143);
const roleNone = id(144);
const roleSuspended = id(145);
const roleWriteOnly = id(146);
const roleRevoke = id(147);
const mRead = id(150);
const mCreate = id(151);
const mUpdate = id(152);
const mFull = id(153);
const mNoGrant = id(154);
const mZeroSite = id(155);
const mTarget = id(156);
const mSuspended = id(157);
const mRevoke = id(158);
const mWriteOnly = id(159);

const memberActions = new RbacRolloutState([
  'members.read',
  'members.create',
  'members.update',
]);
/** Read-only deployment: only members.read is activated. */
const readOnlyRollout = new RbacRolloutState(['members.read']);
const disabledRollout = new RbacRolloutState();

let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;
/** Activated deployment: all three Member actions enabled. */
let app: INestApplication;
/** Read-only deployment: only members.read activated. */
let readOnlyApp: INestApplication;
/** Deployed default: nothing activated. */
let disabledApp: INestApplication;

const jwtUsers: Record<string, string> = {
  read: uRead,
  create: uCreate,
  update: uUpdate,
  full: uFull,
  noGrant: uNoGrant,
  zeroSite: uZeroSite,
  target: uTarget,
  suspended: uSuspended,
  revoke: uRevoke,
  writeOnly: uWriteOnly,
  owner: atlasOwner,
  manager: atlasManager,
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
const inactiveBody = {
  statusCode: 409,
  error: 'Conflict',
  code: 'ORGANIZATION_NOT_ACTIVE',
  message: 'Organization is not active',
};

const api = (target: INestApplication, token: string, organizationId = atlas) => ({
  get: (path: string) =>
    request(target.getHttpServer())
      .get(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
  post: (path: string) =>
    request(target.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
  patch: (path: string) =>
    request(target.getHttpServer())
      .patch(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
});

async function buildApp(rollout: RbacRolloutState): Promise<INestApplication> {
  const module = await Test.createTestingModule({
    controllers: [
      MembersController,
      MembershipsController,
      StaffController,
      MeController,
    ],
    providers: [
      SupabaseJwtGuard,
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: RbacRolloutState, useValue: rollout },
      {
        provide: MembersReadService,
        useValue: new MembersReadService(database, rollout),
      },
      {
        provide: MembersWriteService,
        useValue: new MembersWriteService(database, rollout),
      },
      {
        provide: MembershipsReadService,
        useValue: new MembershipsReadService(database),
      },
      {
        provide: MembershipsWriteService,
        useValue: new MembershipsWriteService(database),
      },
      { provide: StaffReadService, useValue: new StaffReadService(database) },
      {
        provide: StaffWriteService,
        useValue: new StaffWriteService(database),
      },
      {
        provide: MeService,
        useValue: new MeService(database, new PlatformAdminService(), rollout),
      },
    ],
  }).compile();
  const target = module.createNestApplication();
  await target.init();
  return target;
}

beforeAll(async () => {
  harness = await startCustomerPostgres();
  admin = harness.admin;
  database = harness.database;

  await admin`INSERT INTO auth.users VALUES
    (${uRead}),(${uCreate}),(${uUpdate}),(${uFull}),(${uNoGrant}),
    (${uZeroSite}),(${uTarget}),(${uSuspended}),(${uRevoke}),(${uWriteOnly})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
    (${roleRead},${atlas},'Read desk',1),
    (${roleCreate},${atlas},'Create desk',1),
    (${roleUpdate},${atlas},'Update desk',1),
    (${roleFull},${atlas},'Full desk',1),
    (${roleNone},${atlas},'No member grants',1),
    (${roleSuspended},${suspendedOrg},'Suspended desk',1),
    (${roleWriteOnly},${atlas},'Write-only desk',1),
    (${roleRevoke},${atlas},'Revocable desk',1)`;
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
    (${roleRead},'members.read'),
    (${roleCreate},'members.create'),
    (${roleCreate},'members.read'),
    (${roleUpdate},'members.update'),
    (${roleUpdate},'members.read'),
    (${roleFull},'members.read'),
    (${roleFull},'members.create'),
    (${roleFull},'members.update'),
    (${roleNone},'payments.read'),
    (${roleSuspended},'members.read'),
    (${roleSuspended},'members.create'),
    (${roleSuspended},'members.update'),
    (${roleWriteOnly},'members.create'),
    (${roleWriteOnly},'members.update'),
    (${roleRevoke},'members.read'),
    (${roleRevoke},'members.update')`;
  // Custom-role staff carry role IS NULL and a custom_role_id (the expand shape).
  // Write-only roles are denied before persistence (final rule: a write needs
  // its action grant plus the members.read co-grant). The write-only SQL probe
  // role additionally documents the database layer: without members.read the
  // contracted echo read-back cannot satisfy the SELECT policy.
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id) VALUES
    (${mRead},${atlas},${uRead},NULL,${roleRead}),
    (${mCreate},${atlas},${uCreate},NULL,${roleCreate}),
    (${mUpdate},${atlas},${uUpdate},NULL,${roleUpdate}),
    (${mFull},${atlas},${uFull},NULL,${roleFull}),
    (${mNoGrant},${atlas},${uNoGrant},NULL,${roleNone}),
    (${mZeroSite},${atlas},${uZeroSite},NULL,${roleFull}),
    (${mTarget},${atlas},${uTarget},NULL,${roleFull}),
    (${mSuspended},${suspendedOrg},${uSuspended},NULL,${roleSuspended}),
    (${mWriteOnly},${atlas},${uWriteOnly},NULL,${roleWriteOnly}),
    (${mRevoke},${atlas},${uRevoke},NULL,${roleRevoke})`;
  await admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
    (${id(160)},${atlas},${mRead},${atlasOne}),
    (${id(161)},${atlas},${mCreate},${atlasOne}),
    (${id(162)},${atlas},${mUpdate},${atlasOne}),
    (${id(163)},${atlas},${mFull},${atlasOne}),
    (${id(164)},${atlas},${mNoGrant},${atlasOne}),
    (${id(165)},${atlas},${mTarget},${atlasOne}),
    (${id(166)},${suspendedOrg},${mSuspended},${suspendedSite}),
    (${id(168)},${atlas},${mWriteOnly},${atlasOne}),
    (${id(167)},${atlas},${mRevoke},${atlasOne})`;

  app = await buildApp(memberActions);
  readOnlyApp = await buildApp(readOnlyRollout);
  disabledApp = await buildApp(disabledRollout);
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (readOnlyApp) await readOnlyApp.close();
  if (disabledApp) await disabledApp.close();
  if (harness) await harness.close();
});

describe('GYM-90 action-specific Member enforcement', () => {
  it('lets a read-only role list and read but never write', async () => {
    const list = await api(app, 'read').get('/members').expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([
      id(50),
    ]);
    await api(app, 'read').get(`/members/${id(50)}`).expect(200);

    await api(app, 'read')
      .post('/members')
      .send({ siteId: atlasOne, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'read')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    // No write leaked through: the denial left no row behind.
    const rows = await admin`SELECT count(*)::int AS count FROM app.customers
      WHERE first_name = 'Denied'`;
    expect(rows[0]?.count).toBe(0);
  });

  it('lets a create+read role create and read but never update', async () => {
    const list = await api(app, 'create').get('/members').expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([
      id(50),
    ]);

    const created = await api(app, 'create')
      .post('/members')
      .send({ siteId: atlasOne, firstName: 'Created', lastName: 'ByCustom' })
      .expect(201);
    expect(created.body).toMatchObject({
      organizationId: atlas,
      siteId: atlasOne,
      firstName: 'Created',
      lastName: 'ByCustom',
      status: 'active',
    });
    expect(typeof created.body.id).toBe('string');

    // The read grant covers the echo it just received ...
    const detail = await api(app, 'create')
      .get(`/members/${created.body.id}`)
      .expect(200);
    expect(detail.body).toMatchObject({ id: created.body.id });
    // ... but the missing update grant still denies every PATCH.
    await api(app, 'create')
      .patch(`/members/${created.body.id}`)
      .send({ firstName: 'Edited' })
      .expect(403)
      .expect(forbiddenBody);
  });

  it('lets an update-with-read role patch but never create', async () => {
    const patched = await api(app, 'update')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Updated' })
      .expect(200);
    expect(patched.body).toMatchObject({ id: id(50), firstName: 'Updated' });
    // Restore the fixture name for later tests.
    await api(app, 'owner')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Atlas' })
      .expect(200);

    await api(app, 'update')
      .post('/members')
      .send({ siteId: atlasOne, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    const rows = await admin`SELECT count(*)::int AS count FROM app.customers
      WHERE first_name = 'Denied'`;
    expect(rows[0]?.count).toBe(0);
  });

  it('lets a combined role run the full journey at assigned sites', async () => {
    const list = await api(app, 'full').get('/members').expect(200);
    expect(
      list.body.items.map((item: { id: string }) => item.id),
    ).toContain(id(50));

    const created = await api(app, 'full')
      .post('/members')
      .send({ siteId: atlasOne, firstName: 'Full', lastName: 'Journey' })
      .expect(201);
    const detail = await api(app, 'full')
      .get(`/members/${created.body.id}`)
      .expect(200);
    expect(detail.body).toMatchObject({
      id: created.body.id,
      firstName: 'Full',
    });
    const patched = await api(app, 'full')
      .patch(`/members/${created.body.id}`)
      .send({ lastName: 'Edited' })
      .expect(200);
    expect(patched.body).toMatchObject({
      id: created.body.id,
      lastName: 'Edited',
    });
  });

  it('denies every action independently when the grant is absent', async () => {
    await api(app, 'noGrant').get('/members').expect(403).expect(forbiddenBody);
    await api(app, 'noGrant')
      .get(`/members/${id(50)}`)
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'noGrant')
      .post('/members')
      .send({ siteId: atlasOne, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'noGrant')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    // No denied request persisted anything.
    const rows = await admin`SELECT count(*)::int AS count FROM app.customers
      WHERE first_name = 'Denied'`;
    expect(rows[0]?.count).toBe(0);
  });

  it('denies writes lacking the read co-grant without persisting anything', async () => {
    // uWriteOnly holds members.create + members.update but no members.read.
    // The API denies fail-closed before any write work runs.
    await api(app, 'writeOnly')
      .post('/members')
      .send({ siteId: atlasOne, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'writeOnly')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    const rows = await admin`SELECT count(*)::int AS count FROM app.customers
      WHERE first_name = 'Denied'`;
    expect(rows[0]?.count).toBe(0);
    // The fixture row is untouched.
    const current = await api(app, 'full')
      .get(`/members/${id(50)}`)
      .expect(200);
    expect(current.body.firstName).toBe('Atlas');
  });

  it('enforces tenant and site boundaries on writes', async () => {
    // Unassigned site of the same organization.
    await api(app, 'full')
      .post('/members')
      .send({ siteId: atlasTwo, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    // Site of another organization.
    await api(app, 'full')
      .post('/members')
      .send({ siteId: rifOnly, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    // Forged organization header: bound to the live membership, never trusted.
    await api(app, 'full', rif)
      .post('/members')
      .send({ siteId: rifOnly, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    // Foreign member rows: detail of another site is invisible, patch misses.
    await api(app, 'full').get(`/members/${id(51)}`).expect(404);
    await api(app, 'full')
      .patch(`/members/${id(51)}`)
      .send({ firstName: 'Denied' })
      .expect(404)
      .expect(notFoundBody);
    await api(app, 'full')
      .patch(`/members/${id(52)}`)
      .send({ firstName: 'Denied' })
      .expect(404)
      .expect(notFoundBody);
    // Explicitly naming an unassigned site on list denies; the predicate
    // degrades an unfiltered list to the assigned sites only.
    await api(app, 'full')
      .get(`/members?siteId=${atlasTwo}`)
      .expect(403)
      .expect(forbiddenBody);
    const rows = await admin`SELECT count(*)::int AS count FROM app.customers
      WHERE first_name = 'Denied'`;
    expect(rows[0]?.count).toBe(0);
  });

  it('never moves tenant or site keys through PATCH', async () => {
    const before = await api(app, 'full')
      .get(`/members/${id(50)}`)
      .expect(200);
    await api(app, 'full')
      .patch(`/members/${id(50)}`)
      // Unknown keys are rejected by the request contract (400) rather than
      // forwarded to persistence.
      .send({ firstName: 'Atlas', siteId: atlasTwo, organizationId: rif })
      .expect(400);
    const after = await api(app, 'full')
      .get(`/members/${id(50)}`)
      .expect(200);
    expect(after.body).toEqual(before.body);
  });

  it('fails a zero-site role closed on every route', async () => {
    const list = await api(app, 'zeroSite').get('/members').expect(200);
    expect(list.body.items).toEqual([]);
    await api(app, 'zeroSite')
      .get(`/members/${id(50)}`)
      .expect(404);
    await api(app, 'zeroSite')
      .post('/members')
      .send({ siteId: atlasOne, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'zeroSite')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Denied' })
      .expect(404)
      .expect(notFoundBody);
  });

  it('allows suspended-organization reads but denies its writes', async () => {
    const list = await api(app, 'suspended', suspendedOrg)
      .get('/members')
      .expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([
      id(53),
    ]);
    await api(app, 'suspended', suspendedOrg)
      .post('/members')
      .send({ siteId: suspendedSite, firstName: 'Denied', lastName: 'Denied' })
      .expect(409)
      .expect(inactiveBody);
    await api(app, 'suspended', suspendedOrg)
      .patch(`/members/${id(53)}`)
      .send({ firstName: 'Denied' })
      .expect(409)
      .expect(inactiveBody);
  });

  it('applies a site-assignment revocation to an identity whose token is unchanged', async () => {
    // The assignment exists at this point and the role grants the action.
    await api(app, 'full')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Atlas' })
      .expect(200);
    await admin`
      UPDATE app.site_assignments SET revoked_at = now()
      WHERE staff_membership_id = ${mFull} AND site_id = ${atlasOne}`;

    // The token is unchanged and still valid, but the assignment is gone: the
    // site boundary denies the write and the row is no longer visible.
    await api(app, 'full')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Denied' })
      .expect(404)
      .expect(notFoundBody);
    await api(app, 'full')
      .post('/members')
      .send({ siteId: atlasOne, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    const visible = await database.withIdentity(uFull, (tx) =>
      tx.execute(sql`SELECT id FROM app.customers`),
    );
    expect(visible).toHaveLength(0);
    const rows = await admin`SELECT count(*)::int AS count FROM app.customers
      WHERE first_name = 'Denied'`;
    expect(rows[0]?.count).toBe(0);
    // Restore the assignment for the later assertions.
    await admin`
      UPDATE app.site_assignments SET revoked_at = NULL
      WHERE staff_membership_id = ${mFull} AND site_id = ${atlasOne}`;
    await api(app, 'full').get('/members').expect(200);
  });

  it('applies a role reassignment to an identity whose token is unchanged', async () => {
    // Start on a role that grants members.update, then move the membership to
    // a role that does not.
    await api(app, 'update')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Atlas' })
      .expect(200);
    await admin`
      UPDATE app.staff_memberships SET custom_role_id = ${roleRead}
      WHERE id = ${mUpdate}`;
    // The token is unchanged: the next request resolves the new role and
    // denies the action the new role does not grant.
    await api(app, 'update')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    // The read grant of the new role still applies.
    await api(app, 'update').get('/members').expect(200);
    // Restore the original role pairing for the later assertions.
    await admin`
      UPDATE app.staff_memberships SET custom_role_id = ${roleUpdate}
      WHERE id = ${mUpdate}`;
    await api(app, 'update')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Atlas' })
      .expect(200);
    // The denied patch never reached the row.
    const unchanged = await admin`SELECT first_name FROM app.customers
      WHERE id = ${id(50)}`;
    expect(unchanged[0]?.first_name).toBe('Atlas');
  });

  it('keeps concurrent Member updates consistent under the organization lock', async () => {
    const concurrent = await Promise.allSettled([
      api(app, 'full')
        .patch(`/members/${id(50)}`)
        .send({ firstName: 'First' })
        .expect(200),
      api(app, 'full')
        .patch(`/members/${id(50)}`)
        .send({ firstName: 'Second' })
        .expect(200),
    ]);
    // Both writes are serialized by the organization mutex; neither fails and
    // the row holds exactly one of the two values.
    expect(concurrent.every((result) => result.status === 'fulfilled')).toBe(true);
    const [row] = await admin`SELECT first_name FROM app.customers WHERE id = ${id(50)}`;
    expect(['First', 'Second']).toContain(row?.first_name);
    // Exactly one write persisted per request: no partial or duplicated row.
    const count = await admin`SELECT count(*)::int AS count FROM app.customers
      WHERE id = ${id(50)}`;
    expect(count[0]?.count).toBe(1);
    await api(app, 'owner')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Atlas' })
      .expect(200);
  });

  it('keeps the 401, 403, 404 and 409 distinctions stable per action', async () => {
    // 401: no verified identity at all.
    await request(app.getHttpServer())
      .get('/members')
      .set('X-Organization-Id', atlas)
      .expect(401);
    await request(app.getHttpServer())
      .post('/members')
      .set('X-Organization-Id', atlas)
      .send({ siteId: atlasOne, firstName: 'No', lastName: 'Identity' })
      .expect(401);
    await request(app.getHttpServer())
      .patch(`/members/${id(50)}`)
      .set('X-Organization-Id', atlas)
      .send({ firstName: 'No' })
      .expect(401);

    // 403: an authenticated principal without the grant or the site.
    await api(app, 'noGrant').get('/members').expect(403).expect(forbiddenBody);
    await api(app, 'full')
      .post('/members')
      .send({ siteId: atlasTwo, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);

    // 404: an authenticated, authorized principal addressing a row it cannot
    // reach (another site) or that does not exist.
    await api(app, 'full').get(`/members/${id(51)}`).expect(404).expect(notFoundBody);
    await api(app, 'full').get(`/members/${id(999)}`).expect(404).expect(notFoundBody);

    // 409: an authorized principal writing into a suspended organization.
    await api(app, 'suspended', suspendedOrg)
      .post('/members')
      .send({ siteId: suspendedSite, firstName: 'Denied', lastName: 'Denied' })
      .expect(409)
      .expect(inactiveBody);

    // No denied request left a row behind.
    const rows = await admin`SELECT count(*)::int AS count FROM app.customers
      WHERE first_name = 'Denied'`;
    expect(rows[0]?.count).toBe(0);
  });

  it('applies a grant removal to an identity whose token is unchanged', async () => {
    await api(app, 'revoke')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Revocable' })
      .expect(200);
    await admin`
      DELETE FROM app.staff_role_permissions
      WHERE staff_role_id = ${roleRevoke} AND permission_key = 'members.update'`;
    // The token was minted before the removal and is still valid.
    await api(app, 'revoke')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    // Reads keep working: only the removed action denies.
    await api(app, 'revoke').get('/members').expect(200);
    await admin`
      INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES (${roleRevoke}, 'members.update')`;
    const restored = await api(app, 'revoke')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Atlas' })
      .expect(200);
    expect(restored.body).toMatchObject({ id: id(50), firstName: 'Atlas' });
  });

  it('revokes the membership and drops Member access on the next request', async () => {
    await api(app, 'target').get('/members').expect(200);
    const deactivation = await api(app, 'owner')
      .post(`/staff/${mTarget}/deactivate`)
      .expect(200);
    expect(deactivation.body.changed).toBe(true);

    await api(app, 'target')
      .get('/members')
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'target')
      .post('/members')
      .send({ siteId: atlasOne, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'target')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    const context = await api(app, 'target')
      .get('/v1/me/context')
      .expect(200);
    expect(context.body.organizations).toEqual([]);

    // Revocation is per membership: another custom member of the same role
    // keeps full access.
    await api(app, 'full').get('/members').expect(200);
  });

  it('denies unauthorized operations at the database even with API checks bypassed', async () => {
    // A read-only grant cannot write: the INSERT policy rejects the row.
    const insertDenied = await database
      .withIdentityWrite(uRead, (tx) =>
        tx.execute(sql`INSERT INTO app.customers
          (organization_id, site_id, first_name, last_name)
          VALUES (${atlas}, ${atlasOne}, 'Bypass', 'Denied')`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(insertDenied, '42501');
    // A write-only grant cannot read: SELECT stays keyed on members.read only.
    // uWriteOnly holds members.create + members.update but no read grant.
    const writeOnlySees = await database.withIdentity(uWriteOnly, (tx) =>
      tx.execute(sql`SELECT id FROM app.customers`),
    );
    expect(writeOnlySees).toHaveLength(0);
    // ... but its INSERT branch works independently at the SQL layer.
    await database.withIdentityWrite(uWriteOnly, (tx) =>
      tx.execute(sql`INSERT INTO app.customers
        (organization_id, site_id, first_name, last_name)
        VALUES (${atlas}, ${atlasOne}, 'Bypass', 'WriteOnly')`),
    );
    const writeOnlyRow = await admin`SELECT id, site_id FROM app.customers
      WHERE first_name = 'Bypass' AND last_name = 'WriteOnly'`;
    expect(writeOnlyRow).toHaveLength(1);
    expect(writeOnlyRow[0]).toMatchObject({ site_id: atlasOne });
    // And UPDATE visibility stays SELECT-gated: without members.read the probe
    // touches zero rows even at its assigned site. This is the recorded
    // write-without-read boundary, not a regression.
    const writeOnlyUpdate = await database.withIdentityWrite(uWriteOnly, (tx) =>
      tx.execute(sql`UPDATE app.customers SET first_name = 'Bypassed'
        WHERE id = ${id(50)} RETURNING id`),
    );
    expect(writeOnlyUpdate).toHaveLength(0);
    await admin`DELETE FROM app.customers WHERE first_name = 'Bypass' AND last_name = 'WriteOnly'`;
    // ... but the create grant inserts through its own policy branch.
    await database.withIdentityWrite(uCreate, (tx) =>
      tx.execute(sql`INSERT INTO app.customers
        (organization_id, site_id, first_name, last_name)
        VALUES (${atlas}, ${atlasOne}, 'Bypass', 'Created')`),
    );
    const created = await admin`SELECT id, site_id FROM app.customers
      WHERE first_name = 'Bypass' AND last_name = 'Created'`;
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ site_id: atlasOne });
    // An update grant modifies its assigned site through its own branch ...
    const updated = await database.withIdentityWrite(uUpdate, (tx) =>
      tx.execute(sql`UPDATE app.customers SET first_name = 'Bypassed'
        WHERE id = ${id(50)} RETURNING id`),
    );
    expect(updated).toHaveLength(1);
    await database.withIdentityWrite(uUpdate, (tx) =>
      tx.execute(sql`UPDATE app.customers SET first_name = 'Atlas'
        WHERE id = ${id(50)}`),
    );
    // ... but touches zero rows outside its assigned sites ...
    const wrongSite = await database.withIdentityWrite(uUpdate, (tx) =>
      tx.execute(sql`UPDATE app.customers SET first_name = 'Bypassed'
        WHERE id = ${id(51)} RETURNING id`),
    );
    expect(wrongSite).toHaveLength(0);
    // ... and cannot insert without the create grant.
    const updateInsert = await database
      .withIdentityWrite(uUpdate, (tx) =>
        tx.execute(sql`INSERT INTO app.customers
          (organization_id, site_id, first_name, last_name)
          VALUES (${atlas}, ${atlasOne}, 'Bypass', 'Denied')`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(updateInsert, '42501');
    // Failed writes persist nothing.
    const denied = await admin`SELECT count(*)::int AS count FROM app.customers
      WHERE first_name = 'Bypass' AND last_name = 'Denied'`;
    expect(denied[0]?.count).toBe(0);
    await admin`DELETE FROM app.customers WHERE first_name = 'Bypass'`;
  });

  it('keeps legacy Owner/Manager writes working while the rollout is activated', async () => {
    const created = await api(app, 'owner')
      .post('/members')
      .send({ siteId: atlasTwo, firstName: 'Owner', lastName: 'Created' })
      .expect(201);
    expect(created.body.siteId).toBe(atlasTwo);
    await api(app, 'manager')
      .post('/members')
      .send({ siteId: atlasOne, firstName: 'Manager', lastName: 'Created' })
      .expect(201);
    await api(app, 'manager')
      .post('/members')
      .send({ siteId: atlasTwo, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'manager')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Atlas' })
      .expect(200);
    await api(app, 'manager')
      .patch(`/members/${id(51)}`)
      .send({ firstName: 'Denied' })
      .expect(404)
      .expect(notFoundBody);
  });

  it('does not grant Membership creation from Member permissions', async () => {
    // The memberships routes declare no action permission yet (GYM-92 owns
    // them), so a combined Member role stays denied there.
    const before = await admin`SELECT count(*)::int AS count FROM app.memberships`;
    await api(app, 'full').get('/memberships').expect(403).expect(forbiddenBody);
    await api(app, 'full')
      .post('/memberships')
      .send({
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2026-11-01',
        endDate: '2026-12-01',
      })
      .expect(403)
      .expect(forbiddenBody);
    // No membership was created from a Member grant.
    const after = await admin`SELECT count(*)::int AS count FROM app.memberships`;
    expect(after[0]?.count).toBe(before[0]?.count);
  });

  it('hides stored-but-disabled write actions from context and denies them', async () => {
    // uCreate stores members.read + members.create and uUpdate stores
    // members.read + members.update, but this deployment activates only
    // members.read: context must carry the effective set, so the web offers
    // no create/edit control, and the API denies both writes.
    for (const token of ['create', 'update'] as const) {
      const context = await api(readOnlyApp, token)
        .get('/v1/me/context')
        .expect(200);
      expect(context.body.organizations).toEqual([
        expect.objectContaining({
          id: atlas,
          role: 'custom',
          customRole: expect.objectContaining({ permissions: ['members.read'] }),
        }),
      ]);
    }
    await api(readOnlyApp, 'create')
      .post('/members')
      .send({ siteId: atlasOne, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    await api(readOnlyApp, 'update')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    const rows = await admin`SELECT count(*)::int AS count FROM app.customers
      WHERE first_name = 'Denied'`;
    expect(rows[0]?.count).toBe(0);
  });

  it('surfaces activated write actions in context and authorizes them', async () => {
    // Same stored grants as above, but this deployment activates all Member
    // actions: the effective set includes the write keys and the writes
    // succeed end-to-end (read co-grant present).
    for (const [token, key] of [
      ['create', 'members.create'],
      ['update', 'members.update'],
    ] as const) {
      const context = await api(app, token).get('/v1/me/context').expect(200);
      expect(context.body.organizations).toEqual([
        expect.objectContaining({
          id: atlas,
          role: 'custom',
          customRole: expect.objectContaining({
            permissions: expect.arrayContaining(['members.read', key]),
          }),
        }),
      ]);
    }
  });

  it('keeps every Member action fail-closed in the deployed default', async () => {
    await api(disabledApp, 'full').get('/members').expect(403).expect(forbiddenBody);
    await api(disabledApp, 'full')
      .post('/members')
      .send({ siteId: atlasOne, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    await api(disabledApp, 'full')
      .patch(`/members/${id(50)}`)
      .send({ firstName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    // The disabled rollout persisted nothing and left the row untouched.
    const rows = await admin`SELECT count(*)::int AS count FROM app.customers
      WHERE first_name = 'Denied'`;
    expect(rows[0]?.count).toBe(0);
    const unchanged = await admin`SELECT first_name FROM app.customers
      WHERE id = ${id(50)}`;
    expect(unchanged[0]?.first_name).toBe('Atlas');
  });
});
