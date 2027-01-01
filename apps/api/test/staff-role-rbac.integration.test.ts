import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import request from 'supertest';

import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { acquireOrganizationMutex } from '../src/admin-provisioning/organization-write-lock.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { isImplementedAction } from '../src/authorization/implemented-actions.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { DatabaseService } from '../src/database/database.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import { MembersController } from '../src/members/members.controller.js';
import { MembersReadService } from '../src/members/members-read.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { RegisterAndCollectService } from '../src/members/register-and-collect.service.js';
import { StaffController } from '../src/staff/staff.controller.js';
import { StaffReadService } from '../src/staff/staff-read.service.js';
import { StaffWriteService } from '../src/staff/staff-write.service.js';
import { MembershipPlansController } from '../src/membership-plans/membership-plans.controller.js';
import { MembershipPlansReadService } from '../src/membership-plans/membership-plans-read.service.js';
import { MembershipPlansWriteService } from '../src/membership-plans/membership-plans-write.service.js';
import { MembershipsController } from '../src/memberships/memberships.controller.js';
import { MembershipsReadService } from '../src/memberships/memberships-read.service.js';
import { MembershipsWriteService } from '../src/memberships/memberships-write.service.js';
import { MembershipPaymentService } from '../src/memberships/membership-payment.service.js';
import { CoverageBatchService } from '../src/memberships/coverage-batch.service.js';
import { MembershipPeriodsController, PaymentsController } from '../src/payments/financial.controller.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { FinancialWriteService } from '../src/payments/financial-write.service.js';
import { StaffRolesController } from '../src/staff-roles/staff-roles.controller.js';
import { StaffRolesReadService } from '../src/staff-roles/staff-roles-read.service.js';
import { StaffRolesWriteService } from '../src/staff-roles/staff-roles-write.service.js';
import {
  customerFixture,
  expectDatabaseCode,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

/**
 * GYM-82 — the Owner role directory against a real restricted-role PostgreSQL.
 *
 * The database is the last line of defence for this slice, so this suite runs
 * everything through the real `gymtrack_runtime` connection with the real
 * migrations applied, including the GYM-82 forward migration that adds the
 * narrowly scoped INSERT grants and policies.
 *
 * It proves:
 *   - the Owner can create a role, and the stored key set is exactly the
 *     submitted, validated set (including the default-deny empty set);
 *   - the role, its grants and its audit event are written atomically, and a
 *     failing grant or audit write rolls all three back;
 *   - a Manager, a revoked membership, a Platform Admin without a gym Owner
 *     membership and a caller with no membership are denied, and a forged
 *     organization header grants nothing;
 *   - a revoked Owner membership and a custom-role staff member are denied on
 *     every route, and a Platform Admin who also holds a live gym Owner
 *     membership is allowed by that membership, not by the platform label;
 *   - a role of another organization is neither listed nor readable;
 *   - the runtime's role writes are column-scoped, with no table-level
 *     INSERT, UPDATE or DELETE on the role tables;
 *   - the runtime cannot UPDATE or DELETE a role, cannot grant a permission
 *     to another organization's role, and the member SELECT policies, the
 *     reserved-name CHECK, the unique index and FORCE RLS are untouched;
 *   - the existing custom-role permission resolution and the GYM-85 staff
 *     deactivation still work.
 */
const { atlas, rif, suspendedOrg, provisioningOrg, atlasOne, atlasTwo } = customerFixture;

const jwtUsers: Record<string, string> = {
  owner: id(11),
  manager: id(12),
  dualManager: id(10),
  platformOnly: id(14),
  revokedManager: id(15),
  suspendedOwner: id(16),
  provisioningOwner: id(17),
  noStaff: id(19),
  rifOwner: id(200),
  customStaff: id(202),
  revokedOwner: id(205),
  platformOwner: id(207),
  customRoleStaff: id(210),
  permissionEditStaff: id(216),
};
const verifyJwt = async (token: string) => {
  const userId = jwtUsers[token];
  if (!userId) throw new Error('Invalid synthetic JWT');
  return { id: userId };
};

/** Fixtures this suite owns, outside the shared customer fixture. */
const rifOwnerUser = id(200);
const rifOwnerMembership = id(201);
const customStaffUser = id(202);
const customStaffMembership = id(203);
const customStaffAssignment = id(204);
// The principal matrix (GYM-82): a revoked Owner, a Platform Admin who also
// holds a live gym Owner membership, and a custom-role staff member.
const revokedOwnerUser = id(205);
const revokedOwnerMembership = id(206);
const platformOwnerUser = id(207);
const platformOwnerMembership = id(208);
const platformOwnerOrganization = id(209);
const customRoleStaffUser = id(210);
const customRoleStaffMembership = id(211);
const customRoleStaffRole = id(212);
const editImpactStaffUser = id(213);
const editImpactStaffMembership = id(214);
const editImpactStaffAssignment = id(215);
const permissionEditStaffUser = id(216);
const permissionEditStaffMembership = id(217);
const permissionEditStaffAssignment = id(218);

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
const conflictBody = {
  statusCode: 409,
  error: 'Conflict',
  code: 'BUSINESS_CONFLICT',
  message: 'Operation conflicts with current data',
};
const inactiveBody = {
  statusCode: 409,
  error: 'Conflict',
  code: 'ORGANIZATION_NOT_ACTIVE',
  message: 'Organization is not active',
};

let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;
let runtimeDatabases: DatabaseService[];
let app: INestApplication;

/** Read-only deployment for the custom-role resolution regression. */
const rollout = new RbacRolloutState(['members.read', 'plans.read', 'memberships.read', 'periods.read', 'payments.read']);

const api = (token = 'owner', organizationId = atlas) => ({
  get: (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
  post: (path: string, body?: Record<string, unknown>) => {
    const call = request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId);
    return body === undefined ? call : call.send(body);
  },
});

async function roleRows(organizationId: string): Promise<
  Array<{ id: string; name: string; catalog_version: number }>
> {
  return admin`SELECT id, name, catalog_version FROM app.staff_roles
    WHERE organization_id = ${organizationId} ORDER BY created_at, id`;
}

async function permissionRows(roleId: string): Promise<string[]> {
  const rows = await admin`SELECT permission_key FROM app.staff_role_permissions
    WHERE staff_role_id = ${roleId} ORDER BY permission_key`;
  return rows.map((row) => row.permission_key as string);
}

async function auditRows(resourceId: string): Promise<
  Array<{ actor_auth_user_id: string; event_type: string; resource_type: string }>
> {
  return admin`SELECT actor_auth_user_id, event_type, resource_type
    FROM private.audit_events WHERE resource_id = ${resourceId}`;
}

async function holdOrganizationMutex(organizationId: string): Promise<() => Promise<void>> {
  let acquired!: () => void;
  let release!: () => void;
  const acquiredLock = new Promise<void>((resolve) => { acquired = resolve; });
  const released = new Promise<void>((resolve) => { release = resolve; });
  const transaction = runtimeDatabases[0]!.withIdentityWrite(id(11), async (tx) => {
    await acquireOrganizationMutex(tx, organizationId);
    acquired();
    await released;
  });
  await acquiredLock;
  return async () => { release(); await transaction; };
}

async function waitForRuntimeAdvisoryWaiters(expected: number, isPending: () => boolean): Promise<boolean> {
  while (isPending()) {
    const [row] = await admin`SELECT count(*)::int AS count FROM pg_stat_activity
      WHERE datname = current_database() AND usename = 'gymtrack_runtime' AND wait_event = 'advisory'`;
    const count = row?.count as number | undefined;
    if ((count ?? 0) >= expected) return true;
  }
  return false;
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 3 });
  admin = harness.admin;
  database = harness.database;
  runtimeDatabases = harness.runtimeDatabases;

  // Owned synthetic fixtures: a second organization's Owner (the same role
  // name in another gym must be allowed) and a custom-role staff member.
  await admin`INSERT INTO auth.users VALUES (${rifOwnerUser}), (${customStaffUser})`;
  await admin`INSERT INTO app.staff_memberships
    (id,organization_id,auth_user_id,role,revoked_at)
    VALUES (${rifOwnerMembership},${rif},${rifOwnerUser},'owner',NULL)`;

  // Owned synthetic fixtures for the principal matrix: a revoked Owner
  // membership, a Platform Admin who also holds a live gym Owner membership
  // (in an organization of their own, because an organization has at most one
  // active Owner), and a custom-role staff member.
  await admin`INSERT INTO auth.users VALUES
    (${revokedOwnerUser}), (${platformOwnerUser}), (${customRoleStaffUser})`;
  await admin`INSERT INTO app.staff_memberships
    (id,organization_id,auth_user_id,role,revoked_at)
    VALUES (${revokedOwnerMembership},${atlas},${revokedOwnerUser},'owner','2020-01-01T00:00:00Z')`;
  await admin`INSERT INTO app.organizations(id,name,slug,status)
    VALUES (${platformOwnerOrganization},'Owner Platform','owner-platform-scope','active')`;
  await admin`INSERT INTO private.platform_admins(auth_user_id)
    VALUES (${platformOwnerUser})`;
  await admin`INSERT INTO app.staff_memberships
    (id,organization_id,auth_user_id,role,revoked_at)
    VALUES (${platformOwnerMembership},${platformOwnerOrganization},${platformOwnerUser},'owner',NULL)`;
  await admin`INSERT INTO app.staff_roles (id,organization_id,name,catalog_version)
    VALUES (${customRoleStaffRole},${atlas},'Custom role staff fixture',1)`;
  await admin`INSERT INTO app.staff_memberships
    (id,organization_id,auth_user_id,role,custom_role_id,revoked_at)
    VALUES (${customRoleStaffMembership},${atlas},${customRoleStaffUser},NULL,${customRoleStaffRole},NULL)`;

  const module = await Test.createTestingModule({
    controllers: [
      StaffRolesController,
      StaffController,
      MembersController,
      MembershipPlansController,
      MembershipsController,
      MembershipPeriodsController,
      PaymentsController,
    ],
    providers: [
      SupabaseJwtGuard,
      PlatformAdminService,
      { provide: DatabaseService, useValue: database },
      realCredentialGateProvider(database),
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: RbacRolloutState, useValue: rollout },
      {
        provide: StaffRolesReadService,
        useValue: new StaffRolesReadService(rollout, new CredentialGateService(database)),
      },
      {
        provide: StaffRolesWriteService,
        useValue: new StaffRolesWriteService(database, new AdminAuditService()),
      },
      { provide: StaffReadService, useValue: new StaffReadService(database) },
      { provide: StaffWriteService, useValue: new StaffWriteService(database) },
      { provide: MembershipPlansReadService, useValue: new MembershipPlansReadService(database, rollout) },
      { provide: MembershipPlansWriteService, useValue: {} },
      { provide: MembershipsReadService, useValue: new MembershipsReadService(database, rollout) },
      { provide: MembershipsWriteService, useValue: {} },
      { provide: MembershipPaymentService, useValue: {} },
      { provide: CoverageBatchService, useValue: {} },
      { provide: FinancialReadService, useValue: new FinancialReadService(database, rollout) },
      { provide: FinancialWriteService, useValue: {} },
      {
        provide: MembersReadService,
        useValue: new MembersReadService(database, rollout),
      },
      // The Members controller takes both services in its constructor, so the
      // module has to provide the write service even though this suite only
      // exercises the Member read route. It is constructed by hand, like the
      // other services here, so it does not depend on the container resolving
      // the database.
      {
        provide: MembersWriteService,
        useValue: new MembersWriteService(database, rollout),
      },
      { provide: RegisterAndCollectService, useValue: new RegisterAndCollectService(database, rollout) },
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

describe('Owner role management through real restricted-role PostgreSQL (GYM-82/84)', () => {
  it('connects through the real restricted runtime role', async () => {
    const roles = await database.db.execute(
      sql.raw('SELECT current_user, session_user'),
    );
    expect(roles[0]).toMatchObject({
      current_user: 'gymtrack_runtime',
      session_user: 'gymtrack_runtime',
    });
  });

  it('creates a role and stores exactly the submitted permission keys', async () => {
    const created = await api().post('/staff-roles', {
      name: '  Front desk  ',
      permissions: ['plans.read', 'members.read'],
    }).expect(201).expect('Cache-Control', 'private, no-store');

    expect(created.body).toMatchObject({
      organizationId: atlas,
      name: 'Front desk',
      catalogVersion: 1,
      permissions: ['members.read', 'plans.read'],
    });
    expect(typeof created.body.id).toBe('string');
    expect(Number.isFinite(Date.parse(created.body.createdAt))).toBe(true);
    // The creation timestamp is published as an ISO-8601 instant in UTC. The
    // create path writes it with a raw statement, which no ORM maps, so the
    // shape is pinned here: the value is the database's, not the driver's.
    expect(created.body.createdAt).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );

    const rows = await roleRows(atlas);
    const stored = rows.find((row) => row.id === created.body.id);
    expect(stored).toMatchObject({ name: 'Front desk', catalog_version: 1 });
    expect(await permissionRows(created.body.id)).toEqual([
      'members.read',
      'plans.read',
    ]);

    // Exactly one audit event, recorded in the same transaction.
    const audits = await auditRows(created.body.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_auth_user_id: id(11),
      event_type: 'staff_role.created',
      resource_type: 'staff_role',
    });
  });

  it('creates a default-deny role with no permission selected', async () => {
    const created = await api().post('/staff-roles', {
      name: 'Reception',
      permissions: [],
    }).expect(201);
    expect(created.body.permissions).toEqual([]);
    expect(await permissionRows(created.body.id)).toEqual([]);
    expect(await auditRows(created.body.id)).toHaveLength(1);
  });

  it('previews an exact permission replacement and commits it once with one audit', async () => {
    const created = await api().post('/staff-roles', {
      name: 'Edit preview fixture',
      permissions: ['members.read'],
    }).expect(201);
    const preview = await api().post(`/staff-roles/${created.body.id}/permission-edits`, {
      permissions: ['plans.read'],
    }).expect(201);
    expect(preview.body).toMatchObject({
      roleId: created.body.id,
      organizationId: atlas,
      sourceRevision: 1,
      proposedPermissions: ['plans.read'],
      added: ['plans.read'],
      removed: ['members.read'],
      affectedCount: 0,
      affectedStaff: [],
    });
    expect(await permissionRows(created.body.id)).toEqual(['members.read']);
    await api().post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
      intent: preview.body.intent,
    }).expect(201);
    expect(await permissionRows(created.body.id)).toEqual(['plans.read']);
    expect(await auditRows(created.body.id)).toHaveLength(2);
    await api().post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
      intent: preview.body.intent,
    }).expect(409);
    expect(await auditRows(created.body.id)).toHaveLength(2);
  });

  it('stores and confirms empty, single and multiple permission proposals as text arrays', async () => {
    for (const [index, proposed] of [[], ['plans.read'], ['members.read', 'plans.read']].entries()) {
      const created = await api().post('/staff-roles', {
        name: `Array proposal ${Date.now()} ${index}`,
        permissions: ['members.read'],
      }).expect(201);
      const preview = await api().post(`/staff-roles/${created.body.id}/permission-edits`, {
        permissions: proposed,
      }).expect(201);
      expect(preview.body.proposedPermissions).toEqual(proposed);
      await api().post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
        intent: preview.body.intent,
      }).expect(201);
      expect(await permissionRows(created.body.id)).toEqual(proposed);
    }
  });

  it('serializes competing confirmations on independent runtime connections', async () => {
    const created = await api().post('/staff-roles', {
      name: `Competing confirmation ${Date.now()}`,
      permissions: ['members.read'],
    }).expect(201);
    const preview = await api().post(`/staff-roles/${created.body.id}/permission-edits`, {
      permissions: ['plans.read'],
    }).expect(201);
    const pids = await Promise.all(runtimeDatabases.slice(1).map(async (db) => {
      const [row] = await db.db.execute(sql.raw('SELECT pg_backend_pid() AS pid'));
      return row['pid'];
    }));
    expect(new Set(pids).size).toBe(2);
    const release = await holdOrganizationMutex(atlas);
    let pending = 2;
    const confirmation = (db: DatabaseService) => new StaffRolesWriteService(db, new AdminAuditService())
      .confirmEdit({ id: id(11) }, atlas, created.body.id, { intent: preview.body.intent })
      .finally(() => { pending -= 1; });
    const results = [confirmation(runtimeDatabases[1]!), confirmation(runtimeDatabases[2]!)];
    let bothBlocked: boolean;
    try {
      bothBlocked = await waitForRuntimeAdvisoryWaiters(2, () => pending > 0);
    } finally {
      await release();
    }
    expect(bothBlocked!).toBe(true);
    const settled = await Promise.allSettled(results);
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(await permissionRows(created.body.id)).toEqual(['plans.read']);
    expect(await auditRows(created.body.id)).toHaveLength(2);
  });

  it('serializes an edit with staff deactivation on separate runtime connections', async () => {
    const created = await api().post('/staff-roles', { name: `Edit deactivate ${Date.now()}`, permissions: ['members.read'] }).expect(201);
    const user = id(230), membership = id(231), assignment = id(232);
    await admin`INSERT INTO auth.users VALUES (${user})`;
    await admin`INSERT INTO app.staff_memberships (id, organization_id, auth_user_id, role, custom_role_id, revoked_at)
      VALUES (${membership}, ${atlas}, ${user}, NULL, ${created.body.id}, NULL)`;
    await admin`INSERT INTO app.site_assignments (id, organization_id, staff_membership_id, site_id)
      VALUES (${assignment}, ${atlas}, ${membership}, ${atlasOne})`;
    const preview = await api().post(`/staff-roles/${created.body.id}/permission-edits`, { permissions: ['plans.read'] }).expect(201);
    const release = await holdOrganizationMutex(atlas);
    let pending = 2;
    const edit = new StaffRolesWriteService(runtimeDatabases[1]!, new AdminAuditService())
      .confirmEdit({ id: id(11) }, atlas, created.body.id, { intent: preview.body.intent }).finally(() => { pending -= 1; });
    const deactivate = new StaffWriteService(runtimeDatabases[2]!).deactivate({ id: id(11) }, atlas, membership)
      .finally(() => { pending -= 1; });
    let bothBlocked: boolean;
    try { bothBlocked = await waitForRuntimeAdvisoryWaiters(2, () => pending > 0); }
    finally { await release(); }
    expect(bothBlocked!).toBe(true);
    const results = await Promise.allSettled([edit, deactivate]);
    expect(results[1]?.status).toBe('fulfilled');
    const [staff] = await admin`SELECT revoked_at FROM app.staff_memberships WHERE id = ${membership}`;
    expect(staff?.revoked_at).not.toBeNull();
    const [revision] = await admin`SELECT edit_revision FROM app.staff_roles WHERE id = ${created.body.id}`;
    expect([1, 2]).toContain(revision?.edit_revision);
    expect(await permissionRows(created.body.id)).toEqual(revision?.edit_revision === 2 ? ['plans.read'] : ['members.read']);
  });

  it('rechecks the impact snapshot when an assignment changes during a waiting confirmation', async () => {
    const created = await api().post('/staff-roles', { name: `Edit assignment ${Date.now()}`, permissions: ['members.read'] }).expect(201);
    const user = id(233), membership = id(234), assignment = id(235);
    await admin`INSERT INTO auth.users VALUES (${user})`;
    await admin`INSERT INTO app.staff_memberships (id, organization_id, auth_user_id, role, custom_role_id, revoked_at)
      VALUES (${membership}, ${atlas}, ${user}, NULL, ${created.body.id}, NULL)`;
    await admin`INSERT INTO app.site_assignments (id, organization_id, staff_membership_id, site_id)
      VALUES (${assignment}, ${atlas}, ${membership}, ${atlasOne})`;
    const preview = await api().post(`/staff-roles/${created.body.id}/permission-edits`, { permissions: [] }).expect(201);
    const release = await holdOrganizationMutex(atlas);
    let pending = true;
    const edit = new StaffRolesWriteService(runtimeDatabases[1]!, new AdminAuditService())
      .confirmEdit({ id: id(11) }, atlas, created.body.id, { intent: preview.body.intent })
      .finally(() => { pending = false; });
    let blocked: boolean;
    try {
      blocked = await waitForRuntimeAdvisoryWaiters(1, () => pending);
      expect(blocked).toBe(true);
      await admin`UPDATE app.site_assignments SET site_id = ${atlasTwo} WHERE id = ${assignment}`;
    } finally { await release(); }
    await expect(edit).rejects.toMatchObject({ response: { code: 'BUSINESS_CONFLICT' } });
    expect(await permissionRows(created.body.id)).toEqual(['members.read']);
    expect(await auditRows(created.body.id)).toHaveLength(1);
  });

  it('does not let an Atlas mutex block an independent Rif role preview', async () => {
    const role = await api('rifOwner', rif).post('/staff-roles', { name: `Rif independent ${Date.now()}`, permissions: [] }).expect(201);
    const release = await holdOrganizationMutex(atlas);
    let pending = true;
    const preview = new StaffRolesWriteService(runtimeDatabases[1]!, new AdminAuditService())
      .previewEdit({ id: rifOwnerUser }, rif, role.body.id, { permissions: ['members.read'] })
      .finally(() => { pending = false; });
    let atlasBlockedRif: boolean;
    try {
      atlasBlockedRif = await waitForRuntimeAdvisoryWaiters(1, () => pending);
      if (!atlasBlockedRif) await preview;
    } finally { await release(); }
    expect(atlasBlockedRif!).toBe(false);
    await preview;
  });

  it('rejects stale, cross-actor, cross-role and unknown confirmation intents', async () => {
    const created = await api().post('/staff-roles', {
      name: `Bound confirmation ${Date.now()}`,
      permissions: ['members.read'],
    }).expect(201);
    const otherRole = await api().post('/staff-roles', {
      name: `Other confirmation ${Date.now()}`,
      permissions: [],
    }).expect(201);
    const first = await api().post(`/staff-roles/${created.body.id}/permission-edits`, {
      permissions: ['plans.read'],
    }).expect(201);
    const stale = await api().post(`/staff-roles/${created.body.id}/permission-edits`, {
      permissions: ['members.read', 'plans.read'],
    }).expect(201);

    await api('manager').post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
      intent: first.body.intent,
    }).expect(403);
    await api().post(`/staff-roles/${otherRole.body.id}/permission-edits/confirm`, {
      intent: first.body.intent,
    }).expect(409).expect(conflictBody);
    await api('owner', rif).post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
      intent: first.body.intent,
    }).expect(403).expect(forbiddenBody);
    await api().post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
      intent: id(9999),
    }).expect(409).expect(conflictBody);
    await api().post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
      intent: first.body.intent,
    }).expect(201);
    await api().post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
      intent: stale.body.intent,
    }).expect(409).expect(conflictBody);
    expect(await permissionRows(created.body.id)).toEqual(['plans.read']);
    expect(await auditRows(created.body.id)).toHaveLength(2);
  });

  it('rejects a confirmation if its persisted proposal has been tampered with', async () => {
    const created = await api().post('/staff-roles', {
      name: `Tampered proposal ${Date.now()}`,
      permissions: ['members.read'],
    }).expect(201);
    const preview = await api().post(`/staff-roles/${created.body.id}/permission-edits`, {
      permissions: ['plans.read'],
    }).expect(201);
    await admin`UPDATE private.staff_role_edit_intents SET proposed_permissions = ARRAY['unknown.key']::text[]
      WHERE id = ${preview.body.intent}`;
    await api().post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
      intent: preview.body.intent,
    }).expect(409).expect(conflictBody);
    expect(await permissionRows(created.body.id)).toEqual(['members.read']);
    expect(await auditRows(created.body.id)).toHaveLength(1);
  });

  it('rechecks Owner membership and organization status between preview and confirm', async () => {
    const created = await api().post('/staff-roles', {
      name: `Lifecycle edit ${Date.now()}`,
      permissions: ['members.read'],
    }).expect(201);
    const inactivePreview = await api().post(`/staff-roles/${created.body.id}/permission-edits`, {
      permissions: ['plans.read'],
    }).expect(201);
    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${atlas}`;
    try {
      await api().post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
        intent: inactivePreview.body.intent,
      }).expect(409).expect(inactiveBody);
    } finally {
      await admin`UPDATE app.organizations SET status = 'active' WHERE id = ${atlas}`;
    }
    expect(await permissionRows(created.body.id)).toEqual(['members.read']);

    const revokedPreview = await api().post(`/staff-roles/${created.body.id}/permission-edits`, {
      permissions: ['plans.read'],
    }).expect(201);
    await admin`UPDATE app.staff_memberships SET revoked_at = clock_timestamp() WHERE id = ${id(32)}`;
    try {
      await api().post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
        intent: revokedPreview.body.intent,
      }).expect(403).expect(forbiddenBody);
    } finally {
      await admin`UPDATE app.staff_memberships SET revoked_at = NULL WHERE id = ${id(32)}`;
    }
    expect(await permissionRows(created.body.id)).toEqual(['members.read']);
    expect(await auditRows(created.body.id)).toHaveLength(1);
  });

  it('revokes each exercised read action independently while retaining sibling grants', async () => {
    await admin`INSERT INTO auth.users VALUES (${permissionEditStaffUser})`;
    const created = await api().post('/staff-roles', {
      name: `Multi-domain edit ${Date.now()}`,
      permissions: ['members.read', 'plans.read', 'memberships.read', 'periods.read', 'payments.read'],
    }).expect(201);
    await admin`INSERT INTO app.staff_memberships
      (id, organization_id, auth_user_id, role, custom_role_id, revoked_at)
      VALUES (${permissionEditStaffMembership}, ${atlas}, ${permissionEditStaffUser}, NULL, ${created.body.id}, NULL)`;
    await admin`INSERT INTO app.site_assignments
      (id, organization_id, staff_membership_id, site_id)
      VALUES (${permissionEditStaffAssignment}, ${atlas}, ${permissionEditStaffMembership}, ${atlasOne})`;
    for (const path of ['/membership-plans', '/memberships', '/membership-periods', '/payments']) {
      await api('permissionEditStaff').get(path).expect(200);
    }

    const targets = [
      { key: 'members.read', denied: ['/members'], retained: ['/membership-plans'] },
      { key: 'plans.read', denied: ['/membership-plans'], retained: ['/members'] },
      { key: 'memberships.read', denied: ['/memberships'], retained: ['/members', '/membership-plans'] },
      { key: 'periods.read', denied: ['/membership-periods', '/payments'], retained: ['/memberships'] },
      { key: 'payments.read', denied: ['/payments'], retained: ['/membership-periods'] },
    ];
    for (const target of targets) {
      const preview = await api().post(`/staff-roles/${created.body.id}/permission-edits`, {
        permissions: ['members.read', 'plans.read', 'memberships.read', 'periods.read', 'payments.read']
          .filter((key) => key !== target.key),
      }).expect(201);
      await api().post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
        intent: preview.body.intent,
      }).expect(201);
      for (const path of target.denied) {
        const response = await api('permissionEditStaff').get(path).expect(403);
        expect(response.body).toEqual(forbiddenBody);
      }
      for (const path of target.retained) await api('permissionEditStaff').get(path).expect(200);
    }
  });

  it('rolls back permissions, revision and intent consumption when the audit fails', async () => {
    const created = await api().post('/staff-roles', {
      name: 'Edit rollback fixture',
      permissions: ['members.read'],
    }).expect(201);
    const preview = await api().post(`/staff-roles/${created.body.id}/permission-edits`, {
      permissions: ['plans.read'],
    }).expect(201);
    await admin`REVOKE INSERT ON private.audit_events FROM gymtrack_runtime`;
    try {
      await api().post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
        intent: preview.body.intent,
      }).expect(403);
    } finally {
      await admin`GRANT INSERT ON private.audit_events TO gymtrack_runtime`;
    }
    expect(await permissionRows(created.body.id)).toEqual(['members.read']);
    expect(await auditRows(created.body.id)).toHaveLength(1);
    const [revision] = await admin`SELECT edit_revision FROM app.staff_roles WHERE id = ${created.body.id}`;
    expect(revision?.edit_revision).toBe(1);

    // The failed transaction also rolled back consumption, so the same
    // reviewed intent can be retried after the underlying failure is fixed.
    await api().post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
      intent: preview.body.intent,
    }).expect(201);
    expect(await permissionRows(created.body.id)).toEqual(['plans.read']);
    expect(await auditRows(created.body.id)).toHaveLength(2);
  });

  it('rejects an expired intent without changing the role', async () => {
    const created = await api().post('/staff-roles', {
      name: 'Expired edit fixture',
      permissions: ['members.read'],
    }).expect(201);
    const preview = await api().post(`/staff-roles/${created.body.id}/permission-edits`, {
      permissions: [],
    }).expect(201);
    await admin`UPDATE private.staff_role_edit_intents SET expires_at = clock_timestamp() - interval '1 second'
      WHERE id = ${preview.body.intent}`;
    await api().post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
      intent: preview.body.intent,
    }).expect(409).expect(conflictBody);
    expect(await permissionRows(created.body.id)).toEqual(['members.read']);
    expect(await auditRows(created.body.id)).toHaveLength(1);
  });

  it('invalidates a preview when an employee site assignment changes', async () => {
    const created = await api().post('/staff-roles', {
      name: 'Impact snapshot fixture',
      permissions: ['members.read'],
    }).expect(201);
    await admin`INSERT INTO auth.users VALUES (${editImpactStaffUser})`;
    await admin`INSERT INTO app.staff_memberships
      (id, organization_id, auth_user_id, role, custom_role_id, revoked_at)
      VALUES (${editImpactStaffMembership}, ${atlas}, ${editImpactStaffUser}, NULL, ${created.body.id}, NULL)`;
    await admin`INSERT INTO app.site_assignments
      (id, organization_id, staff_membership_id, site_id)
      VALUES (${editImpactStaffAssignment}, ${atlas}, ${editImpactStaffMembership}, ${atlasOne})`;

    const preview = await api().post(`/staff-roles/${created.body.id}/permission-edits`, {
      permissions: [],
    }).expect(201);
    expect(preview.body).toMatchObject({
      affectedCount: 1,
      affectedStaff: [{ membershipId: editImpactStaffMembership, siteIds: [atlasOne] }],
    });
    expect(preview.body.affectedStaff[0]).not.toHaveProperty('authUserId');

    await admin`UPDATE app.site_assignments SET revoked_at = clock_timestamp()
      WHERE id = ${editImpactStaffAssignment}`;
    await api().post(`/staff-roles/${created.body.id}/permission-edits/confirm`, {
      intent: preview.body.intent,
    }).expect(409).expect(conflictBody);
    expect(await permissionRows(created.body.id)).toEqual(['members.read']);
    expect(await auditRows(created.body.id)).toHaveLength(1);
  });

  it('answers a repeated normalized name with a stable conflict and no second role', async () => {
    const before = await roleRows(atlas);
    await api().post('/staff-roles', { name: 'Reception', permissions: [] })
      .expect(409).expect(conflictBody);
    // Case- and whitespace-insensitive, exactly like the database index.
    await api().post('/staff-roles', { name: '  reception ', permissions: [] })
      .expect(409).expect(conflictBody);
    expect((await roleRows(atlas)).length).toBe(before.length);
  });

  it('lets two concurrent creations of the same name produce one role and one conflict', async () => {
    const name = `Concurrent ${Date.now()}`;
    const [first, second] = await Promise.all([
      api().post('/staff-roles', { name, permissions: ['members.read'] }),
      api().post('/staff-roles', { name, permissions: [] }),
    ]);
    const statuses = [first.status, second.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const rows = await admin`SELECT id FROM app.staff_roles WHERE name = ${name}`;
    expect(rows).toHaveLength(1);
    const roleId = rows[0]!.id as string;
    // The loser wrote nothing: no second grant set and no second audit event.
    expect(await auditRows(roleId)).toHaveLength(1);
  });

  it('allows the same normalized name in another organization', async () => {
    const created = await api('rifOwner', rif)
      .post('/staff-roles', { name: 'Front desk', permissions: ['members.read'] })
      .expect(201);
    expect(created.body.organizationId).toBe(rif);
    const rows = await roleRows(rif);
    expect(rows.some((row) => row.name === 'Front desk')).toBe(true);
  });

  it('denies every principal without a live Owner membership', async () => {
    const before = await roleRows(atlas);
    for (const token of [
      'manager',
      'dualManager',
      'platformOnly',
      'revokedManager',
      'noStaff',
    ]) {
      await api(token).post('/staff-roles', { name: 'Denied', permissions: [] })
        .expect(403).expect(forbiddenBody);
      await api(token).get('/staff-roles').expect(403);
      await api(token).get('/staff-roles/permissions').expect(403);
      await api(token).post(`/staff-roles/${id(999)}/permission-edits`, { permissions: [] })
        .expect(403).expect(forbiddenBody);
      await api(token).post(`/staff-roles/${id(999)}/permission-edits/confirm`, { intent: id(998) })
        .expect(403).expect(forbiddenBody);
    }
    expect((await roleRows(atlas)).length).toBe(before.length);
  });

  it('denies a revoked Owner membership on every route', async () => {
    // The membership row still says 'owner', but it is revoked. The live
    // membership is the entitlement, so a revoked one grants nothing — and the
    // denial happens before any lookup, so no role id is disclosed.
    const before = await roleRows(atlas);
    await api('revokedOwner').get('/staff-roles').expect(403).expect(forbiddenBody);
    await api('revokedOwner').get('/staff-roles/permissions').expect(403).expect(forbiddenBody);
    await api('revokedOwner').get(`/staff-roles/${id(999)}`).expect(403).expect(forbiddenBody);
    await api('revokedOwner')
      .post('/staff-roles', { name: 'Revoked owner role', permissions: [] })
      .expect(403).expect(forbiddenBody);
    await api('revokedOwner').post(`/staff-roles/${id(999)}/permission-edits`, { permissions: [] })
      .expect(403).expect(forbiddenBody);
    await api('revokedOwner').post(`/staff-roles/${id(999)}/permission-edits/confirm`, { intent: id(998) })
      .expect(403).expect(forbiddenBody);
    expect((await roleRows(atlas)).length).toBe(before.length);
  });

  it('denies a custom-role staff member on every route', async () => {
    // A custom role grants catalogue actions, never role administration: the
    // role directory is structurally ungrantable.
    const before = await roleRows(atlas);
    await api('customRoleStaff').get('/staff').expect(403).expect(forbiddenBody);
    await api('customRoleStaff').get('/staff-roles').expect(403).expect(forbiddenBody);
    await api('customRoleStaff').get('/staff-roles/permissions').expect(403).expect(forbiddenBody);
    await api('customRoleStaff').get(`/staff-roles/${id(999)}`).expect(403).expect(forbiddenBody);
    await api('customRoleStaff')
      .post('/staff-roles', { name: 'Custom role staff role', permissions: [] })
      .expect(403).expect(forbiddenBody);
    await api('customRoleStaff').post(`/staff-roles/${id(999)}/permission-edits`, { permissions: [] })
      .expect(403).expect(forbiddenBody);
    await api('customRoleStaff').post(`/staff-roles/${id(999)}/permission-edits/confirm`, { intent: id(998) })
      .expect(403).expect(forbiddenBody);
    expect((await roleRows(atlas)).length).toBe(before.length);
  });

  it('allows a Platform Admin who holds a live gym Owner membership', async () => {
    // Authorized by the membership, not by the platform-admin label: the
    // platform capability alone grants nothing (see 'platformOnly' above),
    // and the live Owner membership is what opens this organization.
    const list = await api('platformOwner', platformOwnerOrganization)
      .get('/staff-roles').expect(200);
    expect(list.body.items).toEqual([]);
    await api('platformOwner', platformOwnerOrganization)
      .get('/staff-roles/permissions').expect(200);

    const created = await api('platformOwner', platformOwnerOrganization)
      .post('/staff-roles', { name: 'Platform owner role', permissions: ['members.read'] })
      .expect(201);
    expect(created.body.organizationId).toBe(platformOwnerOrganization);
    expect(created.body.permissions).toEqual(['members.read']);

    const detail = await api('platformOwner', platformOwnerOrganization)
      .get(`/staff-roles/${created.body.id}`).expect(200);
    expect(detail.body.id).toBe(created.body.id);
    expect(detail.body.permissions).toEqual(['members.read']);
  });

  it('never treats the organization header as entitlement', async () => {
    const before = (await roleRows(rif)).length;
    await api('owner', rif).get('/staff-roles').expect(403).expect(forbiddenBody);
    await api('owner', rif).post('/staff-roles', { name: 'Forged', permissions: [] })
      .expect(403).expect(forbiddenBody);
    await api('owner', id(999)).get('/staff-roles').expect(403);
    expect((await roleRows(rif)).length).toBe(before);
  });

  it('allows the suspended owner to read roles', async () => {
    const response = await api('suspendedOwner', suspendedOrg).get('/staff-roles').expect(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
  });

  it('refuses to create in an inactive or provisioning organization', async () => {
    // The rows of both organizations are captured before the requests, so the
    // refusal can be shown to have written nothing.
    const suspendedBefore = await roleRows(suspendedOrg);
    const provisioningBefore = await roleRows(provisioningOrg);

    const suspended = await api('suspendedOwner', suspendedOrg)
      .post('/staff-roles', { name: 'Suspended', permissions: [] })
      .expect(409);
    expect(suspended.body).toEqual(inactiveBody);

    const provisioning = await api('provisioningOwner', provisioningOrg)
      .post('/staff-roles', { name: 'Provisioning', permissions: [] })
      .expect(409);
    expect(provisioning.body).toEqual(inactiveBody);

    // Neither organization gained a role: a read-only organization refuses the
    // write before it reaches the database.
    expect(await roleRows(suspendedOrg)).toEqual(suspendedBefore);
    expect(await roleRows(provisioningOrg)).toEqual(provisioningBefore);
  });

  it('never discloses another organization role', async () => {
    const foreign = await roleRows(rif);
    const foreignId = foreign[0]!.id;
    const response = await api().get(`/staff-roles/${foreignId}`).expect(404);
    expect(response.body).toEqual(notFoundBody);
    const absent = await api().get(`/staff-roles/${id(999)}`).expect(404);
    expect(absent.body).toEqual(response.body);
  });

  it('lists only this organization roles, in a stable order with a hasMore page', async () => {
    const list = await api().get('/staff-roles?limit=2&offset=0').expect(200);
    expect(list.body.limit).toBe(2);
    expect(list.body.offset).toBe(0);
    expect(typeof list.body.hasMore).toBe('boolean');
    for (const item of list.body.items) {
      expect(item.organizationId).toBe(atlas);
      expect(Array.isArray(item.permissions)).toBe(true);
      // The listed timestamp is published in the same shape the create path
      // publishes.
      expect(item.createdAt).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      );
      expect(Object.keys(item).sort()).toEqual([
        'catalogVersion',
        'createdAt',
        'id',
        'name',
        'organizationId',
        'permissions',
      ]);
    }
    const second = await api().get('/staff-roles?limit=2&offset=2').expect(200);
    const firstIds = list.body.items.map((item: { id: string }) => item.id);
    const secondIds = second.body.items.map((item: { id: string }) => item.id);
    expect(firstIds.filter((value: string) => secondIds.includes(value))).toEqual([]);
  });

  it('reports the permission catalogue with implementation and activation states', async () => {
    const catalogue = await api().get('/staff-roles/permissions').expect(200);
    expect(catalogue.body.catalogVersion).toBe(1);
    const byKey = new Map<string, Record<string, unknown>>(
      catalogue.body.items.map((item: Record<string, unknown>) => [
        item.key as string,
        item,
      ]),
    );
    expect(byKey.get('members.read')).toMatchObject({
      grantable: true,
      implemented: true,
      activated: true,
    });
    // The fixture activates plans.read, so its metadata must agree with the
    // same rollout and implementation inputs used by the API.
    expect(byKey.get('plans.read')).toMatchObject({
      grantable: true,
      implemented: true,
      activated: isImplementedAction('plans.read') && rollout.isActionEnabled('plans.read'),
    });
    // Grantable in the catalogue, but whether an implemented route binds the
    // action is the implemented-action registry's answer, not a hardcoded
    // expectation: GYM-92 binds the membership actions when it integrates.
    const membershipsImplemented = isImplementedAction('memberships.read');
    expect(byKey.get('memberships.read')).toMatchObject({
      grantable: true,
      implemented: membershipsImplemented,
      activated:
        membershipsImplemented && rollout.isActionEnabled('memberships.read'),
    });
    // Owner-locked actions are never storable.
    expect(byKey.get('plans.create')).toMatchObject({
      grantable: false,
      implemented: false,
      activated: false,
    });
    // #843 adds only a read-only cash handover key; confirmation and reopening remain owner-only.
    expect(byKey.get('cash.handover.read')).toMatchObject({grantable:true,implemented:true});
    for (const key of byKey.keys()) {
      if (key === 'cash.handover.read') continue;
      expect(key).not.toMatch(/cash|reversal|roles?\.|staff\./);
    }
    expect(byKey.has('cash.handover.confirm')).toBe(false);
    expect(byKey.has('cash.handover.reopen')).toBe(false);
  });

  it('reports what each operation needs and what it may not do', async () => {
    const catalogue = await api().get('/staff-roles/permissions').expect(200);
    const byKey = new Map<string, Record<string, unknown>>(
      catalogue.body.items.map((item: Record<string, unknown>) => [
        item.key as string,
        item,
      ]),
    );

    // The member writes read the affected row back, so they need the read.
    expect(byKey.get('members.create')).toMatchObject({
      requires: ['members.read'],
      limitation: null,
    });
    expect(byKey.get('members.update')).toMatchObject({
      requires: ['members.read'],
      limitation: null,
    });
    // The membership creation reads the Member and the Plan it names.
    expect(byKey.get('memberships.create')).toMatchObject({
      requires: ['memberships.read', 'members.read', 'plans.read'],
      limitation: null,
    });
    // The membership update is limited to the recorded status for a custom
    // role, and it needs the read it echoes back.
    const update = byKey.get('memberships.update');
    expect(update).toMatchObject({ requires: ['memberships.read'] });
    expect(update?.limitation).toMatch(/status/i);
    expect(update?.limitation).toMatch(/plan or a date correction is refused/i);

    // Every action publishes a requirement, and only real catalogue keys are
    // named as prerequisites.
    for (const [key, item] of byKey) {
      expect(Array.isArray(item.requires)).toBe(true);
      expect(item.requires).not.toContain(key);
      for (const required of item.requires as string[]) {
        expect(byKey.has(required)).toBe(true);
      }
      expect(
        item.limitation === null || typeof item.limitation === 'string',
      ).toBe(true);
    }
  });

  it('rolls the role, the grants and the audit event back when a grant write fails', async () => {
    const before = await roleRows(atlas);
    const auditsBefore =
      await admin`SELECT count(*)::int AS count FROM private.audit_events`;
    // The grant privilege is removed for the length of this request only. The
    // restore runs even when the request's outcome is not the expected one, so
    // a failure here can never leave the runtime without the grant for the
    // rest of the suite and turn unrelated cases into false failures.
    await admin`REVOKE INSERT (staff_role_id, permission_key)
      ON app.staff_role_permissions FROM gymtrack_runtime`;
    try {
      await api().post('/staff-roles', {
        name: `Rollback ${Date.now()}`,
        permissions: ['members.read'],
      }).expect(403).expect(forbiddenBody);
    } finally {
      await admin`GRANT INSERT (staff_role_id, permission_key)
        ON app.staff_role_permissions TO gymtrack_runtime`;
    }

    expect((await roleRows(atlas)).length).toBe(before.length);
    const auditsAfter =
      await admin`SELECT count(*)::int AS count FROM private.audit_events`;
    expect(auditsAfter[0]?.count).toBe(auditsBefore[0]?.count);
  });

  it('rolls the role, the grants and the audit event back when the audit write fails', async () => {
    const before = await roleRows(atlas);
    const auditsBefore =
      await admin`SELECT count(*)::int AS count FROM private.audit_events`;
    // The audit privilege is restored in a finally block for the same reason:
    // a failed expectation must not leave the runtime unable to write an audit
    // event for the rest of the suite.
    await admin`REVOKE INSERT ON private.audit_events FROM gymtrack_runtime`;
    try {
      await api().post('/staff-roles', {
        name: `Audit rollback ${Date.now()}`,
        permissions: ['members.read'],
      }).expect(403).expect(forbiddenBody);
    } finally {
      await admin`GRANT INSERT ON private.audit_events TO gymtrack_runtime`;
    }

    expect((await roleRows(atlas)).length).toBe(before.length);
    const auditsAfter =
      await admin`SELECT count(*)::int AS count FROM private.audit_events`;
    expect(auditsAfter[0]?.count).toBe(auditsBefore[0]?.count);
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
 * whose verified identity is supplied by hand, then roll back.
 */
async function runtimeProbe<T>(
  actorAuthUserId: string,
  run: (tx: ProbeSql) => Promise<T>,
): Promise<T> {
  let value!: T;
  await admin
    .begin(async (tx) => {
      await tx`SET LOCAL ROLE gymtrack_runtime`;
      await tx`SELECT set_config('gymtrack.auth_user_id', ${actorAuthUserId}, true)`;
      value = await run(tx as unknown as ProbeSql);
      throw new ProbeRollback();
    })
    .catch((error: unknown) => {
      if (!(error instanceof ProbeRollback)) throw error;
    });
  return value;
}

describe('database boundary of the role tables (GYM-82)', () => {
  it('keeps the member SELECT policies, FORCE RLS and every role constraint', async () => {
    const policies = await admin`SELECT tablename, policyname, cmd FROM pg_policies
      WHERE schemaname = 'app'
        AND tablename IN ('staff_roles', 'staff_role_permissions')
        AND policyname <> 'credential_gate_business_access'
      ORDER BY tablename, policyname`;
    expect(policies).toEqual([
      {
        tablename: 'staff_role_permissions',
        policyname: 'staff_role_permissions_member_select',
        cmd: 'SELECT',
      },
      {
        tablename: 'staff_role_permissions',
        policyname: 'staff_role_permissions_owner_edit_delete',
        cmd: 'DELETE',
      },
      {
        tablename: 'staff_role_permissions',
        policyname: 'staff_role_permissions_owner_edit_insert',
        cmd: 'INSERT',
      },
      {
        tablename: 'staff_role_permissions',
        policyname: 'staff_role_permissions_owner_insert',
        cmd: 'INSERT',
      },
      { tablename: 'staff_roles', policyname: 'staff_roles_member_select', cmd: 'SELECT' },
      { tablename: 'staff_roles', policyname: 'staff_roles_owner_insert', cmd: 'INSERT' },
      { tablename: 'staff_roles', policyname: 'staff_roles_owner_revision_update', cmd: 'UPDATE' },
    ]);

    const gatePolicies = await admin`SELECT tablename, policyname, cmd, permissive,
        (roles = ARRAY['gymtrack_runtime']::name[]) AS runtime_only,
        (qual LIKE '%credential_gate_allows_business_access%') AS gated_using,
        (with_check LIKE '%credential_gate_allows_business_access%') AS gated_check
      FROM pg_policies
      WHERE schemaname = 'app'
        AND tablename IN ('staff_roles', 'staff_role_permissions')
        AND policyname = 'credential_gate_business_access'
      ORDER BY tablename`;
    expect(gatePolicies).toEqual([
      {
        tablename: 'staff_role_permissions',
        policyname: 'credential_gate_business_access',
        cmd: 'ALL',
        permissive: 'RESTRICTIVE',
        runtime_only: true,
        gated_using: true,
        gated_check: true,
      },
      {
        tablename: 'staff_roles',
        policyname: 'credential_gate_business_access',
        cmd: 'ALL',
        permissive: 'RESTRICTIVE',
        runtime_only: true,
        gated_using: true,
        gated_check: true,
      },
    ]);

    const relations = await admin`SELECT relname, relrowsecurity, relforcerowsecurity
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'app'
        AND relname IN ('staff_roles', 'staff_role_permissions')`;
    expect(relations).toHaveLength(2);
    for (const relation of relations) {
      expect(relation.relrowsecurity).toBe(true);
      expect(relation.relforcerowsecurity).toBe(true);
    }

    const constraints = await admin`SELECT conname FROM pg_constraint
      WHERE conrelid IN ('app.staff_roles'::regclass, 'app.staff_role_permissions'::regclass)`;
    const names = constraints.map((row) => row.conname as string);
    for (const expected of [
      'staff_roles_name_check',
      'staff_roles_reserved_name_check',
      'staff_roles_catalog_version_check',
      'staff_roles_edit_revision_check',
      'staff_role_permissions_key_check',
      'staff_role_permissions_pkey',
      'staff_roles_pkey',
    ]) {
      expect(names).toContain(expected);
    }

    const indexes = await admin`SELECT indexname FROM pg_indexes
      WHERE schemaname = 'app' AND indexname = 'staff_roles_org_name_uidx'`;
    expect(indexes).toHaveLength(1);
  });

  it('grants the runtime only the edit revision, permission replacement and existing creation columns', async () => {
    const privileges = await admin`SELECT table_name, privilege_type, column_name
      FROM information_schema.column_privileges
      WHERE grantee = 'gymtrack_runtime'
        AND table_schema = 'app'
        AND table_name IN ('staff_roles', 'staff_role_permissions')
      ORDER BY table_name, privilege_type, column_name`;
    const summary = privileges.map(
      (row) => `${row.table_name}.${row.privilege_type}:${row.column_name}`,
    );
    expect(summary).toContain('staff_roles.INSERT:organization_id');
    expect(summary).toContain('staff_roles.INSERT:name');
    expect(summary).toContain('staff_roles.INSERT:catalog_version');
    expect(summary).toContain('staff_role_permissions.INSERT:staff_role_id');
    expect(summary).toContain('staff_role_permissions.INSERT:permission_key');
    expect(summary).toContain('staff_roles.SELECT:id');
    expect(summary).toContain('staff_role_permissions.SELECT:permission_key');
    expect(summary).toContain('staff_roles.UPDATE:edit_revision');
    expect(summary).not.toContain('staff_roles.UPDATE:name');
    // The role id and the timestamps stay the database's to generate.
    expect(summary).not.toContain('staff_roles.INSERT:id');
    expect(summary).not.toContain('staff_roles.INSERT:created_at');

    // The column-scoped grants above must not be a table-wide write in
    // disguise. The assertions above are not exhaustive over the summary:
    // they use `toContain` plus filters, and they never assert the absence of
    // `staff_role_permissions.INSERT:created_at`, so a table-level INSERT on
    // that table would still have looked like the grants proven above. Read
    // the table-level ACL of the restricted runtime role directly instead: it
    // may never insert or update a whole role row. Permission DELETE is the
    // one table-level edit grant and remains bounded by Owner RLS.
    const [tablePrivileges] = await admin`SELECT
      has_table_privilege('gymtrack_runtime', 'app.staff_roles', 'INSERT') AS roles_insert,
      has_table_privilege('gymtrack_runtime', 'app.staff_role_permissions', 'INSERT') AS permissions_insert,
      has_table_privilege('gymtrack_runtime', 'app.staff_roles', 'UPDATE') AS roles_update,
      has_table_privilege('gymtrack_runtime', 'app.staff_role_permissions', 'UPDATE') AS permissions_update,
      has_table_privilege('gymtrack_runtime', 'app.staff_roles', 'DELETE') AS roles_delete,
      has_table_privilege('gymtrack_runtime', 'app.staff_role_permissions', 'DELETE') AS permissions_delete`;
    expect(tablePrivileges).toEqual({
      roles_insert: false,
      permissions_insert: false,
      roles_update: false,
      permissions_update: false,
      roles_delete: false,
      permissions_delete: true,
    });
    const [columns] = await admin`SELECT
      has_column_privilege('gymtrack_runtime', 'app.staff_roles', 'edit_revision', 'UPDATE') AS revision_update,
      has_column_privilege('gymtrack_runtime', 'app.staff_roles', 'name', 'UPDATE') AS name_update`;
    expect(columns).toEqual({ revision_update: true, name_update: false });
  });

  it('keeps confirmation intents private, actor-bound and narrowly writable', async () => {
    const created = await api().post('/staff-roles', {
      name: `Intent boundary ${Date.now()}`,
      permissions: [],
    }).expect(201);
    const preview = await api().post(`/staff-roles/${created.body.id}/permission-edits`)
      .send({ permissions: ['members.read'] }).expect(201);
    const ownerRows = await runtimeProbe(id(11), (tx) => tx`
      SELECT id FROM private.staff_role_edit_intents WHERE id = ${preview.body.intent}`);
    const managerRows = await runtimeProbe(id(12), (tx) => tx`
      SELECT id FROM private.staff_role_edit_intents WHERE id = ${preview.body.intent}`);
    expect(ownerRows).toHaveLength(1);
    expect(managerRows).toEqual([]);

    const [relation] = await admin`SELECT relrowsecurity, relforcerowsecurity
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'private' AND relname = 'staff_role_edit_intents'`;
    expect(relation).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const [privileges] = await admin`SELECT
      has_table_privilege('gymtrack_runtime', 'private.staff_role_edit_intents', 'SELECT') AS can_select,
      has_table_privilege('gymtrack_runtime', 'private.staff_role_edit_intents', 'INSERT') AS table_insert,
      has_table_privilege('gymtrack_runtime', 'private.staff_role_edit_intents', 'UPDATE') AS table_update,
      has_column_privilege('gymtrack_runtime', 'private.staff_role_edit_intents', 'id', 'INSERT') AS id_insert,
      has_column_privilege('gymtrack_runtime', 'private.staff_role_edit_intents', 'consumed_at', 'UPDATE') AS consumed_update`;
    expect(privileges).toEqual({ can_select: true, table_insert: false, table_update: false, id_insert: true, consumed_update: true });
  });

  it('denies a runtime UPDATE and DELETE of a role', async () => {
    // The role rows are captured before either attempt, so the two refusals
    // can be shown to have changed nothing.
    const before = await roleRows(atlas);

    const updated = await runtimeProbe(id(11), (tx) =>
      tx`UPDATE app.staff_roles SET name = 'renamed' WHERE organization_id = ${atlas}`,
    ).catch((error: unknown) => error);
    expectDatabaseCode(updated, '42501');
    // The rename did not happen: every role still carries its own name.
    expect(await roleRows(atlas)).toEqual(before);

    const deleted = await runtimeProbe(id(11), (tx) =>
      tx`DELETE FROM app.staff_roles WHERE organization_id = ${atlas}`,
    ).catch((error: unknown) => error);
    expectDatabaseCode(deleted, '42501');
    // The delete did not happen either: the same roles are still there.
    expect(await roleRows(atlas)).toEqual(before);
  });

  it('denies a runtime grant against another organization role', async () => {
    const foreign = await roleRows(rif);
    const foreignId = foreign[0]!.id;
    // The foreign role holds only members.read, so the attempted grant is a
    // key it does NOT have: a grant that had been applied would show up in the
    // rows below, and the proof does not depend on the error code alone.
    const permissionsBefore = await permissionRows(foreignId);
    expect(permissionsBefore).not.toContain('plans.read');

    const denied = await runtimeProbe(id(11), (tx) =>
      tx`INSERT INTO app.staff_role_permissions (staff_role_id, permission_key)
        VALUES (${foreignId}, 'plans.read')`,
    ).catch((error: unknown) => error);
    expectDatabaseCode(denied, '42501');
    // The foreign role's grants are untouched: no grant was added, and none
    // was removed.
    expect(await permissionRows(foreignId)).toEqual(permissionsBefore);
  });

  it('allows a live Owner to add a permission to an existing role', async () => {
    // GYM-84 grants this narrow existing-role path to Owners. The database
    // still enforces the permission key check, row scope and Owner RLS policy.
    const created = await api().post('/staff-roles', {
      name: `Existing ${Date.now()}`,
      permissions: [],
    }).expect(201);
    const roleId = created.body.id as string;
    // Commit the Owner grant (a rollback probe would hide the written row and
    // make the assertion vacuous). The runtime identity is bound exactly as the
    // API binds it; the database policies still authorize row and column.
    await admin.begin(async (tx) => {
      await tx`SET LOCAL ROLE gymtrack_runtime`;
      await tx`SELECT set_config('gymtrack.auth_user_id', ${id(11)}, true)`;
      await tx`INSERT INTO app.staff_role_permissions (staff_role_id, permission_key)
        VALUES (${roleId}, 'members.read')`;
    });
    expect(await permissionRows(roleId)).toEqual(['members.read']);
  });

  it('denies a runtime role insert without a live Owner membership', async () => {
    // The role rows of the organizations the attempts name are captured
    // first, so every refusal can be shown to have written no role.
    const atlasBefore = await roleRows(atlas);
    const suspendedBefore = await roleRows(suspendedOrg);

    const byManager = await runtimeProbe(id(12), (tx) =>
      tx`INSERT INTO app.staff_roles (organization_id, name, catalog_version)
        VALUES (${atlas}, 'Manager made role', 1)`,
    ).catch((error: unknown) => error);
    expectDatabaseCode(byManager, '42501');
    expect(await roleRows(atlas)).toEqual(atlasBefore);

    const byPlatformAdmin = await runtimeProbe(id(14), (tx) =>
      tx`INSERT INTO app.staff_roles (organization_id, name, catalog_version)
        VALUES (${atlas}, 'Platform made role', 1)`,
    ).catch((error: unknown) => error);
    expectDatabaseCode(byPlatformAdmin, '42501');
    expect(await roleRows(atlas)).toEqual(atlasBefore);

    const inInactiveOrganization = await runtimeProbe(id(11), (tx) =>
      tx`INSERT INTO app.staff_roles (organization_id, name, catalog_version)
        VALUES (${suspendedOrg}, 'Inactive org role', 1)`,
    ).catch((error: unknown) => error);
    expectDatabaseCode(inInactiveOrganization, '42501');
    // The live Owner of another organization is still refused in an inactive
    // organization, and that organization gained no role either.
    expect(await roleRows(suspendedOrg)).toEqual(suspendedBefore);
    expect(await roleRows(atlas)).toEqual(atlasBefore);
  });
});

describe('existing behaviour the role slice must not break (GYM-82)', () => {
  it('resolves permission removals for an already-issued JWT on its next request', async () => {
    const created = await api().post('/staff-roles', {
      name: `Members only ${Date.now()}`,
      permissions: ['members.read'],
    }).expect(201);
    const roleId = created.body.id as string;

    await admin`INSERT INTO app.staff_memberships
      (id, organization_id, auth_user_id, role, custom_role_id, revoked_at)
      VALUES (${customStaffMembership}, ${atlas}, ${customStaffUser}, NULL, ${roleId}, NULL)`;
    await admin`INSERT INTO app.site_assignments
      (id, organization_id, staff_membership_id, site_id)
      VALUES (${customStaffAssignment}, ${atlas}, ${customStaffMembership}, ${atlasOne})`;

    // The stored grant is what the live evaluator resolves.
    const members = await api('customStaff', atlas).get('/members').expect(200);
    expect(
      members.body.items.map((item: { id: string }) => item.id),
    ).toContain(id(50));

    const preview = await api().post(`/staff-roles/${roleId}/permission-edits`, {
      permissions: [],
    }).expect(201);
    expect(preview.body).toMatchObject({
      removed: ['members.read'],
      affectedCount: 1,
      affectedStaff: [{ membershipId: customStaffMembership, siteIds: [atlasOne] }],
    });
    await api().post(`/staff-roles/${roleId}/permission-edits/confirm`, {
      intent: preview.body.intent,
    }).expect(201);
    expect(await permissionRows(roleId)).toEqual([]);
    expect(await auditRows(roleId)).toHaveLength(2);
    // The unchanged JWT is resolved against the new permission set.
    await api('customStaff', atlas).get('/members').expect(403).expect(forbiddenBody);
  });

  it('still deactivates staff through the GYM-85 path', async () => {
    const response = await api().post(`/staff/${id(33)}/deactivate`).expect(200);
    expect(response.body.changed).toBe(true);
    const audits = await admin`SELECT count(*)::int AS count FROM private.audit_events
      WHERE resource_id = ${id(33)}`;
    expect(audits[0]?.count).toBe(1);
  });

  it('keeps the protected Owner and the organizations intact', async () => {
    const owner = await admin`SELECT revoked_at FROM app.staff_memberships WHERE id = ${id(32)}`;
    expect(owner[0]?.revoked_at).toBeNull();
    const organizations = await admin`SELECT id, status FROM app.organizations
      WHERE id IN (${atlas}, ${rif}, ${suspendedOrg}, ${provisioningOrg}) ORDER BY id`;
    expect(organizations.map((row) => row.status)).toEqual([
      'active',
      'active',
      'suspended',
      'provisioning',
    ]);
    // The organization this suite owns for the platform-admin matrix is active
    // and stays that way.
    const owned = await admin`SELECT status FROM app.organizations
      WHERE id = ${platformOwnerOrganization}`;
    expect(owned[0]?.status).toBe('active');
  });
});
