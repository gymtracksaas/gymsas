import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { authorizeAction } from '../src/authorization/authorize-action.js';
import type { PermissionKey } from '../src/authorization/permission-catalog.js';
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
  memberApi,
} from './support/member-rbac-support.js';

const { atlas, rif, atlasOne, atlasTwo, atlasOwner, atlasManager, dualUser, platformOnly } =
  customerFixture;

// Dedicated synthetic identities for this suite, outside the shared fixture.
const customMember = id(80); // members.read, assigned Atlas One
const customNoGrant = id(81); // payments.read only
const customZeroSite = id(82); // members.read, no site assigned
const customTarget = id(83); // members.read, the GYM-85 deactivation target
const crossOrgUser = id(84);
const roleRead = id(90);
const roleNoGrant = id(91);
const rifRole = id(92);
const mRead = id(100);
const mNoGrant = id(101);
const mZeroSite = id(102);
const mTarget = id(103);

const membersReadOnly = new RbacRolloutState(['members.read']);
const disabledRollout = new RbacRolloutState();

let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;
/** The canary deployment: `members.read` activated. */
let app: INestApplication;
/** The deployed default: nothing activated. */
let disabledApp: INestApplication;

const jwtUsers: Record<string, string> = {
  customMember,
  customNoGrant,
  customZeroSite,
  customTarget,
  owner: atlasOwner,
  manager: atlasManager,
  dualManager: dualUser,
  platformOnly,
};const verifyJwt = async (token: string) => {
  const userId = jwtUsers[token];
  if (!userId) throw new Error('Invalid synthetic JWT');
  return { id: userId };
};


const api = memberApi;

/** Live decision from the shared evaluator inside the real identity transaction. */
const evaluateAction = (
  authUserId: string,
  request: Parameters<typeof authorizeAction>[2],
  rollout: RbacRolloutState = membersReadOnly,
) =>
  database.withIdentity(authUserId, (tx) =>
    authorizeAction(tx, { authUserId }, request, rollout),
  );


beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  admin = harness.admin;
  database = harness.database;

  await admin`INSERT INTO auth.users VALUES
    (${customMember}),(${customNoGrant}),(${customZeroSite}),(${customTarget}),(${crossOrgUser})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
    (${roleRead},${atlas},'Front desk',1),
    (${roleNoGrant},${atlas},'Payments desk',1),
    (${rifRole},${rif},'Rif desk',1)`;
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
    (${roleRead},'members.read'),
    (${roleNoGrant},'payments.read')`;
  // Custom-role staff carry role IS NULL and a custom_role_id (the expand shape).
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id) VALUES
    (${mRead},${atlas},${customMember},NULL,${roleRead}),
    (${mNoGrant},${atlas},${customNoGrant},NULL,${roleNoGrant}),
    (${mZeroSite},${atlas},${customZeroSite},NULL,${roleRead}),
    (${mTarget},${atlas},${customTarget},NULL,${roleRead})`;
  await admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
    (${id(110)},${atlas},${mRead},${atlasOne}),
    (${id(111)},${atlas},${mTarget},${atlasOne})`;

  app = await buildRbacTestApp({ database, rollout: membersReadOnly, verifyJwt });
  disabledApp = await buildRbacTestApp({ database, rollout: disabledRollout, verifyJwt });
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (disabledApp) await disabledApp.close();
  if (harness) await harness.close();
});

describe('GYM-81 custom-role Member-read canary', () => {
  it('connects through the real restricted runtime role', async () => {
    const roles = await database.db.execute(
      sql.raw('SELECT current_user, session_user'),
    );
    expect(roles[0]).toMatchObject({
      current_user: 'gymtrack_runtime',
      session_user: 'gymtrack_runtime',
    });
  });

  it('allows the granted members.read action, site-scoped', async () => {
    const list = await api(app, 'customMember').get('/members').expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([
      id(50),
    ]);

    // Explicitly naming the assigned site stays allowed.
    await api(app, 'customMember').get(`/members?siteId=${atlasOne}`).expect(200);

    // Detail read of a member at the assigned site.
    const detail = await api(app, 'customMember').get(`/members/${id(50)}`).expect(200);
    expect(detail.body.id).toBe(id(50));

    // A member at another site of the same organization is invisible: the site
    // boundary, not just the tenant boundary, is enforced.
    await api(app, 'customMember').get(`/members/${id(51)}`).expect(404);
  });

  it('denies the wrong site, the wrong tenant, absent grants and unknown actions', async () => {
    // Wrong site.
    await api(app, 'customMember')
      .get(`/members?siteId=${atlasTwo}`)
      .expect(403)
      .expect(forbiddenBody);
    // Wrong tenant: the organization header is bound to the membership, never trusted.
    await api(app, 'customMember', rif)
      .get('/members')
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'customMember', id(999)).get('/members').expect(403).expect(forbiddenBody);
    // Absent grant: the role holds payments.read, not members.read.
    await api(app, 'customNoGrant').get('/members').expect(403).expect(forbiddenBody);
    // Zero assigned sites fails closed with an empty page, never a broad read.
    const zero = await api(app, 'customZeroSite').get('/members').expect(200);
    expect(zero.body.items).toEqual([]);
  });

  it('denies a custom member whose site assignment has been revoked', async () => {
    await api(app, 'customTarget').get('/members').expect(200);
    await admin`UPDATE app.site_assignments SET revoked_at = now() WHERE id = ${id(111)}`;
    // No assigned sites remain: the explicit site boundary denies, and a
    // site-unfiltered read degrades to an empty page rather than a broad read.
    await api(app, 'customTarget')
      .get(`/members?siteId=${atlasOne}`)
      .expect(403)
      .expect(forbiddenBody);
    const empty = await api(app, 'customTarget').get('/members').expect(200);
    expect(empty.body.items).toEqual([]);
    // The database RLS predicate agrees: the revoked assignment admits no rows.
    const visible = await database.withIdentity(customTarget, (tx) =>
      tx.execute(sql`SELECT id FROM app.customers`),
    );
    expect(visible).toHaveLength(0);
    // Restore for the later revocation-isolation assertion.
    await admin`UPDATE app.site_assignments SET revoked_at = NULL WHERE id = ${id(111)}`;
    await api(app, 'customTarget').get('/members').expect(200);
  });

  it('denies custom staff on every unmigrated sibling route', async () => {
    // These routes declare no action permission, so a custom role can never
    // reach them until their own domain ticket wires and tests one.
    for (const path of [
      '/memberships',
      '/membership-plans',
      '/payments',
      '/staff',
    ]) {
      const denied = await api(app, 'customMember')
        .get(path)
        .expect(403)
        .expect(forbiddenBody);
      expect(denied.status).toBe(403);
      expect(denied.body).toEqual(forbiddenBody);
    }
    // POST /members declares members.create since GYM-90. This principal holds
    // only members.read, so the denial is an absent grant, not an undeclared
    // action; the test rollout does not activate members.create either.
    const deniedWrite = await api(app, 'customMember')
      .post('/members')
      .send({ siteId: atlasOne, firstName: 'Denied', lastName: 'Denied' })
      .expect(403)
      .expect(forbiddenBody);
    expect(deniedWrite.status).toBe(403);
    expect(deniedWrite.body).toEqual(forbiddenBody);
    // Platform Admin capability is not customer access.
    const deniedPlatform = await api(app, 'platformOnly')
      .get('/members')
      .expect(403)
      .expect(forbiddenBody);
    expect(deniedPlatform.status).toBe(403);
    expect(deniedPlatform.body).toEqual(forbiddenBody);
  });

  it('rejects a missing or invalid JWT before any handler', async () => {
    await request(app.getHttpServer())
      .get('/members')
      .set('X-Organization-Id', atlas)
      .expect(401);
    await request(app.getHttpServer())
      .get('/members')
      .set('Authorization', 'Bearer not-a-real-token')
      .set('X-Organization-Id', atlas)
      .expect(401);
  });

  it('reads exactly the canary domain at the database level under RLS', async () => {
    // The real restricted-runtime identity, the same predicate the API uses.
    const customers = await database.withIdentity(customMember, (tx) =>
      tx.execute(sql`SELECT id FROM app.customers ORDER BY id`),
    );
    expect(customers.map((row) => (row as { id: string }).id)).toEqual([id(50)]);

    // Every unmigrated sibling domain stays fail-closed at the database too:
    // a custom role sees zero rows, not the whole organization.
    for (const relation of [
      'app.memberships',
      'app.membership_plans',
      'app.payments',
      'app.membership_periods',
      'app.staff_memberships',
    ]) {
      const rows = await database.withIdentity(customMember, (tx) =>
        tx.execute(sql`SELECT 1 FROM ${sql.raw(relation)}`),
      );
      // staff_memberships exposes only the caller's own row.
      if (relation === 'app.staff_memberships') {
        expect(rows).toHaveLength(1);
      } else {
        expect(rows).toHaveLength(0);
      }
    }
  });

  it('applies the live role, tenant, site and lifecycle rules through the shared evaluator', async () => {
    await expect(
      evaluateAction(customMember, {
        organizationId: atlas,
        resource: 'members',
        permission: 'members.read',
        intent: 'read',
      }),
    ).resolves.toEqual({ allowed: true });
    await expect(
      evaluateAction(customMember, {
        organizationId: atlas,
        resource: 'members',
        permission: 'members.read',
        siteId: atlasTwo,
        intent: 'read',
      }),
    ).resolves.toEqual({ allowed: false, reason: 'forbidden' });
    // Unknown action key.
    await expect(
      evaluateAction(customMember, {
        organizationId: atlas,
        resource: 'members',
        permission: 'members.destroy' as PermissionKey,
        intent: 'read',
      }),
    ).resolves.toEqual({ allowed: false, reason: 'forbidden' });
    // Undeclared action.
    await expect(
      evaluateAction(customMember, {
        organizationId: atlas,
        resource: 'memberships',
        intent: 'read',
      }),
    ).resolves.toEqual({ allowed: false, reason: 'forbidden' });
    // Disabled rollout state.
    await expect(
      evaluateAction(
        customMember,
        {
          organizationId: atlas,
          resource: 'members',
          permission: 'members.read',
          intent: 'read',
        },
        disabledRollout,
      ),
    ).resolves.toEqual({ allowed: false, reason: 'forbidden' });
    // Absent grant.
    await expect(
      evaluateAction(customNoGrant, {
        organizationId: atlas,
        resource: 'members',
        permission: 'members.read',
        intent: 'read',
      }),
    ).resolves.toEqual({ allowed: false, reason: 'forbidden' });

    // Legacy Owner and Manager keep equivalent decisions.
    await expect(
      evaluateAction(atlasOwner, {
        organizationId: atlas,
        resource: 'members',
        permission: 'members.read',
        intent: 'read',
      }),
    ).resolves.toEqual({ allowed: true });
    await expect(
      evaluateAction(atlasManager, {
        organizationId: atlas,
        resource: 'members',
        permission: 'members.read',
        siteId: atlasOne,
        intent: 'read',
      }),
    ).resolves.toEqual({ allowed: true });
    await expect(
      evaluateAction(atlasManager, {
        organizationId: atlas,
        resource: 'members',
        permission: 'members.read',
        siteId: atlasTwo,
        intent: 'read',
      }),
    ).resolves.toEqual({ allowed: false, reason: 'forbidden' });
  });

  it('applies the canonical action binding to Owner, Manager and custom alike', async () => {
    // Owner, the site-assigned Manager, and the granted custom member; each is
    // valid only within the site it is actually assigned.
    const principals: ReadonlyArray<{
      authUserId: string;
      siteId: string;
    }> = [
      { authUserId: atlasOwner, siteId: atlasOne },
      { authUserId: atlasManager, siteId: atlasOne },
      { authUserId: customMember, siteId: atlasOne },
    ];

    for (const { authUserId, siteId } of principals) {
      // A declared, resource-matched action resolves normally within scope.
      await expect(
        evaluateAction(authUserId, {
          organizationId: atlas,
          resource: 'members',
          permission: 'members.read',
          siteId,
          intent: 'read',
        }),
      ).resolves.toEqual({ allowed: true });

      // A missing action is denied for every principal, Owner included: the
      // binding is validated before any scope is resolved.
      await expect(
        evaluateAction(authUserId, {
          organizationId: atlas,
          resource: 'members',
          intent: 'read',
        }),
      ).resolves.toEqual({ allowed: false, reason: 'forbidden' });

      // An unknown action key is denied for every principal.
      await expect(
        evaluateAction(authUserId, {
          organizationId: atlas,
          resource: 'members',
          permission: 'members.destroy' as PermissionKey,
          intent: 'read',
        }),
      ).resolves.toEqual({ allowed: false, reason: 'forbidden' });

      // An action bound to a different resource is denied for every principal.
      await expect(
        evaluateAction(authUserId, {
          organizationId: atlas,
          resource: 'members',
          permission: 'plans.read',
          intent: 'read',
        }),
      ).resolves.toEqual({ allowed: false, reason: 'forbidden' });
    }
  });

  it('surfaces an additive custom-role context without pretending it is manager', async () => {
    const context = await api(app, 'customMember').get('/v1/me/context').expect(200);
    expect(context.body.organizations).toEqual([
      {
        id: atlas,
        name: 'Atlas',
        role: 'custom',
        status: 'active',
        sites: [{ id: atlasOne, name: 'Atlas One', timezone: 'Africa/Casablanca' }],
        cashPinRequired: false,
        hasCashPin: false,
        customRole: {
          id: roleRead,
          name: 'Front desk',
          permissions: ['members.read'],
        },
      },
    ]);

    // Legacy users are unchanged.
    const ownerContext = await api(app, 'owner').get('/v1/me/context').expect(200);
    expect(ownerContext.body.organizations[0]).toMatchObject({
      role: 'owner',
      status: 'active',
    });
    expect(ownerContext.body.organizations[0]).not.toHaveProperty('customRole');
  });

  it('keeps the canary fail-closed in the deployed default (disabled rollout)', async () => {
    // Nothing activated: even a granted, correctly scoped custom principal is
    // denied, and its custom role is not offered as a workspace.
    await api(disabledApp, 'customMember')
      .get('/members')
      .expect(403)
      .expect(forbiddenBody);
    const context = await api(disabledApp, 'customMember')
      .get('/v1/me/context')
      .expect(200);
    expect(context.body.organizations).toEqual([]);

    // The same identity reaches the canary only through the test-only
    // activation, never through a deployed business API default.
    await api(app, 'customMember').get('/members').expect(200);
  });

  it('applies a permission removal to an identity whose token is unchanged', async () => {
    // The bearer token here is synthetic (SupabaseJwtGuard is stubbed), but it is
    // not re-minted between the calls: the property under test is that every
    // request re-resolves the live membership and its grants, so a removed
    // permission denies on the very next request.
    const before = await api(app, 'customMember').get('/members').expect(200);
    expect(before.status).toBe(200);
    expect(before.body.items.map((item: { id: string }) => item.id)).toEqual([
      id(50),
    ]);
    await admin`
      DELETE FROM app.staff_role_permissions
      WHERE staff_role_id = ${roleRead} AND permission_key = 'members.read'`;
    // The token was minted before the removal and is still cryptographically valid.
    const after = await api(app, 'customMember')
      .get('/members')
      .expect(403)
      .expect(forbiddenBody);
    expect(after.status).toBe(403);
    expect(after.body).toEqual(forbiddenBody);
    await admin`
      INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES (${roleRead}, 'members.read')`;
    const restored = await api(app, 'customMember').get('/members').expect(200);
    expect(restored.status).toBe(200);
    expect(restored.body.items.map((item: { id: string }) => item.id)).toEqual([
      id(50),
    ]);
  });

  it('revokes the membership and drops the workspace on the next request', async () => {
    await api(app, 'customMember').get('/members').expect(200);

    const deactivation = await api(app, 'owner')
      .post(`/staff/${mRead}/deactivate`)
      .expect(200);
    expect(deactivation.body.changed).toBe(true);
    // GYM-85 semantics hold for a NULL-role custom member: the NULL-safe
    // predicate reaches it, the audit row records the (absent) legacy role.
    const audit = await admin`
      SELECT event_type, metadata FROM private.audit_events
      WHERE resource_id = ${mRead}`;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ event_type: 'staff_membership.deactivated' });

    await api(app, 'customMember').get('/members').expect(403).expect(forbiddenBody);
    const context = await api(app, 'customMember').get('/v1/me/context').expect(200);
    expect(context.body.organizations).toEqual([]);

    // Revocation is per membership: another custom-role member of the same
    // organization and role is unaffected.
    await api(app, 'customTarget').get('/members').expect(200);
  });
});

describe('GYM-81 database constraints for one role per membership', () => {
  it('rejects a cross-organization role assignment', async () => {
    await expect(
      admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id)
        VALUES (${id(120)}, ${atlas}, ${crossOrgUser}, NULL, ${rifRole})`,
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('rejects contradictory and incomplete role representations', async () => {
    // Both a legacy role and a custom role.
    await expect(
      admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id)
        VALUES (${id(121)}, ${atlas}, ${crossOrgUser}, 'manager', ${roleRead})`,
    ).rejects.toMatchObject({ code: '23514' });
    // An active membership with no effective role at all.
    await expect(
      admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id)
        VALUES (${id(122)}, ${atlas}, ${crossOrgUser}, NULL, NULL)`,
    ).rejects.toMatchObject({ code: '23514' });
    // An unrecognised legacy role value.
    await expect(
      admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id)
        VALUES (${id(123)}, ${atlas}, ${crossOrgUser}, 'superadmin', NULL)`,
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('protects the single active Owner and reserved role names', async () => {
    await expect(
      admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id)
        VALUES (${id(124)}, ${atlas}, ${crossOrgUser}, 'owner', NULL)`,
    ).rejects.toMatchObject({ code: '23505' });
    for (const name of ['Owner', ' owner ', 'platform_admin']) {
      await expect(
        admin`INSERT INTO app.staff_roles(organization_id, name) VALUES (${atlas}, ${name})`,
      ).rejects.toMatchObject({ code: '23514' });
    }
    // Case-insensitive duplicate names.
    await expect(
      admin`INSERT INTO app.staff_roles(organization_id, name) VALUES (${atlas}, 'front desk')`,
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      admin`INSERT INTO app.staff_roles(organization_id, name, catalog_version)
        VALUES (${atlas}, 'Zero version', 0)`,
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('refuses to store a protected Owner-only key on a custom role', async () => {
    await expect(
      admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
        VALUES (${roleRead}, 'plans.update')`,
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
        VALUES (${roleRead}, 'staff.delete')`,
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('refuses to delete a role that is still assigned', async () => {
    await expect(
      admin`DELETE FROM app.staff_roles WHERE id = ${roleRead}`,
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('leaves the restricted runtime unable to write a role outside its narrow insert grant, or to write pairings', async () => {
    // GYM-82 gives the runtime a column-scoped INSERT on the role tables and
    // nothing else: (organization_id, name, catalog_version) on app.staff_roles
    // and (staff_role_id, permission_key) on app.staff_role_permissions. The
    // Owner role directory is built on that grant, so the runtime CAN create a
    // role with the granted columns. What it cannot do is write a role in any
    // other way.
    await database.withIdentityWrite(atlasOwner, (tx) =>
      tx.execute(sql`INSERT INTO app.staff_roles(organization_id, name)
        VALUES (${atlas}, 'Runtime may make this')`),
    );
    const grantedRows = await admin`
      SELECT id, catalog_version FROM app.staff_roles
      WHERE organization_id = ${atlas} AND name = 'Runtime may make this'`;
    expect(grantedRows).toHaveLength(1);
    // The role id and the creation timestamp stay the database's to generate.
    expect(grantedRows[0]).toMatchObject({ catalog_version: 1 });
    await admin`DELETE FROM app.staff_roles
      WHERE organization_id = ${atlas} AND name = 'Runtime may make this'`;

    // A column outside the grant is refused: the runtime cannot choose the id.
    const outsideGrant = await database
      .withIdentityWrite(atlasOwner, (tx) =>
        tx.execute(sql`INSERT INTO app.staff_roles(id, organization_id, name)
          VALUES (${id(93)}, ${atlas}, 'Runtime may not make this')`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(outsideGrant, '42501');
    // The refused insert left no row behind.
    const refusedRows = await admin`
      SELECT id FROM app.staff_roles
      WHERE organization_id = ${atlas} AND name = 'Runtime may not make this'`;
    expect(refusedRows).toHaveLength(0);

    // The table-level privilege is not granted either, so an insert that does
    // not name its columns is refused as well.
    const tableWide = await database
      .withIdentityWrite(atlasOwner, (tx) =>
        tx.execute(sql`INSERT INTO app.staff_roles
          VALUES (${id(94)}, ${atlas}, 'Runtime may not make this either', 1, now())`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(tableWide, '42501');

    // A role is never renamed or removed through the runtime.
    const updated = await database
      .withIdentityWrite(atlasOwner, (tx) =>
        tx.execute(sql`UPDATE app.staff_roles SET name = 'renamed'
          WHERE id = ${roleRead}`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(updated, '42501');
    const deleted = await database
      .withIdentityWrite(atlasOwner, (tx) =>
        tx.execute(sql`DELETE FROM app.staff_roles WHERE id = ${roleRead}`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(deleted, '42501');
    const unchanged = await admin`SELECT name FROM app.staff_roles WHERE id = ${roleRead}`;
    expect(unchanged).toHaveLength(1);
    expect(unchanged[0]).toMatchObject({ name: 'Front desk' });

    // GYM-89 grants the two assignment columns to the fenced reassignment
    // transaction. The row policy still requires the transaction-scoped
    // staff-admin organization that only the verified API binds, so a bare
    // identity update matches no row and never changes the pairing.
    const pairingWrite = await database
      .withIdentityWrite(atlasOwner, (tx) =>
        tx.execute(sql`UPDATE app.staff_memberships SET custom_role_id = ${roleRead}
          WHERE id = ${mNoGrant}`),
      )
      .catch((error: unknown) => error);
    expect(pairingWrite).not.toBeInstanceOf(Error);
    // The update left the pairing unchanged.
    const pairingRows = await admin`
      SELECT custom_role_id FROM app.staff_memberships WHERE id = ${mNoGrant}`;
    expect(pairingRows).toHaveLength(1);
    expect(pairingRows[0]).toMatchObject({ custom_role_id: roleNoGrant });
  });
});
