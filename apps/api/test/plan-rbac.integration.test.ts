import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import request from 'supertest';

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import { MeController } from '../src/me/me.controller.js';
import { MeService } from '../src/me/me.service.js';
import { MembershipPlansController } from '../src/membership-plans/membership-plans.controller.js';
import { MembershipPlansReadService } from '../src/membership-plans/membership-plans-read.service.js';
import { MembershipPlansWriteService } from '../src/membership-plans/membership-plans-write.service.js';
import { MembershipsController } from '../src/memberships/memberships.controller.js';
import { MembershipsReadService } from '../src/memberships/memberships-read.service.js';
import { MembershipsWriteService } from '../src/memberships/memberships-write.service.js';
import { MembershipPaymentService } from '../src/memberships/membership-payment.service.js';
import { CoverageBatchService } from '../src/memberships/coverage-batch.service.js';
import { PaymentsController } from '../src/payments/financial.controller.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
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
 * GYM-91 — action-specific custom-role enforcement on the Plan routes.
 *
 * `GET /membership-plans` and `GET /membership-plans/:planId` declare the
 * catalogue action `plans.read` and are backed by a compatible forward RLS
 * branch (20261019160000_plan_permissions.sql) that admits a live custom
 * membership holding that exact grant. Plans are organization-wide, so no site
 * assignment is required — the same organization-wide contract legacy Managers
 * already have, including the zero-site case.
 *
 * `POST /membership-plans` and `PATCH /membership-plans/:planId` declare no
 * action: `plans.create`/`plans.update` are Owner-locked and not storable on
 * a custom role, so the existing shared guard keeps Plan writes Owner-only and
 * no pricing authority is delegated.
 *
 * Every request re-resolves the live membership and its grants, so a grant
 * removal, a role change or a membership revocation denies the next request
 * even though the bearer token is unchanged and still cryptographically valid.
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
  zeroSiteManager,
  platformOnly,
} = customerFixture;

// Dedicated synthetic identities for this suite, outside the shared fixture.
const uRead = id(170);
const uZeroSite = id(171);
const uNoGrant = id(172);
const uGrantRemoved = id(173);
const uRoleChanged = id(174);
const uRevoked = id(175);
const uSuspended = id(176);
const uForeignPlan = id(177);
const roleRead = id(180);
const roleNone = id(181);
const roleSwap = id(182);
const roleSuspended = id(183);
const mRead = id(190);
const mZeroSite = id(191);
const mNoGrant = id(192);
const mGrantRemoved = id(193);
const mRoleChanged = id(194);
const mRevoked = id(195);
const mSuspended = id(196);
const mForeignPlan = id(197);

const plansReadEnabled = new RbacRolloutState(['plans.read']);
/** The deployed default: nothing activated. */
const disabledRollout = new RbacRolloutState();

let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;
/** The activated deployment: plans.read enabled. */
let app: INestApplication;
/** The deployed default: nothing activated. */
let disabledApp: INestApplication;

