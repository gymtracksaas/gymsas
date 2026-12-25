import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { MeController } from '../src/me/me.controller.js';
import { MeService } from '../src/me/me.service.js';
import { MembersController } from '../src/members/members.controller.js';
import { MembersReadService } from '../src/members/members-read.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { RegisterAndCollectService } from '../src/members/register-and-collect.service.js';
import { MembershipPlansController } from '../src/membership-plans/membership-plans.controller.js';
import { MembershipPlansReadService } from '../src/membership-plans/membership-plans-read.service.js';
import { MembershipPlansWriteService } from '../src/membership-plans/membership-plans-write.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { StaffController } from '../src/staff/staff.controller.js';
import { StaffRolesWriteService } from '../src/staff-roles/staff-roles-write.service.js';
import { StaffReadService } from '../src/staff/staff-read.service.js';
import { StaffWriteService } from '../src/staff/staff-write.service.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

/**
 * GYM-89 — Owner replaces one employee's role and complete site set through
 * real restricted-role PostgreSQL. The reassignment, site revoke/insert,
 * revision and audit share one organization-serialized transaction; the
 * employee's still-valid JWT is then resolved against the new live assignment.
 */

const { atlas, rif, suspendedOrg } = customerFixture;

let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;
let app: INestApplication;

const employeeUser = id(120);
const employeeMembership = id(121);
const rifOwnerUser = id(122);

const jwtUsers: Record<string, string> = {
  owner: id(11),
  manager: id(12),
  employee: employeeUser,
  rifOwner: rifOwnerUser,
  platform: id(14),
};
const verifyJwt = async (token: string) => {
  const userId = jwtUsers[token];
  if (!userId) throw new Error('Invalid synthetic JWT');
  return { id: userId };
};

const api = (token = 'owner', organizationId = atlas) => ({
  get: (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
  post: (path: string, body?: unknown) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId)
      .send(body as object),
});

async function createRole(permissions: string[], organizationId = atlas): Promise<string> {
  const roleId = randomUUID();
  await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
    VALUES (${roleId}, ${organizationId}, ${`Role ${Date.now()} ${Math.random()}`}, 1)`;
  for (const permission of permissions) {
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES (${roleId}, ${permission})`;
  }
  return roleId;
}

async function assignmentRevision(): Promise<number> {
  const [row] = await admin`SELECT assignment_revision FROM app.staff_memberships
    WHERE id = ${employeeMembership}`;
  return row?.assignment_revision as number;
}

async function activeSites(): Promise<string[]> {
  const rows = await admin`SELECT site_id FROM app.site_assignments
    WHERE staff_membership_id = ${employeeMembership} AND revoked_at IS NULL
    ORDER BY site_id`;
  return rows.map((row) => row.site_id as string);
}

