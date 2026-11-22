import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { DatabaseService } from '../src/database/database.service.js';
import {
  customerFixture,
  expectDatabaseCode,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import {
  buildRbacTestApp,
  forbiddenBody,
  inactiveBody,
  memberApi,
  notFoundBody,
} from './support/member-rbac-support.js';

/**
 * GYM-92 — action-specific custom-role enforcement on the four Membership
 * routes.
 *
 * `GET /memberships`, `GET /memberships/:membershipId`, `POST /memberships` and
 * `PATCH /memberships/:membershipId` declare their exact catalogue action and
 * are backed by a compatible forward RLS branch
 * (20261019200000_membership_permissions.sql) that admits a live custom
 * membership holding that exact grant at its assigned sites.
 *
 * Co-grants, in the order the API applies them:
 *  - `memberships.read` alongside every write: the contracted POST/PATCH echo
 *    reads the affected row back through the SELECT policy, which stays keyed
 *    on `memberships.read` only (a write grant never implies general read);
 *  - `members.read` and `plans.read` on creation: the route reads the Member
 *    and the Plan it references, and those keys belong to their own resources;
 *  - `plans.read` on an update that names a plan: the plan read is
 *    conditional, so the co-grant is asserted where the read happens.
 *
 * Financial protection: `app.membership_periods` is readable today only by
 * legacy Owner and Manager staff, so a custom role cannot observe a
 * membership's billing coverage. An agreement correction (plan or dates) is
 * therefore refused for a custom role instead of being resolved from an
 * RLS-filtered empty period read, and the database trigger still rejects the
 * change on its own.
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
const uRead = id(210);
const uCreate = id(211);
const uUpdate = id(212);
const uFull = id(213);
const uNoGrant = id(214);
const uZeroSite = id(215);
const uLookup = id(216);
const uPlanLess = id(217);
const uRevoke = id(218);
const uSuspended = id(219);
const uTarget = id(220);
const uWriteOnly = id(221);
const roleRead = id(230);
const roleCreate = id(231);
const roleUpdate = id(232);
const roleFull = id(233);
const roleNone = id(234);
const roleLookup = id(235);
const rolePlanLess = id(236);
const roleRevoke = id(237);
const roleSuspended = id(238);
const roleWriteOnly = id(239);
const mRead = id(240);
const mCreate = id(241);
const mUpdate = id(242);
const mFull = id(243);
const mNoGrant = id(244);
const mZeroSite = id(245);
const mLookup = id(246);
const mPlanLess = id(247);
const mRevoke = id(248);
const mSuspended = id(249);
const mTarget = id(250);
const mWriteOnly = id(251);

/** The deployed activation: every action this slice binds, plus the reads it needs. */
const membershipActions = new RbacRolloutState([
  'memberships.read',
  'memberships.create',
  'memberships.update',
  'members.read',
  'plans.read',
]);
/** Cross-domain rollout disabled: the Membership actions alone are activated. */
const membershipOnlyActions = new RbacRolloutState([
  'memberships.read',
  'memberships.create',
  'memberships.update',
]);
/** The deployed default: nothing activated. */
const disabledRollout = new RbacRolloutState();
/** The Membership read plus the Member read. */
const membershipReadMemberActions = new RbacRolloutState(['memberships.read', 'members.read']);
/** The Membership read plus the Plan read. */
const membershipReadPlanActions = new RbacRolloutState(['memberships.read', 'plans.read']);
/** The Membership read plus both optional relation reads. */
const membershipReadBothActions = new RbacRolloutState([
  'memberships.read',
  'members.read',
  'plans.read',
]);

let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;
/** Activated deployment: the Membership actions and their read co-grants. */
let app: INestApplication;
/** Cross-domain rollout disabled. */
let membershipOnlyApp: INestApplication;
/** Deployed default: nothing activated. */
let disabledApp: INestApplication;
/** The Membership read plus the Member read. */
let membershipReadMemberApp: INestApplication;
/** The Membership read plus the Plan read. */
let membershipReadPlanApp: INestApplication;
/** The Membership read plus both optional relation reads. */
let membershipReadBothApp: INestApplication;

const jwtUsers: Record<string, string> = {
  read: uRead,
  create: uCreate,
  update: uUpdate,
  full: uFull,
  noGrant: uNoGrant,
  zeroSite: uZeroSite,
  lookup: uLookup,
  planLess: uPlanLess,
  revoke: uRevoke,
  suspended: uSuspended,
  target: uTarget,
  writeOnly: uWriteOnly,
  owner: atlasOwner,
  manager: atlasManager,
};
const verifyJwt = async (token: string) => {
  const userId = jwtUsers[token];
  if (!userId) throw new Error('Invalid synthetic JWT');
  return { id: userId };
};

const api = memberApi;

type AdminClient = CustomerPostgresHarness['admin'];

async function countMemberships(adminClient: AdminClient): Promise<number> {
  const rows = await adminClient`SELECT count(*)::int AS count FROM app.memberships`;
  return Number(rows[0]?.count ?? 0);
}

async function storedEndDate(
  adminClient: AdminClient,
  membershipId: string,
): Promise<string | undefined> {
  const rows = await adminClient`SELECT end_date::text AS end_date
    FROM app.memberships WHERE id = ${membershipId}`;
  return rows[0]?.end_date as string | undefined;
}

/**
 * Coverage for the fixture membership, so the financial guard has something
 * real to protect. The period matches the agreement the trigger captured.
 * Calling it twice must not create a second, overlapping coverage.
 */
async function seedCoverage(adminClient: AdminClient): Promise<void> {
  const existing = await adminClient`SELECT id FROM app.membership_periods
    WHERE organization_id = ${atlas} AND membership_id = ${id(70)}`;
  if (existing.length > 0) return;
  await adminClient`INSERT INTO app.membership_periods (
    organization_id, site_id, customer_id, membership_id,
    starts_on, ends_on_exclusive, due_date, price_minor, status
  ) VALUES (
    ${atlas}, ${atlasOne}, ${id(50)}, ${id(70)},
    '2026-10-01', '2026-11-01', '2026-10-01', 25000, 'expected'
  )`;
}

beforeAll(async () => {
  harness = await startCustomerPostgres();
  admin = harness.admin;
  database = harness.database;

  await admin`INSERT INTO auth.users VALUES
    (${uRead}),(${uCreate}),(${uUpdate}),(${uFull}),(${uNoGrant}),
    (${uZeroSite}),(${uLookup}),(${uPlanLess}),(${uRevoke}),(${uSuspended}),
    (${uTarget}),(${uWriteOnly})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
    (${roleRead},${atlas},'Membership reader',1),
    (${roleCreate},${atlas},'Membership creator',1),
    (${roleUpdate},${atlas},'Membership updater',1),
    (${roleFull},${atlas},'Membership desk',1),
    (${roleNone},${atlas},'No membership grants',1),
    (${roleLookup},${atlas},'Membership lookup only',1),
    (${rolePlanLess},${atlas},'Membership updater without plans',1),
    (${roleRevoke},${atlas},'Revocable membership desk',1),
    (${roleSuspended},${suspendedOrg},'Suspended membership desk',1),
    (${roleWriteOnly},${atlas},'Membership write only',1)`;
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
    (${roleRead},'memberships.read'),
    (${roleCreate},'memberships.create'),
    (${roleCreate},'memberships.read'),
    (${roleCreate},'members.read'),
    (${roleCreate},'plans.read'),
    (${roleUpdate},'memberships.update'),
    (${roleUpdate},'memberships.read'),
    (${roleUpdate},'plans.read'),
    (${roleFull},'memberships.read'),
    (${roleFull},'memberships.create'),
    (${roleFull},'memberships.update'),
    (${roleFull},'members.read'),
    (${roleFull},'plans.read'),
    (${roleNone},'payments.read'),
    (${roleLookup},'memberships.read'),
    (${rolePlanLess},'memberships.read'),
    (${rolePlanLess},'memberships.update'),
    (${roleRevoke},'memberships.read'),
    (${roleRevoke},'memberships.update'),
    (${roleSuspended},'memberships.read'),
    (${roleSuspended},'memberships.create'),
    (${roleSuspended},'memberships.update'),
    (${roleWriteOnly},'memberships.create'),
    (${roleWriteOnly},'memberships.update')`;
  // Custom-role staff carry role IS NULL and a custom_role_id (the expand
  // shape). The zero-site membership holds no site assignment at all.
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id) VALUES
    (${mRead},${atlas},${uRead},NULL,${roleRead}),
    (${mCreate},${atlas},${uCreate},NULL,${roleCreate}),
    (${mUpdate},${atlas},${uUpdate},NULL,${roleUpdate}),
    (${mFull},${atlas},${uFull},NULL,${roleFull}),
    (${mNoGrant},${atlas},${uNoGrant},NULL,${roleNone}),
    (${mZeroSite},${atlas},${uZeroSite},NULL,${roleFull}),
    (${mLookup},${atlas},${uLookup},NULL,${roleLookup}),
    (${mPlanLess},${atlas},${uPlanLess},NULL,${rolePlanLess}),
    (${mRevoke},${atlas},${uRevoke},NULL,${roleRevoke}),
    (${mSuspended},${suspendedOrg},${uSuspended},NULL,${roleSuspended}),
    (${mTarget},${atlas},${uTarget},NULL,${roleFull}),
    (${mWriteOnly},${atlas},${uWriteOnly},NULL,${roleWriteOnly})`;
  await admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
    (${id(260)},${atlas},${mRead},${atlasOne}),
    (${id(261)},${atlas},${mCreate},${atlasOne}),
    (${id(262)},${atlas},${mUpdate},${atlasOne}),
    (${id(263)},${atlas},${mFull},${atlasOne}),
    (${id(264)},${atlas},${mNoGrant},${atlasOne}),
    (${id(265)},${atlas},${mLookup},${atlasOne}),
    (${id(266)},${atlas},${mPlanLess},${atlasOne}),
    (${id(267)},${atlas},${mRevoke},${atlasOne}),
    (${id(268)},${suspendedOrg},${mSuspended},${suspendedSite}),
    (${id(269)},${atlas},${mTarget},${atlasOne}),
    (${id(270)},${atlas},${mWriteOnly},${atlasOne})`;

  app = await buildRbacTestApp({ database, rollout: membershipActions, verifyJwt });
  membershipOnlyApp = await buildRbacTestApp({
    database,
    rollout: membershipOnlyActions,
    verifyJwt,
  });
  disabledApp = await buildRbacTestApp({ database, rollout: disabledRollout, verifyJwt });
  membershipReadMemberApp = await buildRbacTestApp({
    database,
    rollout: membershipReadMemberActions,
    verifyJwt,
  });
  membershipReadPlanApp = await buildRbacTestApp({
    database,
    rollout: membershipReadPlanActions,
    verifyJwt,
  });
  membershipReadBothApp = await buildRbacTestApp({
    database,
    rollout: membershipReadBothActions,
    verifyJwt,
  });
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (membershipOnlyApp) await membershipOnlyApp.close();
  if (disabledApp) await disabledApp.close();
  if (membershipReadMemberApp) await membershipReadMemberApp.close();
  if (membershipReadPlanApp) await membershipReadPlanApp.close();
  if (membershipReadBothApp) await membershipReadBothApp.close();
  if (harness) await harness.close();
});

describe('GYM-92 action-specific Membership enforcement', () => {
  it('lets a read-only role list and read but never write', async () => {
    const before = await countMemberships(admin);
    const list = await api(app, 'read').get('/memberships').expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([
      id(70),
    ]);
    const detail = await api(app, 'read').get(`/memberships/${id(70)}`).expect(200);
    expect(detail.body).toMatchObject({ id: id(70), siteId: atlasOne });

    const created = await api(app, 'read')
      .post('/memberships')
      .send({
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2027-01-01',
        endDate: '2027-01-31',
      })
      .expect(403);
    expect(created.body).toEqual(forbiddenBody);
    const patched = await api(app, 'read')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'suspended' })
      .expect(403);
    expect(patched.body).toEqual(forbiddenBody);
    // No write leaked through: the denial left no row behind.
    expect(await countMemberships(admin)).toBe(before);
    const stored = await admin`SELECT status FROM app.memberships WHERE id = ${id(70)}`;
    expect(stored[0]?.status).toBe('active');
  });

  it('lets a create role create and read but never update', async () => {
    const before = await countMemberships(admin);
    const created = await api(app, 'create')
      .post('/memberships')
      .send({
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2027-02-01',
        endDate: '2027-02-28',
      })
      .expect(201);
    expect(created.body).toMatchObject({
      organizationId: atlas,
      siteId: atlasOne,
      memberId: id(50),
      planId: id(60),
      startDate: '2027-02-01',
      endDate: '2027-02-28',
      status: 'active',
    });
    expect(typeof created.body.id).toBe('string');
    expect(await countMemberships(admin)).toBe(before + 1);

    // The read grant covers the echo it just received ...
    const detail = await api(app, 'create')
      .get(`/memberships/${created.body.id}`)
      .expect(200);
    expect(detail.body).toMatchObject({ id: created.body.id });
    // ... but the missing update grant still denies every PATCH.
    const patched = await api(app, 'create')
      .patch(`/memberships/${created.body.id}`)
      .send({ status: 'suspended' })
      .expect(403);
    expect(patched.body).toEqual(forbiddenBody);
    const stored = await admin`SELECT status FROM app.memberships WHERE id = ${created.body.id}`;
    expect(stored[0]?.status).toBe('active');
  });

  it('lets an update role patch the recorded status but never create', async () => {
    const patched = await api(app, 'update')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'suspended' })
      .expect(200);
    expect(patched.body).toMatchObject({ id: id(70), status: 'suspended' });
    // Restore the fixture status for the later assertions.
    await api(app, 'owner')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'active' })
      .expect(200);

    const before = await countMemberships(admin);
    const created = await api(app, 'update')
      .post('/memberships')
      .send({
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2027-03-01',
        endDate: '2027-03-31',
      })
      .expect(403);
    expect(created.body).toEqual(forbiddenBody);
    expect(await countMemberships(admin)).toBe(before);
  });

  it('lets a combined role run the full journey at assigned sites', async () => {
    const list = await api(app, 'full').get('/memberships').expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toContain(id(70));

    const created = await api(app, 'full')
      .post('/memberships')
      .send({
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2027-04-01',
        endDate: '2027-04-30',
      })
      .expect(201);
    expect(created.body).toMatchObject({ siteId: atlasOne, memberId: id(50) });
    const detail = await api(app, 'full')
      .get(`/memberships/${created.body.id}`)
      .expect(200);
    expect(detail.body).toMatchObject({ id: created.body.id });
    const patched = await api(app, 'full')
      .patch(`/memberships/${created.body.id}`)
      .send({ status: 'suspended' })
      .expect(200);
    expect(patched.body).toMatchObject({ id: created.body.id, status: 'suspended' });
  });

  it('denies every action independently when the grant is absent', async () => {
    const before = await countMemberships(admin);
    const list = await api(app, 'noGrant').get('/memberships').expect(403);
    expect(list.body).toEqual(forbiddenBody);
    const detail = await api(app, 'noGrant')
      .get(`/memberships/${id(70)}`)
      .expect(403);
    expect(detail.body).toEqual(forbiddenBody);
    const created = await api(app, 'noGrant')
      .post('/memberships')
      .send({
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2027-05-01',
        endDate: '2027-05-31',
      })
      .expect(403);
    expect(created.body).toEqual(forbiddenBody);
    const patched = await api(app, 'noGrant')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'suspended' })
      .expect(403);
    expect(patched.body).toEqual(forbiddenBody);
    // No denied request persisted anything.
    expect(await countMemberships(admin)).toBe(before);
    const stored = await admin`SELECT status FROM app.memberships WHERE id = ${id(70)}`;
    expect(stored[0]?.status).toBe('active');
  });

  it('denies writes lacking the read co-grant without persisting anything', async () => {
    // uWriteOnly holds memberships.create and memberships.update but no
    // memberships.read: the contracted echo cannot be read back, so the API
    // denies fail-closed before any write work runs.
    const before = await countMemberships(admin);
    const created = await api(app, 'writeOnly')
      .post('/memberships')
      .send({
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2027-06-01',
        endDate: '2027-06-30',
      })
      .expect(403);
    expect(created.body).toEqual(forbiddenBody);
    const patched = await api(app, 'writeOnly')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'suspended' })
      .expect(403);
    expect(patched.body).toEqual(forbiddenBody);
    expect(await countMemberships(admin)).toBe(before);
    const stored = await admin`SELECT status FROM app.memberships WHERE id = ${id(70)}`;
    expect(stored[0]?.status).toBe('active');
  });

  it('denies the member-filtered read without the member read grant', async () => {
    // The plain list needs memberships.read only.
    const list = await api(app, 'lookup').get('/memberships').expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toContain(id(70));
    expect(
      list.body.items.every((item: { siteId: string }) => item.siteId === atlasOne),
    ).toBe(true);
    // The member filter resolves a Member row, so it needs members.read. A
    // denial is truthful: the caller may not read that member.
    const filtered = await api(app, 'lookup')
      .get(`/memberships?memberId=${id(50)}`)
      .expect(403);
    expect(filtered.body).toEqual(forbiddenBody);
    // The same filter is answered for a role that holds the member read.
    const allowed = await api(app, 'full')
      .get(`/memberships?memberId=${id(50)}`)
      .expect(200);
    expect(allowed.body.items.map((item: { id: string }) => item.id)).toContain(
      id(70),
    );
  });

  it('denies a plan-changing update without the plan read grant', async () => {
    // uPlanLess holds memberships.update and memberships.read but no
    // plans.read. A status-only update touches no other resource.
    const patched = await api(app, 'planLess')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'suspended' })
      .expect(200);
    expect(patched.body).toMatchObject({ id: id(70), status: 'suspended' });
    await api(app, 'owner')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'active' })
      .expect(200);

    // Naming a plan reads the Plan, so the co-grant is required.
    const withPlan = await api(app, 'planLess')
      .patch(`/memberships/${id(70)}`)
      .send({ planId: id(60) })
      .expect(403);
    expect(withPlan.body).toEqual(forbiddenBody);
    const stored = await admin`SELECT membership_plan_id FROM app.memberships WHERE id = ${id(70)}`;
    expect(stored[0]?.membership_plan_id).toBe(id(60));
  });

  it('denies every write when the cross-domain rollout is disabled', async () => {
    // This deployment activates the Membership actions alone. The create route
    // reads a Member and a Plan, so the cross-resource co-grants are not
    // activated either and the write is denied before persistence.
    const before = await countMemberships(admin);
    const created = await api(membershipOnlyApp, 'full')
      .post('/memberships')
      .send({
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2027-07-01',
        endDate: '2027-07-31',
      })
      .expect(403);
    expect(created.body).toEqual(forbiddenBody);
    expect(await countMemberships(admin)).toBe(before);
    // The Membership reads still work: their own action is activated.
    const list = await api(membershipOnlyApp, 'full').get('/memberships').expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toContain(id(70));
  });

  it('enforces tenant and site boundaries on reads and writes', async () => {
    const before = await countMemberships(admin);
    // A site of the same organization the role is not assigned to.
    const created = await api(app, 'full')
      .post('/memberships')
      .send({
        siteId: atlasTwo,
        memberId: id(51),
        planId: id(60),
        startDate: '2027-08-01',
        endDate: '2027-08-31',
      })
      .expect(403);
    expect(created.body).toEqual(forbiddenBody);
    // A site of another organization.
    const foreignSite = await api(app, 'full')
      .post('/memberships')
      .send({
        siteId: rifOnly,
        memberId: id(52),
        planId: id(61),
        startDate: '2027-08-01',
        endDate: '2027-08-31',
      })
      .expect(403);
    expect(foreignSite.body).toEqual(forbiddenBody);
    // A forged organization header: the organization is bound to the live
    // membership, never trusted from the request.
    const forged = await api(app, 'full', rif)
      .post('/memberships')
      .send({
        siteId: rifOnly,
        memberId: id(52),
        planId: id(61),
        startDate: '2027-08-01',
        endDate: '2027-08-31',
      })
      .expect(403);
    expect(forged.body).toEqual(forbiddenBody);
    // A foreign membership, a foreign member and a foreign plan are invisible.
    const foreignMembership = await api(app, 'full')
      .get(`/memberships/${id(72)}`)
      .expect(404);
    expect(foreignMembership.body).toEqual(notFoundBody);
    const foreignMember = await api(app, 'full')
      .get(`/memberships?memberId=${id(52)}`)
      .expect(404);
    expect(foreignMember.body).toEqual(notFoundBody);
    const foreignPatch = await api(app, 'full')
      .patch(`/memberships/${id(71)}`)
      .send({ status: 'suspended' })
      .expect(404);
    expect(foreignPatch.body).toEqual(notFoundBody);
    // An explicit site filter outside the assigned sites denies.
    const siteFilter = await api(app, 'full')
      .get(`/memberships?siteId=${atlasTwo}`)
      .expect(403);
    expect(siteFilter.body).toEqual(forbiddenBody);
    expect(await countMemberships(admin)).toBe(before);
  });

  it('never moves tenant or site keys through PATCH', async () => {
    const before = await api(app, 'full').get(`/memberships/${id(70)}`).expect(200);
    const rejected = await api(app, 'full')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'active', siteId: atlasTwo, organizationId: rif })
      .expect(400);
    expect(rejected.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    const after = await api(app, 'full').get(`/memberships/${id(70)}`).expect(200);
    // The validity is evaluated at request time, so two reads milliseconds
    // apart carry different evaluatedAt instants. Every persisted field and
    // every other validity field is compared; only that request-time instant
    // is excluded, so a moved tenant or site key would still fail here.
    expect({
      ...after.body,
      validity: { ...after.body.validity, evaluatedAt: before.body.validity.evaluatedAt },
    }).toEqual(before.body);
  });

  it('fails a zero-site role closed on every route', async () => {
    const list = await api(app, 'zeroSite').get('/memberships').expect(200);
    expect(list.body.items).toEqual([]);
    const detail = await api(app, 'zeroSite')
      .get(`/memberships/${id(70)}`)
      .expect(404);
    expect(detail.body).toEqual(notFoundBody);
    const created = await api(app, 'zeroSite')
      .post('/memberships')
      .send({
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2027-09-01',
        endDate: '2027-09-30',
      })
      .expect(403);
    expect(created.body).toEqual(forbiddenBody);
    const patched = await api(app, 'zeroSite')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'suspended' })
      .expect(404);
    expect(patched.body).toEqual(notFoundBody);
  });

  it('allows suspended-organization reads but denies its writes', async () => {
    const list = await api(app, 'suspended', suspendedOrg)
      .get('/memberships')
      .expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([
      id(73),
    ]);
    const created = await api(app, 'suspended', suspendedOrg)
      .post('/memberships')
      .send({
        siteId: suspendedSite,
        memberId: id(53),
        planId: id(62),
        startDate: '2027-10-01',
        endDate: '2027-10-31',
      })
      .expect(409);
    expect(created.body).toEqual(inactiveBody);
    const patched = await api(app, 'suspended', suspendedOrg)
      .patch(`/memberships/${id(73)}`)
      .send({ status: 'expired' })
      .expect(409);
    expect(patched.body).toEqual(inactiveBody);
  });

  it('applies a site-assignment revocation to an identity whose token is unchanged', async () => {
    const patched = await api(app, 'full')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'suspended' })
      .expect(200);
    expect(patched.body).toMatchObject({ id: id(70), status: 'suspended' });
    await admin`
      UPDATE app.site_assignments SET revoked_at = now()
      WHERE staff_membership_id = ${mFull} AND site_id = ${atlasOne}`;

    // The token is unchanged and still valid, but the assignment is gone: the
    // site boundary denies the write and the row is no longer visible.
    const denied = await api(app, 'full')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'expired' })
      .expect(404);
    expect(denied.body).toEqual(notFoundBody);
    const created = await api(app, 'full')
      .post('/memberships')
      .send({
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2027-11-01',
        endDate: '2027-11-30',
      })
      .expect(403);
    expect(created.body).toEqual(forbiddenBody);
    const visible = await database.withIdentity(uFull, (tx) =>
      tx.execute(sql`SELECT id FROM app.memberships`),
    );
    expect(visible).toHaveLength(0);
    // Restore the assignment for the later assertions.
    await admin`
      UPDATE app.site_assignments SET revoked_at = NULL
      WHERE staff_membership_id = ${mFull} AND site_id = ${atlasOne}`;
    await api(app, 'full').get('/memberships').expect(200);
  });

  it('applies a grant removal to an identity whose token is unchanged', async () => {
    const patched = await api(app, 'revoke')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'suspended' })
      .expect(200);
    expect(patched.body).toMatchObject({ id: id(70), status: 'suspended' });
    await admin`
      DELETE FROM app.staff_role_permissions
      WHERE staff_role_id = ${roleRevoke} AND permission_key = 'memberships.update'`;
    // The token was minted before the removal and is still valid.
    const denied = await api(app, 'revoke')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'expired' })
      .expect(403);
    expect(denied.body).toEqual(forbiddenBody);
    // Reads keep working: only the removed action denies.
    const list = await api(app, 'revoke').get('/memberships').expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toContain(
      id(70),
    );
    await admin`
      INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES (${roleRevoke}, 'memberships.update')`;
    await api(app, 'owner')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'active' })
      .expect(200);
  });

  it('revokes the membership and drops Membership access on the next request', async () => {
    await api(app, 'target').get('/memberships').expect(200);
    const deactivation = await api(app, 'owner')
      .post(`/staff/${mTarget}/deactivate`)
      .expect(200);
    expect(deactivation.body).toMatchObject({ changed: true });

    const list = await api(app, 'target').get('/memberships').expect(403);
    expect(list.body).toEqual(forbiddenBody);
    const created = await api(app, 'target')
      .post('/memberships')
      .send({
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2027-12-01',
        endDate: '2027-12-31',
      })
      .expect(403);
    expect(created.body).toEqual(forbiddenBody);
    const context = await api(app, 'target').get('/v1/me/context').expect(200);
    expect(context.body.organizations).toEqual([]);
  });

  it('refuses an agreement correction a custom role cannot observe', async () => {
    await seedCoverage(admin);
    const before = await storedEndDate(admin, id(70));
    expect(before).toBe('2026-11-01');

    // A Membership role without periods.read cannot observe the coverage, so
    // the API refuses the correction instead of reading an RLS-filtered empty
    // period set. Nothing is persisted.
    const denied = await api(app, 'full')
      .patch(`/memberships/${id(70)}`)
      .send({ endDate: '2026-12-01' })
      .expect(403);
    expect(denied.body).toEqual(forbiddenBody);
    expect(await storedEndDate(admin, id(70))).toBe('2026-11-01');

    // The recorded status is not an agreement and stays writable.
    const patched = await api(app, 'full')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'suspended' })
      .expect(200);
    expect(patched.body).toMatchObject({ id: id(70), status: 'suspended' });
    await api(app, 'owner')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'active' })
      .expect(200);
  });

  it('answers the relation projection with null relations for a role that may not read them', async () => {
    // include=relations is a Membership read with nullable relations by
    // contract. A role that holds memberships.read but neither members.read
    // nor plans.read still gets its membership rows; the relations are null
    // and no hidden row leaks through the projection.
    const relations = await api(app, 'lookup')
      .get('/memberships?include=relations')
      .expect(200);
    const items = relations.body.items as Array<{ id: string; member: unknown; plan: unknown }>;
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.member).toBeNull();
      expect(item.plan).toBeNull();
    }
    // Nothing of the unreadable relations is projected: no plan name appears.
    expect(JSON.stringify(relations.body)).not.toContain('Atlas Monthly');
    // The same projection for a role that holds both reads carries them.
    const allowed = await api(app, 'full')
      .get('/memberships?include=relations')
      .expect(200);
    const allowedItems = allowed.body.items as Array<{ member: unknown; plan: unknown }>;
    expect(
      allowedItems.some((item) => item.member !== null && item.plan !== null),
    ).toBe(true);
  });

  it('refuses a custom-role date change even when the agreement carries no coverage', async () => {
    // The narrowing under review (GYM-92): a custom role cannot observe
    // app.membership_periods, so the API refuses every plan or date
    // correction uniformly. This agreement carries NO coverage at all, which
    // proves the refusal is not a coverage answer: it cannot be read as "this
    // agreement is protected", and it never reveals whether coverage exists.
    // The narrowing is pending GYM-93, which owns the custom-role branch on
    // the periods; it is not a permanent rule.
    const uncovered = id(271);
    await admin`INSERT INTO app.memberships(
      id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date
    ) VALUES (
      ${uncovered}, ${atlas}, ${atlasOne}, ${id(50)}, ${id(60)}, '2026-10-01', '2026-11-01'
    )`;
    const periods = await admin`SELECT id FROM app.membership_periods
      WHERE membership_id = ${uncovered}`;
    expect(periods).toEqual([]);

    const denied = await api(app, 'full')
      .patch(`/memberships/${uncovered}`)
      .send({ endDate: '2026-12-01' })
      .expect(403);
    expect(denied.body).toEqual(forbiddenBody);
    const stored = await admin`SELECT end_date::text AS end_date
      FROM app.memberships WHERE id = ${uncovered}`;
    expect(stored[0]?.end_date).toBe('2026-11-01');

    // The recorded status is not an agreement and stays writable.
    const patched = await api(app, 'full')
      .patch(`/memberships/${uncovered}`)
      .send({ status: 'suspended' })
      .expect(200);
    expect(patched.body).toMatchObject({ id: uncovered, status: 'suspended' });
  });

  it('keeps the tenant, site and customer keys immutable at the database level for a custom role', async () => {
    // The UPDATE policy's WITH CHECK re-tests the row predicates; it does not
    // itself forbid these columns. The database-level guarantee is the
    // runtime column grant (20261004120849_customer_memberships.sql:84:
    // GRANT UPDATE (membership_plan_id, start_date, end_date, status,
    // updated_at)), which withholds UPDATE on organization_id, site_id and
    // customer_id from gymtrack_runtime. The proof runs as the restricted
    // runtime role with the API's own checks bypassed.
    const rejectedOrganization = await database
      .withIdentityWrite(uFull, (tx) =>
        tx.execute(sql`UPDATE app.memberships SET organization_id = ${rif}
          WHERE id = ${id(70)} AND organization_id = ${atlas}`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(rejectedOrganization, '42501');

    const rejectedSite = await database
      .withIdentityWrite(uFull, (tx) =>
        tx.execute(sql`UPDATE app.memberships SET site_id = ${atlasTwo}
          WHERE id = ${id(70)} AND organization_id = ${atlas}`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(rejectedSite, '42501');

    const rejectedCustomer = await database
      .withIdentityWrite(uFull, (tx) =>
        tx.execute(sql`UPDATE app.memberships SET customer_id = ${id(51)}
          WHERE id = ${id(70)} AND organization_id = ${atlas}`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(rejectedCustomer, '42501');

    // The row still carries its original keys.
    const stored = await admin`SELECT organization_id, site_id, customer_id
      FROM app.memberships WHERE id = ${id(70)}`;
    expect(stored[0]).toMatchObject({
      organization_id: atlas,
      site_id: atlasOne,
      customer_id: id(50),
    });
  });

  it('keeps the database agreement protection independent of the caller', async () => {
    // The owed PostgreSQL proof: even when the API checks are bypassed, the
    // agreement trigger rejects the change for a caller that cannot read the
    // coverage. If this assertion ever fails, the trigger's owner no longer
    // sees the protected rows and the API-level refusal is the only guard.
    await seedCoverage(admin);
    const rejected = await database
      .withIdentityWrite(uFull, (tx) =>
        tx.execute(sql`UPDATE app.memberships
          SET end_date = '2026-12-01'
          WHERE id = ${id(70)} AND organization_id = ${atlas}`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(rejected, '23514');
    expect(await storedEndDate(admin, id(70))).toBe('2026-11-01');
  });

  it('keeps legacy Owner and Manager behaviour while the rollout is activated', async () => {
    const created = await api(app, 'owner')
      .post('/memberships')
      .send({
        siteId: atlasTwo,
        memberId: id(51),
        planId: id(60),
        startDate: '2028-01-01',
        endDate: '2028-01-31',
      })
      .expect(201);
    expect(created.body).toMatchObject({ siteId: atlasTwo, memberId: id(51) });

    const managerCreated = await api(app, 'manager')
      .post('/memberships')
      .send({
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2028-02-01',
        endDate: '2028-02-28',
      })
      .expect(201);
    expect(managerCreated.body).toMatchObject({ siteId: atlasOne });

    // A Manager still cannot create at an unassigned site.
    const denied = await api(app, 'manager')
      .post('/memberships')
      .send({
        siteId: atlasTwo,
        memberId: id(51),
        planId: id(60),
        startDate: '2028-03-01',
        endDate: '2028-03-31',
      })
      .expect(403);
    expect(denied.body).toEqual(forbiddenBody);

    // A Manager patches at an assigned site and still gets NOT_FOUND for a
    // membership at a site it is not assigned to.
    const patched = await api(app, 'manager')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'suspended' })
      .expect(200);
    expect(patched.body).toMatchObject({ id: id(70), status: 'suspended' });
    const foreign = await api(app, 'manager')
      .patch(`/memberships/${id(71)}`)
      .send({ status: 'suspended' })
      .expect(404);
    expect(foreign.body).toEqual(notFoundBody);
    await api(app, 'owner')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'active' })
      .expect(200);
  });

  it('keeps the legacy agreement guard for staff that can observe coverage', async () => {
    // A legacy Owner reads the coverage, so the guarded correction is
    // rejected with a business conflict, exactly as before GYM-92.
    const denied = await api(app, 'owner')
      .patch(`/memberships/${id(70)}`)
      .send({ endDate: '2026-12-01' })
      .expect(409);
    expect(denied.body).toMatchObject({ code: 'BUSINESS_CONFLICT' });
    expect(await storedEndDate(admin, id(70))).toBe('2026-11-01');
  });

  it('keeps every Membership action fail-closed in the deployed default', async () => {
    const list = await api(disabledApp, 'full').get('/memberships').expect(403);
    expect(list.body).toEqual(forbiddenBody);
    const created = await api(disabledApp, 'full')
      .post('/memberships')
      .send({
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2028-04-01',
        endDate: '2028-04-30',
      })
      .expect(403);
    expect(created.body).toEqual(forbiddenBody);
    const patched = await api(disabledApp, 'full')
      .patch(`/memberships/${id(70)}`)
      .send({ status: 'suspended' })
      .expect(403);
    expect(patched.body).toEqual(forbiddenBody);
    // The disabled rollout persisted nothing and left the row untouched.
    const stored = await admin`SELECT status FROM app.memberships WHERE id = ${id(70)}`;
    expect(stored[0]?.status).toBe('active');
  });

  it('surfaces the effective Membership grants in the live context', async () => {
    const context = await api(app, 'full').get('/v1/me/context').expect(200);
    expect(context.body.organizations).toEqual([
      expect.objectContaining({
        id: atlas,
        role: 'custom',
        customRole: expect.objectContaining({
          // Effective grants only: stored keys intersected with this
          // deployment's activated actions.
          permissions: [
            'members.read',
            'memberships.create',
            'memberships.read',
            'memberships.update',
            'plans.read',
          ],
        }),
      }),
    ]);

    // The same stored grants in a deployment that activates only the
    // Membership actions: the effective set shrinks, so the web offers no
    // write control and no dependent choice.
    const readOnlyContext = await api(membershipOnlyApp, 'full')
      .get('/v1/me/context')
      .expect(200);
    expect(readOnlyContext.body.organizations).toEqual([
      expect.objectContaining({
        customRole: expect.objectContaining({
          permissions: [
            'memberships.create',
            'memberships.read',
            'memberships.update',
          ],
        }),
      }),
    ]);
  });
});

describe('GYM-92 optional relation projections follow the rollout', () => {
  /**
   * The Member and Plan projections of `GET /memberships?include=relations`
   * are optional: a role that may not read one of them still receives the
   * Membership, with that relation nulled. The underlying RLS only knows the
   * STORED grant, so the API must gate each relation on its own action being
   * effective - granted on the role AND activated in this deployment.
   */
  const relations = async (target: INestApplication, token: string) => {
    const response = await api(target, token).get('/memberships?include=relations').expect(200);
    return response.body.items as {
      id: string;
      member: { id: string; firstName: string; lastName: string } | null;
      plan: { id: string; name: string } | null;
    }[];
  };

  /**
   * The known fixture membership.
   *
   * The suite seeds once in beforeAll, but the tests before this one CREATE
   * further memberships, so the list is not a single row and the first row is
   * not this membership. The known membership is therefore found by its id,
   * and the relation assertions are made on the row that is actually returned.
   */
  const fixtureMembership = (rows: {
    id: string;
    member: { id: string; firstName: string; lastName: string } | null;
    plan: { id: string; name: string } | null;
  }[]) => {
    const found = rows.filter((row) => row.id === id(70));
    expect(found, 'the fixture membership is returned').toHaveLength(1);
    return found[0];
  };

  it('nulls a relation whose action is not activated and keeps the Membership', async () => {
    // Stored grants for every domain, but the cross-domain reads are not
    // activated: this is the cross-domain-disabled deployment, in which the
    // Membership actions are activated and members.read / plans.read are not.
    // Neither optional relation may be projected. Whether the Membership WRITE
    // actions are activated is irrelevant to a read.
    const onlyMemberships = await relations(membershipOnlyApp, 'full');
    expect(fixtureMembership(onlyMemberships)).toMatchObject({ member: null, plan: null });
    // A relation that is not effective is null on EVERY returned row, not only
    // on the fixture membership.
    for (const row of onlyMemberships) {
      expect(row.member).toBeNull();
      expect(row.plan).toBeNull();
    }

    // Only the Member read is activated on top: the Member is visible and
    // the Plan is still null. One unavailable relation does not withhold the
    // other, and it does not require both grants for the whole request.
    const memberOnly = await relations(membershipReadMemberApp, 'full');
    expect(fixtureMembership(memberOnly)).toMatchObject({
      member: { id: id(50), firstName: 'Atlas', lastName: 'One' },
      plan: null,
    });

    // Only the Plan read is activated on top: the Plan is visible and the
    // Member is still null.
    const planOnly = await relations(membershipReadPlanApp, 'full');
    expect(fixtureMembership(planOnly)).toMatchObject({
      member: null,
      plan: { id: id(60), name: 'Atlas Monthly' },
    });

    // Both activated: both relations are projected.
    const both = await relations(membershipReadBothApp, 'full');
    expect(fixtureMembership(both)).toMatchObject({
      member: { id: id(50), firstName: 'Atlas', lastName: 'One' },
      plan: { id: id(60), name: 'Atlas Monthly' },
    });
  });

  it('keeps a relation null when the stored grant is missing', async () => {
    // Both reads are activated in this deployment, but the role stores only
    // memberships.read: the relations stay null rather than being projected
    // from a grant the role does not hold.
    const missingGrants = await relations(membershipReadBothApp, 'read');
    expect(fixtureMembership(missingGrants)).toMatchObject({ member: null, plan: null });
    for (const row of missingGrants) {
      expect(row.member).toBeNull();
      expect(row.plan).toBeNull();
    }
  });

  it('refuses the request when the Membership read itself is disabled', async () => {
    // Nothing is activated in this deployment, so the Membership read is
    // denied outright: the request never reaches the relation projection.
    const response = await api(disabledApp, 'full')
      .get('/memberships?include=relations')
      .expect(403);
    expect(response.body).toEqual(forbiddenBody);
  });
});

describe('GYM-92 membership detail relation summaries follow the rollout', () => {
  /**
   * `GET /memberships/{id}?include=relations` resolves the Member and Plan in
   * the same identity-bound transaction. Each relation keeps its own action
   * gate and reports an explicit denial, so a caller without `members.read`
   * never receives Member fields and the web can keep its permission wording.
   */
  const detail = async (target: INestApplication, token: string, query = '?include=relations') => {
    const response = await api(target, token)
      .get(`/memberships/${id(70)}${query}`)
      .expect(200);
    return response.body as {
      relations?: {
        member: Record<string, unknown>;
        plan: Record<string, unknown>;
      };
    };
  };

  it('returns both summaries when both reads are effective', async () => {
    const body = await detail(membershipReadBothApp, 'full');
    expect(body.relations).toEqual({
      member: {
        access: 'granted',
        id: id(50),
        organizationId: id(1),
        siteId: id(20),
        firstName: 'Atlas',
        lastName: 'One',
      },
      plan: {
        access: 'granted',
        id: id(60),
        organizationId: id(1),
        name: 'Atlas Monthly',
        price: expect.any(String),
        currency: 'MAD',
        durationMonths: expect.any(Number),
      },
    });
  });

  it('denies each relation independently without leaking its fields', async () => {
    const memberOnly = await detail(membershipReadMemberApp, 'full');
    expect(memberOnly.relations?.member).toMatchObject({
      access: 'granted',
      id: id(50),
      firstName: 'Atlas',
    });
    expect(memberOnly.relations?.plan).toEqual({ access: 'denied' });

    const planOnly = await detail(membershipReadPlanApp, 'full');
    expect(planOnly.relations?.member).toEqual({ access: 'denied' });
    expect(planOnly.relations?.plan).toMatchObject({
      access: 'granted',
      id: id(60),
      name: 'Atlas Monthly',
    });
  });

  it('denies both relations when neither grant is effective', async () => {
    const notActivated = await detail(membershipOnlyApp, 'full');
    expect(notActivated.relations).toEqual({
      member: { access: 'denied' },
      plan: { access: 'denied' },
    });

    const notStored = await detail(membershipReadBothApp, 'read');
    expect(notStored.relations).toEqual({
      member: { access: 'denied' },
      plan: { access: 'denied' },
    });
  });

  it('omits relation summaries unless they are requested', async () => {
    const body = await detail(membershipReadBothApp, 'full', '');
    expect(body).not.toHaveProperty('relations');
  });
});