const jwtUsers: Record<string, string> = {
  read: uRead,
  zeroSite: uZeroSite,
  noGrant: uNoGrant,
  grantRemoved: uGrantRemoved,
  roleChanged: uRoleChanged,
  revoked: uRevoked,
  suspended: uSuspended,
  foreignPlan: uForeignPlan,
  owner: atlasOwner,
  manager: atlasManager,
  zeroSiteManager,
  platformOnly,
  suspendedOwner: customerFixture.suspendedOwner,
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
      MembershipPlansController,
      MembershipsController,
      PaymentsController,
      StaffController,
      MeController,
    ],
    providers: [
      SupabaseJwtGuard,
      PlatformAdminService,
      { provide: DatabaseService, useValue: database },
      realCredentialGateProvider(database),
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: RbacRolloutState, useValue: rollout },
      {
        provide: MembershipPlansReadService,
        useValue: new MembershipPlansReadService(database, rollout),
      },
      {
        provide: MembershipPlansWriteService,
        useValue: new MembershipPlansWriteService(database),
      },
      {
        provide: MembershipsReadService,
        useValue: new MembershipsReadService(database),
      },
      { provide: MembershipsWriteService, useValue: new MembershipsWriteService(database) },
      { provide: MembershipPaymentService, useValue: new MembershipPaymentService(database) },
      { provide: CoverageBatchService, useValue: new CoverageBatchService(database) },
      { provide: FinancialReadService, useValue: new FinancialReadService(database) },
      { provide: StaffReadService, useValue: new StaffReadService(database) },
      { provide: StaffWriteService, useValue: new StaffWriteService(database) },
      {
        provide: MeService,
        useValue: new MeService(new CredentialGateService(database), rollout),
      },
    ],
  }).compile();
  const target = module.createNestApplication();
  await target.init();
  return target;
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  admin = harness.admin;
  database = harness.database;

  await admin`INSERT INTO auth.users VALUES
    (${uRead}),(${uZeroSite}),(${uNoGrant}),(${uGrantRemoved}),(${uRoleChanged}),
    (${uRevoked}),(${uSuspended}),(${uForeignPlan})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
    (${roleRead},${atlas},'Plans desk',1),
    (${roleNone},${atlas},'Payments desk',1),
    (${roleSwap},${atlas},'Swap desk',1),
    (${roleSuspended},${suspendedOrg},'Suspended plans desk',1)`;
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
    (${roleRead},'plans.read'),
    (${roleNone},'payments.read'),
    (${roleSwap},'plans.read'),
    (${roleSuspended},'plans.read')`;
  // Custom-role staff carry role IS NULL and a custom_role_id (the expand shape).
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id) VALUES
    (${mRead},${atlas},${uRead},NULL,${roleRead}),
    (${mZeroSite},${atlas},${uZeroSite},NULL,${roleRead}),
    (${mNoGrant},${atlas},${uNoGrant},NULL,${roleNone}),
    (${mGrantRemoved},${atlas},${uGrantRemoved},NULL,${roleRead}),
    (${mRoleChanged},${atlas},${uRoleChanged},NULL,${roleRead}),
    (${mRevoked},${atlas},${uRevoked},NULL,${roleRead}),
    (${mSuspended},${suspendedOrg},${uSuspended},NULL,${roleSuspended}),
    (${mForeignPlan},${atlas},${uForeignPlan},NULL,${roleRead})`;
  // uZeroSite deliberately holds no site assignment: Plan reads are
  // organization-wide, so the zero-site case must still read.
  await admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
    (${id(198)},${atlas},${mRead},${atlasOne}),
    (${id(199)},${atlas},${mNoGrant},${atlasOne}),
    (${id(200)},${atlas},${mGrantRemoved},${atlasOne}),
    (${id(201)},${atlas},${mRoleChanged},${atlasOne}),
    (${id(202)},${atlas},${mRevoked},${atlasOne}),
    (${id(203)},${suspendedOrg},${mSuspended},${suspendedSite}),
    (${id(204)},${atlas},${mForeignPlan},${atlasTwo})`;

  app = await buildApp(plansReadEnabled);
  disabledApp = await buildApp(disabledRollout);
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (disabledApp) await disabledApp.close();
  if (harness) await harness.close();
});

describe('GYM-91 action-specific Plan enforcement', () => {
  it('lets a granted custom role list and read its organization plans', async () => {
    const list = await api(app, 'read').get('/membership-plans').expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toContain(id(60));
    expect(
      list.body.items.every(
        (item: { organizationId: string }) => item.organizationId === atlas,
      ),
    ).toBe(true);

    const detail = await api(app, 'read').get(`/membership-plans/${id(60)}`).expect(200);
    expect(detail.body).toMatchObject({
      id: id(60),
      organizationId: atlas,
      name: 'Atlas Monthly',
      durationMonths: 1,
      price: '250.00',
      currency: 'MAD',
      isActive: true,
    });
    expect(typeof detail.body.price).toBe('string');
  });

  it('lets a zero-site custom role read the organization-wide plan catalogue', async () => {
    // Plans are organization-wide: the zero-site case is explicitly permitted
    // by the approved contract, exactly as for a zero-site Manager.
    const zeroSite = await api(app, 'zeroSite').get('/membership-plans').expect(200);
    expect(zeroSite.body.items.map((item: { id: string }) => item.id)).toContain(id(60));
    await api(app, 'zeroSite').get(`/membership-plans/${id(60)}`).expect(200);

    // The zero-site Manager keeps the same organization-wide read.
    const legacy = await api(app, 'zeroSiteManager').get('/membership-plans').expect(200);
    expect(legacy.body.items.map((item: { id: string }) => item.id)).toContain(id(60));
  });

  it('denies the same custom role when the grant is absent', async () => {
    // The role holds payments.read, not plans.read.
    const list = await api(app, 'noGrant').get('/membership-plans').expect(403).expect(forbiddenBody);
    expect(list.body).toEqual(forbiddenBody);
    const detail = await api(app, 'noGrant')
      .get(`/membership-plans/${id(60)}`)
      .expect(403)
      .expect(forbiddenBody);
    expect(detail.body).toEqual(forbiddenBody);
  });

  it('denies the same custom role when the rollout is disabled', async () => {
    // The deployed default: nothing activated, so even a granted, correctly
    // scoped custom principal is denied.
    const list = await api(disabledApp, 'read').get('/membership-plans').expect(403).expect(forbiddenBody);
    expect(list.body).toEqual(forbiddenBody);
    const detail = await api(disabledApp, 'read')
      .get(`/membership-plans/${id(60)}`)
      .expect(403)
      .expect(forbiddenBody);
    expect(detail.body).toEqual(forbiddenBody);
    // The same identity is allowed in the activated deployment.
    const allowed = await api(app, 'read').get('/membership-plans').expect(200);
    expect(allowed.status).toBe(200);
  });

  it('applies a grant removal to an identity whose token is unchanged', async () => {
    const before = await api(app, 'grantRemoved').get('/membership-plans').expect(200);
    expect(before.body.items.length).toBeGreaterThan(0);

    await admin`
      DELETE FROM app.staff_role_permissions
      WHERE staff_role_id = ${roleRead} AND permission_key = 'plans.read'`;

    // The token was minted before the removal and is still valid.
    await api(app, 'grantRemoved').get('/membership-plans').expect(403).expect(forbiddenBody);
    await api(app, 'grantRemoved')
      .get(`/membership-plans/${id(60)}`)
      .expect(403)
      .expect(forbiddenBody);

    await admin`
      INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES (${roleRead}, 'plans.read')`;
    const restored = await api(app, 'grantRemoved').get('/membership-plans').expect(200);
    expect(restored.body.items.length).toBeGreaterThan(0);
  });

  it('applies a role change to an identity whose token is unchanged', async () => {
    const before = await api(app, 'roleChanged').get('/membership-plans').expect(200);
    expect(before.body.items.length).toBeGreaterThan(0);

    // Pair the membership with a role that grants no Plan read.
    await admin`
      UPDATE app.staff_memberships SET custom_role_id = ${roleNone}
      WHERE id = ${mRoleChanged}`;

    await api(app, 'roleChanged').get('/membership-plans').expect(403).expect(forbiddenBody);
    await api(app, 'roleChanged')
      .get(`/membership-plans/${id(60)}`)
      .expect(403)
      .expect(forbiddenBody);

    await admin`
      UPDATE app.staff_memberships SET custom_role_id = ${roleSwap}
      WHERE id = ${mRoleChanged}`;
    await api(app, 'roleChanged').get('/membership-plans').expect(200);
  });

  it('revokes the membership and drops Plan access on the next request', async () => {
    await api(app, 'revoked').get('/membership-plans').expect(200);

    const deactivation = await api(app, 'owner')
      .post(`/staff/${mRevoked}/deactivate`)
      .expect(200);
    expect(deactivation.body.changed).toBe(true);

    await api(app, 'revoked').get('/membership-plans').expect(403).expect(forbiddenBody);
    await api(app, 'revoked')
      .get(`/membership-plans/${id(60)}`)
      .expect(403)
      .expect(forbiddenBody);
    const context = await api(app, 'revoked').get('/v1/me/context').expect(200);
    expect(context.body.organizations).toEqual([]);

    // Revocation is per membership: another custom member of the same role
    // keeps access.
    await api(app, 'read').get('/membership-plans').expect(200);
  });

  it('never leaks another organization or a foreign plan', async () => {
    // A forged organization header is bound to the live membership, never trusted.
    await api(app, 'read', rif).get('/membership-plans').expect(403).expect(forbiddenBody);
    await api(app, 'read', id(999)).get('/membership-plans').expect(403).expect(forbiddenBody);
    // A plan of another organization is invisible: a generic 404, not a 403.
    await api(app, 'read').get(`/membership-plans/${id(61)}`).expect(404).expect(notFoundBody);
    // A missing plan is indistinguishable from a foreign one.
    const missing = await api(app, 'read').get(`/membership-plans/${id(999)}`).expect(404);
    expect(missing.body).toEqual(notFoundBody);
  });

  it('never lets custom staff create or patch a plan', async () => {
    const created = await api(app, 'read')
      .post('/membership-plans')
      .send({ name: 'Denied', durationMonths: 1, price: '100.00' })
      .expect(403)
      .expect(forbiddenBody);
    expect(created.body).toEqual(forbiddenBody);

    for (const body of [
      { price: '999.00' },
      { durationMonths: 12 },
      { currency: 'EUR' },
      { isActive: false },
      { name: 'Renamed' },
    ]) {
      const patched = await api(app, 'read')
        .patch(`/membership-plans/${id(60)}`)
        .send(body)
        .expect(403)
        .expect(forbiddenBody);
      expect(patched.body).toEqual(forbiddenBody);
    }

    // No write leaked through: the denied requests left the row untouched and
    // created nothing.
    const rows = await admin`SELECT name, price, duration_months, currency, is_active
      FROM app.membership_plans WHERE id = ${id(60)}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'Atlas Monthly',
      price: '250.00',
      duration_months: 1,
      currency: 'MAD',
      is_active: true,
    });
    const createdRows = await admin`SELECT count(*)::int AS count
      FROM app.membership_plans WHERE name = 'Denied'`;
    expect(createdRows[0]?.count).toBe(0);
  });

  it('keeps legacy Owner and Manager behaviour unchanged', async () => {
    const owner = await api(app, 'owner').get('/membership-plans').expect(200);
    expect(owner.body.items.length).toBeGreaterThan(0);
    const manager = await api(app, 'manager').get('/membership-plans').expect(200);
    expect(manager.body.items.length).toBeGreaterThan(0);
    await api(app, 'owner').get(`/membership-plans/${id(60)}`).expect(200);
    await api(app, 'manager').get(`/membership-plans/${id(60)}`).expect(200);

    // Plan writes stay Owner-only for legacy staff too.
    await api(app, 'manager')
      .post('/membership-plans')
      .send({ name: 'Denied', durationMonths: 1, price: '100.00' })
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'manager')
      .patch(`/membership-plans/${id(60)}`)
      .send({ price: '999.00' })
      .expect(403)
      .expect(forbiddenBody);

    // Platform Admin capability is not customer access.
    await api(app, 'platformOnly').get('/membership-plans').expect(403).expect(forbiddenBody);
  });

  it('keeps the suspended organization read-only for its custom staff', async () => {
    const list = await api(app, 'suspended', suspendedOrg)
      .get('/membership-plans')
      .expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([id(62)]);
    await api(app, 'suspended', suspendedOrg)
      .get(`/membership-plans/${id(62)}`)
      .expect(200);
    // Writes stay denied. A custom role is denied before the lifecycle check
    // because the Plan write routes declare no action at all, so the denial
    // is FORBIDDEN, never a lifecycle conflict.
    await api(app, 'suspended', suspendedOrg)
      .post('/membership-plans')
      .send({ name: 'Suspended Write', durationMonths: 1, price: '100.00' })
      .expect(403)
      .expect(forbiddenBody);
    const created = await admin`SELECT count(*)::int AS count FROM app.membership_plans
      WHERE name = 'Suspended Write'`;
    expect(created[0]?.count).toBe(0);

    // The legacy suspended Owner keeps the reviewed lifecycle contract: the
    // write reaches the organization-status check and conflicts.
    const suspendedOwner = await request(app.getHttpServer())
      .post('/membership-plans')
      .set('Authorization', 'Bearer suspendedOwner')
      .set('X-Organization-Id', suspendedOrg)
      .send({ name: 'Suspended Write', durationMonths: 1, price: '100.00' })
      .expect(409);
    expect(suspendedOwner.body.code).toBe('ORGANIZATION_NOT_ACTIVE');
  });

  it('enforces the same tenant and grant boundary directly in SQL', async () => {
    // The granted custom role sees its own organization's plans and no other.
    const visible = await database.withIdentity(uRead, (tx) =>
      tx.execute(sql`SELECT id FROM app.membership_plans ORDER BY id`),
    );
    expect(visible.map((row) => (row as { id: string }).id)).toEqual([id(60)]);

    // A zero-site custom role with the same grant sees the same catalogue.
    const zeroSite = await database.withIdentity(uZeroSite, (tx) =>
      tx.execute(sql`SELECT id FROM app.membership_plans ORDER BY id`),
    );
    expect(zeroSite.map((row) => (row as { id: string }).id)).toEqual([id(60)]);

    // A custom role without the grant sees nothing, even in its own organization.
    const ungranted = await database.withIdentity(uNoGrant, (tx) =>
      tx.execute(sql`SELECT id FROM app.membership_plans`),
    );
    expect(ungranted).toHaveLength(0);

    // A plan of another organization stays invisible.
    const foreign = await database.withIdentity(uRead, (tx) =>
      tx.execute(sql`SELECT id FROM app.membership_plans WHERE id = ${id(61)}`),
    );
    expect(foreign).toHaveLength(0);

    // A custom role cannot write a plan even with the API checks bypassed: the
    // INSERT/UPDATE policies remain Owner-only.
    const insertDenied = await database
      .withIdentityWrite(uRead, (tx) =>
        tx.execute(sql`INSERT INTO app.membership_plans
          (organization_id, name, duration_months, price)
          VALUES (${atlas}, 'Bypass', 1, '100.00')`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(insertDenied, '42501');
    // An UPDATE that the policy filters out affects zero rows rather than
    // raising: the Owner-only WITH CHECK never admits the row.
    const updateDenied = await database.withIdentityWrite(uRead, (tx) =>
      tx.execute(sql`UPDATE app.membership_plans SET price = 1 WHERE id = ${id(60)} RETURNING id`),
    );
    expect(updateDenied).toHaveLength(0);
    const rows = await admin`SELECT count(*)::int AS count FROM app.membership_plans
      WHERE name = 'Bypass'`;
    expect(rows[0]?.count).toBe(0);
    const unchanged = await admin`SELECT price FROM app.membership_plans WHERE id = ${id(60)}`;
    expect(unchanged[0]).toMatchObject({ price: '250.00' });
  });

  it('keeps every unmigrated sibling domain denied for custom staff', async () => {
    // Memberships and payments declare no action permission yet (GYM-92/93 own
    // them), so a Plan-read role stays denied there.
    await api(app, 'read').get('/memberships').expect(403).expect(forbiddenBody);
    await api(app, 'read').get('/payments').expect(403).expect(forbiddenBody);
    await api(app, 'read').get('/staff').expect(403).expect(forbiddenBody);

    // ... and at the database layer too.
    for (const relation of ['app.memberships', 'app.membership_periods', 'app.payments']) {
      const rows = await database.withIdentity(uRead, (tx) =>
        tx.execute(sql`SELECT 1 FROM ${sql.raw(relation)}`),
      );
      expect(rows).toHaveLength(0);
    }
  });

  it('reports only the effective plan grant in the staff context', async () => {
    const context = await api(app, 'read').get('/v1/me/context').expect(200);
    expect(context.body.organizations).toEqual([
      expect.objectContaining({
        id: atlas,
        role: 'custom',
        customRole: expect.objectContaining({ permissions: ['plans.read'] }),
      }),
    ]);

    // A deployment that does not activate plans.read must not advertise it:
    // the context carries the effective set, so the web offers no control the
    // API would deny.
    const disabledContext = await api(disabledApp, 'read').get('/v1/me/context').expect(200);
    expect(disabledContext.body.organizations).toEqual([]);
  });

  it('rejects a missing or invalid JWT before any handler', async () => {
    const missing = await request(app.getHttpServer())
      .get('/membership-plans')
      .set('X-Organization-Id', atlas)
      .expect(401);
    expect(missing.status).toBe(401);
    const invalid = await request(app.getHttpServer())
      .get('/membership-plans')
      .set('Authorization', 'Bearer not-a-real-token')
      .set('X-Organization-Id', atlas)
      .expect(401);
    expect(invalid.status).toBe(401);
  });
});