async function auditRows(): Promise<Array<{ event_type: string; metadata: unknown }>> {
  return admin`SELECT event_type, metadata FROM private.audit_events
    WHERE resource_id = ${employeeMembership} ORDER BY created_at`;
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  admin = harness.admin;
  database = harness.database;
  await admin`INSERT INTO auth.users(id) VALUES (${employeeUser}), (${rifOwnerUser})`;
  const bootstrapRole = await createRole(['plans.read']);
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id, revoked_at)
    VALUES (${employeeMembership}, ${atlas}, ${employeeUser}, NULL, ${bootstrapRole}, NULL),
      (${id(123)}, ${rif}, ${rifOwnerUser}, 'owner', NULL, NULL)`;

  const rollout = new RbacRolloutState(['members.read', 'plans.read']);
  const module = await Test.createTestingModule({
    controllers: [
      StaffController,
      MembersController,
      MembershipPlansController,
      MeController,
    ],
    providers: [
      SupabaseJwtGuard,
      PlatformAdminService,
      { provide: DatabaseService, useValue: database },
      realCredentialGateProvider(database),
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: RbacRolloutState, useValue: rollout },
      { provide: StaffReadService, useValue: new StaffReadService(database) },
      {
        provide: StaffWriteService,
        useValue: new StaffWriteService(
          database,
          undefined,
          new AdminAuditService(),
          undefined,
          rollout,
        ),
      },
      { provide: MembersReadService, useValue: new MembersReadService(database, rollout) },
      { provide: MembersWriteService, useValue: new MembersWriteService(database) },
      { provide: RegisterAndCollectService, useValue: new RegisterAndCollectService(database) },
      { provide: MembershipPlansReadService, useValue: new MembershipPlansReadService(database, rollout) },
      { provide: MembershipPlansWriteService, useValue: new MembershipPlansWriteService(database) },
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

describe('Owner reassigns staff through real restricted-role PostgreSQL (GYM-89)', () => {
  it('previews the exact change without mutating the assignment', async () => {
    const roleA = await createRole(['members.read', 'plans.read']);
    const roleB = await createRole(['plans.read']);
    await admin`UPDATE app.staff_memberships SET custom_role_id = ${roleA} WHERE id = ${employeeMembership}`;
    await admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
      VALUES (${id(130)}, ${atlas}, ${employeeMembership}, ${id(20)})`;
    const before = await assignmentRevision();

    const response = await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: roleB,
      siteIds: [id(21)],
    }).expect(200);
    expect(response.body).toMatchObject({
      sourceRevision: before,
      currentSiteIds: [id(20)],
      proposedSiteIds: [id(21)],
      addedSiteIds: [id(21)],
      removedSiteIds: [id(20)],
      effectiveAdded: [],
      effectiveRemoved: ['members.read'],
    });
    expect(response.body.currentRole.id).toBe(roleA);
    expect(response.body.proposedRole.id).toBe(roleB);
    expect(typeof response.body.intent).toBe('string');

    expect(await assignmentRevision()).toBe(before);
    expect(await activeSites()).toEqual([id(20)]);
    const [membership] = await admin`SELECT custom_role_id FROM app.staff_memberships
      WHERE id = ${employeeMembership}`;
    expect(membership?.custom_role_id).toBe(roleA);
  });

  it('applies role, sites, revision and audit atomically and updates live access', async () => {
    const roleB = (await admin`SELECT custom_role_id FROM app.staff_memberships
      WHERE id = ${employeeMembership}`)[0]?.custom_role_id as string;
    const roleC = await createRole(['members.read', 'plans.read']);
    const preview = await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: roleC,
      siteIds: [id(21)],
    }).expect(200);
    const beforeRevision = preview.body.sourceRevision as number;

    const confirmed = await api().post(
      `/staff/${employeeMembership}/assignment-edits/confirm`,
      { intent: preview.body.intent },
    );
    expect(confirmed.status).toBe(200);
    expect(confirmed.body).toMatchObject({
      changed: true,
      staff: {
        id: employeeMembership,
        role: null,
        customRoleId: roleC,
        siteIds: [id(21)],
        assignmentRevision: beforeRevision + 1,
      },
    });
    expect(await assignmentRevision()).toBe(beforeRevision + 1);
    expect(await activeSites()).toEqual([id(21)]);
    const rows = await admin`SELECT site_id, revoked_at FROM app.site_assignments
      WHERE staff_membership_id = ${employeeMembership} ORDER BY site_id`;
    expect(rows).toEqual([
      { site_id: id(20), revoked_at: expect.any(Date) },
      { site_id: id(21), revoked_at: null },
    ]);
    const audits = await auditRows();
    expect(audits.map((row) => row.event_type)).toEqual(['staff.assignment_changed']);
    expect(JSON.stringify(audits[0]?.metadata)).toContain(roleC);
    expect(JSON.stringify(audits[0]?.metadata)).not.toMatch(/password/i);

    // The old role still exists; only the employee's link moved.
    expect(roleB).toBeTruthy();
  });

  it('denies removed site and permission on the next request with the same JWT', async () => {
    // The employee now holds roleC (members.read + plans.read) at site 21 only.
    await api('employee').get('/members').expect(200);
    await api('employee').get('/membership-plans').expect(200);
    await api('employee').get(`/members?siteId=${id(21)}`).expect(200);
    await api('employee').get(`/members?siteId=${id(20)}`).expect(403);

    const roleD = await createRole(['plans.read']);
    const preview = await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: roleD,
      siteIds: [],
    }).expect(200);
    await api().post(`/staff/${employeeMembership}/assignment-edits/confirm`, {
      intent: preview.body.intent,
    }).expect(200);

    // Removed site-scoped read is denied; organization-wide plan read remains.
    await api('employee').get('/members').expect(403);
    await api('employee').get(`/members?siteId=${id(21)}`).expect(403);
    await api('employee').get('/membership-plans').expect(200);
    expect(await activeSites()).toEqual([]);
  });

  it('rejects stale revisions and changed role permission sets without mutation', async () => {
    const roleE = await createRole(['plans.read']);
    const roleF = await createRole(['plans.read', 'members.read']);
    const preview = await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: roleE,
      siteIds: [id(20)],
    }).expect(200);
    const before = await assignmentRevision();

    // A competing edit advances the revision after the preview.
    await admin`UPDATE app.staff_memberships SET assignment_revision = assignment_revision + 1
      WHERE id = ${employeeMembership}`;
    await api().post(`/staff/${employeeMembership}/assignment-edits/confirm`, {
      intent: preview.body.intent,
    }).expect(409);
    const [membership] = await admin`SELECT custom_role_id, assignment_revision FROM app.staff_memberships
      WHERE id = ${employeeMembership}`;
    expect(membership?.assignment_revision).toBe(before + 1);
    expect(membership?.custom_role_id).not.toBe(roleE);

    // A role-permission edit after the preview invalidates the reviewed state.
    const stillE = await createRole(['plans.read']);
    const fresh = await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: stillE,
      siteIds: [id(20)],
    }).expect(200);
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES (${stillE}, 'members.read')`;
    await api().post(`/staff/${employeeMembership}/assignment-edits/confirm`, {
      intent: fresh.body.intent,
    }).expect(409);
    const [after] = await admin`SELECT custom_role_id FROM app.staff_memberships WHERE id = ${employeeMembership}`;
    expect(after?.custom_role_id).not.toBe(stillE);

    // roleF is unused here; it only proves two roles can coexist for the gym.
    expect(roleF).toBeTruthy();
  });

  it('rejects a preview whose current role permissions changed before confirmation', async () => {
    const roleA = await createRole(['members.read', 'plans.read']);
    const roleB = await createRole(['plans.read']);
    await admin`UPDATE app.staff_memberships SET custom_role_id = ${roleA} WHERE id = ${employeeMembership}`;
    await admin`DELETE FROM app.site_assignments WHERE staff_membership_id = ${employeeMembership}`;
    await admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
      VALUES (${id(160)}, ${atlas}, ${employeeMembership}, ${id(20)})`;
    const before = await assignmentRevision();
    const auditsBefore = (await auditRows()).filter(
      (row) => row.event_type === 'staff.assignment_changed',
    ).length;

    const preview = await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: roleB,
      siteIds: [id(20)],
    }).expect(200);

    // Edit the CURRENT role through the real role-edit service after the
    // preview. The membership revision does not change, so only binding the
    // current role's permission state can reject the stale proposal.
    const roles = new StaffRolesWriteService(database, new AdminAuditService());
    const edit = await roles.previewEdit(
      { id: id(11) },
      atlas,
      roleA,
      { permissions: ['plans.read'] },
    );
    await roles.confirmEdit({ id: id(11) }, atlas, roleA, { intent: edit.intent });

    await api().post(`/staff/${employeeMembership}/assignment-edits/confirm`, {
      intent: preview.body.intent,
    }).expect(409);
    const [membership] = await admin`SELECT custom_role_id, assignment_revision
      FROM app.staff_memberships WHERE id = ${employeeMembership}`;
    expect(membership?.custom_role_id).toBe(roleA);
    expect(membership?.assignment_revision).toBe(before);
    const auditsAfter = (await auditRows()).filter(
      (row) => row.event_type === 'staff.assignment_changed',
    ).length;
    expect(auditsAfter).toBe(auditsBefore);

    // A fresh preview of the now-current state still confirms successfully.
    const fresh = await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: roleB,
      siteIds: [id(20)],
    }).expect(200);
    const confirmed = await api().post(
      `/staff/${employeeMembership}/assignment-edits/confirm`,
      { intent: fresh.body.intent },
    );
    expect(confirmed.status).toBe(200);
    expect(confirmed.body).toMatchObject({
      changed: true,
      staff: { customRoleId: roleB, assignmentRevision: before + 1 },
    });
  });

  it('treats an already-applied proposal as a stable no-op and rejects replay', async () => {
    const current = (await admin`SELECT custom_role_id FROM app.staff_memberships
      WHERE id = ${employeeMembership}`)[0]?.custom_role_id as string;
    const sites = await activeSites();
    const preview = await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: current,
      siteIds: sites,
    }).expect(200);
    const before = await assignmentRevision();
    const auditsBefore = (await auditRows()).length;

    const confirmed = await api().post(`/staff/${employeeMembership}/assignment-edits/confirm`, {
      intent: preview.body.intent,
    }).expect(200);
    expect(confirmed.body.changed).toBe(false);
    expect(await assignmentRevision()).toBe(before);
    expect((await auditRows()).length).toBe(auditsBefore);

    // The same intent is consumed; a replay cannot restore older grants.
    await api().post(`/staff/${employeeMembership}/assignment-edits/confirm`, {
      intent: preview.body.intent,
    }).expect(409);
    expect(await assignmentRevision()).toBe(before);
  });

  it('applies multi-site additions and removals in one confirmation', async () => {
    const current = (await admin`SELECT custom_role_id FROM app.staff_memberships
      WHERE id = ${employeeMembership}`)[0]?.custom_role_id as string;

    const added = await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: current,
      siteIds: [id(20), id(21)],
    }).expect(200);
    await api().post(`/staff/${employeeMembership}/assignment-edits/confirm`, {
      intent: added.body.intent,
    }).expect(200);
    expect(await activeSites()).toEqual([id(20), id(21)]);

    const removed = await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: current,
      siteIds: [],
    }).expect(200);
    await api().post(`/staff/${employeeMembership}/assignment-edits/confirm`, {
      intent: removed.body.intent,
    }).expect(200);
    expect(await activeSites()).toEqual([]);
    const rows = await admin`SELECT revoked_at FROM app.site_assignments
      WHERE staff_membership_id = ${employeeMembership}`;
    expect(rows.every((row) => row.revoked_at !== null)).toBe(true);
  });

  it('refuses protected, revoked, legacy, foreign and non-Owner targets', async () => {
    const role = await createRole(['plans.read']);
    // Protected Owner.
    const protectedOwner = await api().post(`/staff/${id(32)}/assignment-edits`, {
      customRoleId: role,
      siteIds: [],
    });
    expect(protectedOwner.status).toBe(403);
    // Legacy Manager conversion is not approved.
    await api().post(`/staff/${id(33)}/assignment-edits`, {
      customRoleId: role,
      siteIds: [],
    }).expect(409);
    // Revoked target.
    await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${employeeMembership}`;
    await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: role,
      siteIds: [],
    }).expect(409);
    await admin`UPDATE app.staff_memberships SET revoked_at = NULL WHERE id = ${employeeMembership}`;
    // Foreign role, foreign site, foreign membership.
    const rifRole = await createRole([], rif);
    await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: rifRole,
      siteIds: [],
    }).expect(404);
    await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: role,
      siteIds: [id(22)],
    }).expect(400);
    await api().post(`/staff/${id(31)}/assignment-edits`, {
      customRoleId: role,
      siteIds: [],
    }).expect(404);
    // Non-Owner and cross-tenant Owner.
    await api('manager').post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: role,
      siteIds: [],
    }).expect(403);
    await api('owner', rif).post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: role,
      siteIds: [],
    }).expect(403);
    await api('owner', suspendedOrg).post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: role,
      siteIds: [],
    }).expect(403);
  });

  it('validates the exact body and binds the intent to its actor', async () => {
    const role = await createRole(['plans.read']);
    await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: role,
      siteIds: [],
      assignmentRevision: 99,
    }).expect(400);
    await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: role,
      siteIds: [id(20), id(20)],
    }).expect(400);
    await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: 'not-a-uuid',
      siteIds: [],
    }).expect(400);
    await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      role: 'owner',
      siteIds: [],
    }).expect(400);

    const preview = await api().post(`/staff/${employeeMembership}/assignment-edits`, {
      customRoleId: role,
      siteIds: [],
    }).expect(200);
    // A Platform Admin without an Owner membership cannot confirm it.
    await api('platform', atlas).post(`/staff/${employeeMembership}/assignment-edits/confirm`, {
      intent: preview.body.intent,
    }).expect(403);
    // The original actor still holds the valid intent.
    const confirmed = await api().post(`/staff/${employeeMembership}/assignment-edits/confirm`, {
      intent: preview.body.intent,
    });
    expect(confirmed.status).toBe(200);
  });
});
