import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import request from 'supertest';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { MeService } from '../src/me/me.service.js';
import { resolveScope, resolveScopeWithWorkspace } from '../src/customer-domain/scope/customer-scope.js';
import { accessFingerprint, loadSelectedWorkspace } from '../src/me/selected-workspace.js';
import { MembersController } from '../src/members/members.controller.js';
import { MembersReadService } from '../src/members/members-read.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { RegisterAndCollectService } from '../src/members/register-and-collect.service.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime, type DatabaseOperationName } from '../src/telemetry/telemetry.runtime.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas } = customerFixture;
const rollout = new RbacRolloutState(['members.read']);
const restrictedUser = id(9001);
const restrictedRole = id(9002);
const restrictedMembership = id(9003);
const suspendedManagerUser = id(9010);
const suspendedManagerMembership = id(9011);
const missingRoleUser = id(9020);
const missingRoleMembership = id(9021);
const missingRoleId = id(9022);
let harness: CustomerPostgresHarness | undefined;
let database: DatabaseService;
let app: INestApplication;

const jwtUsers: Record<string, string> = {
  owner: id(11),
  manager: id(10),
  revokedManager: id(15),
  noStaff: id(19),
  suspendedOwner: customerFixture.suspendedOwner,
  restricted: restrictedUser,
};

const api = (token: string, workspace: boolean, organizationId = atlas) => ({
  get: (path: string) => {
    const call = request(app.getHttpServer()).get(path)
      .set('Authorization', 'Bearer ' + token).set('X-Organization-Id', organizationId);
    return workspace ? call.set('x-gymtrack-workspace', 'selected') : call;
  },
  post: (path: string) => request(app.getHttpServer()).post(path)
    .set('Authorization', 'Bearer ' + token).set('X-Organization-Id', organizationId)
    .set('x-gymtrack-workspace', 'selected'),
});

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  await harness.admin.begin(async tx => {
    await tx`INSERT INTO auth.users VALUES (${restrictedUser})`;
    await tx`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
      VALUES (${restrictedRole}, ${atlas}, 'Workspace reader', 1)`;
    await tx`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES (${restrictedRole}, 'members.read')`;
    await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id)
      VALUES (${restrictedMembership}, ${atlas}, ${restrictedUser}, NULL, ${restrictedRole})`;
    await tx`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
      VALUES (${id(9004)}, ${atlas}, ${restrictedMembership}, ${customerFixture.atlasOne})`;
    await tx`INSERT INTO auth.users VALUES (${suspendedManagerUser})`;
    await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id)
      VALUES (${suspendedManagerMembership}, ${customerFixture.suspendedOrg}, ${suspendedManagerUser}, 'manager', NULL)`;
    await tx`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
      VALUES (${id(9012)}, ${customerFixture.suspendedOrg}, ${suspendedManagerMembership}, ${customerFixture.suspendedSite})`;
  });
  await harness.admin.begin(async tx => {
    await tx`SET LOCAL session_replication_role = replica`;
    await tx`INSERT INTO auth.users VALUES (${missingRoleUser})`;
    await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id)
      VALUES (${missingRoleMembership}, ${atlas}, ${missingRoleUser}, NULL, ${missingRoleId})`;
    await tx`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
      VALUES (${id(9023)}, ${atlas}, ${missingRoleMembership}, ${customerFixture.atlasOne})`;
  });
  database = harness.database;
  const gate = new CredentialGateService(database);
  const module = await Test.createTestingModule({
    controllers: [MembersController],
    providers: [
      SupabaseJwtGuard,
      { provide: SupabaseJwtService, useValue: { verify: async (token: string) => {
        const userId = jwtUsers[token];
        if (!userId) throw new Error('Invalid synthetic JWT');
        return { id: userId };
      } } },
      { provide: CredentialGateService, useValue: gate },
      { provide: RbacRolloutState, useValue: rollout },
      { provide: MembersReadService, useValue: new MembersReadService(database, rollout, gate) },
      { provide: MembersWriteService, useValue: new MembersWriteService(database) },
      { provide: RegisterAndCollectService, useValue: new RegisterAndCollectService(database) },
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

describe('selected-workspace projection on customer reads', () => {
  it('keeps the existing body and headers when the projection is not requested', async () => {
    const plain = await api('owner', false).get('/members?limit=5&offset=0');
    expect(plain.status).toBe(200);
    expect(plain.headers['x-gymtrack-workspace']).toBeUndefined();
    expect(Array.isArray(plain.body.items)).toBe(true);
    expect(plain.body.workspace).toBeUndefined();
  });

  it.each([
    { token: 'owner', organizationId: atlas, announcementSummary: { total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null } },
    { token: 'manager', organizationId: atlas, announcementSummary: { total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null } },
    { token: 'manager', organizationId: customerFixture.rif, announcementSummary: { total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null } },
    { token: 'restricted', organizationId: atlas, announcementSummary: { total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null } },
    { token: 'suspendedOwner', organizationId: customerFixture.suspendedOrg, announcementSummary: null },
  ])('wraps the same $token read for $organizationId with the workspace that /v1/me/context reports', async ({ token, organizationId, announcementSummary }) => {
    const plain = await api(token, false, organizationId).get('/members?limit=5&offset=0');
    expect(plain.status).toBe(200);
    const projected = await api(token, true, organizationId).get('/members?limit=5&offset=0');
    expect(projected.status).toBe(200);
    expect(projected.headers['x-gymtrack-workspace']).toBe('selected');
    expect(projected.headers.vary).toMatch(/x-gymtrack-workspace/i);
    expect(projected.body.data).toEqual(plain.body);

    const context = await new MeService(new CredentialGateService(database), rollout).getContext({ id: jwtUsers[token]! });
    const expected = context.organizations.find((organization) => organization.id === organizationId);
    expect(projected.body.workspace).toEqual({
      user: { id: jwtUsers[token] },
      organization: expected,
      organizationCount: context.organizations.length,
      platformAdmin: context.platformAdmin,
      announcementSummary,
      accessFingerprint: accessFingerprint(jwtUsers[token]!, expected!, context.organizations.length, context.platformAdmin, rollout),
    });
  });

  it('does not look up a workspace on plain reads or repeat live scope on projected reads', async () => {
    const previous = getActiveTelemetryRuntime();
    const relevant: Array<{ operation: DatabaseOperationName; statements: number }> = [];
    let statements = 0;
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      countDatabaseStatement: () => { statements += 1; },
      async traceDatabaseOperation(operation, work) {
        const start = statements;
        try {
          return await work(() => undefined);
        } finally {
          if (operation === 'customer_scope' || operation === 'customer_workspace' || operation === 'selected_workspace' || operation === 'me_context') {
            relevant.push({ operation, statements: statements - start });
          }
        }
      },
    });
    const scope = { operation: 'customer_scope', statements: 1 };
    const workspace = { operation: 'customer_workspace', statements: 1 };
    try {
      await api('manager', false).get('/members?limit=5&offset=0').expect(200);
      expect(relevant.splice(0)).toEqual([scope]);

      for (const organizationId of [atlas, customerFixture.rif, atlas]) {
        const result = await api('manager', true, organizationId).get('/members?limit=5&offset=0').expect(200);
        expect(result.body.workspace.organization.id).toBe(organizationId);
        expect(result.body.workspace.organizationCount).toBe(2);
        expect(relevant.splice(0)).toEqual([workspace]);
      }

      await api('revokedManager', true).get('/members?limit=5&offset=0').expect(403);
      expect(relevant).toEqual([workspace]);
    } finally {
      setActiveTelemetryRuntime(previous);
    }
  });

  it('denies the workspace request if membership is revoked before the workspace query', async () => {
    const admin = harness!.admin;
    const previous = getActiveTelemetryRuntime();
    const membershipId = id(30);
    let reachedWorkspace = false;
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      async traceDatabaseOperation(operation, work) {
        if (operation === 'customer_workspace') {
          reachedWorkspace = true;
          await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${membershipId}`;
        }
        return work(() => undefined);
      },
    });
    try {
      const result = await api('manager', true).get('/members?limit=5&offset=0').expect(403);
      expect(reachedWorkspace).toBe(true);
      expect(result.headers['x-gymtrack-workspace']).toBeUndefined();
      expect(result.body.workspace).toBeUndefined();
    } finally {
      setActiveTelemetryRuntime(previous);
      await admin`UPDATE app.staff_memberships SET revoked_at = NULL WHERE id = ${membershipId}`;
    }
  });

  it('projects detail reads too', async () => {
    const list = await api('owner', false).get('/members?limit=1&offset=0');
    const memberId = list.body.items[0].id as string;
    const detail = await api('owner', true).get(`/members/${memberId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.id).toBe(memberId);
    expect(detail.body.workspace.organization.id).toBe(atlas);
  });

  it.each(['revokedManager', 'noStaff'])('denies %s without exposing a workspace', async (token) => {
    const denied = await api(token, true).get('/members?limit=5&offset=0');
    expect(denied.status).toBe(403);
    expect(denied.headers['x-gymtrack-workspace']).toBeUndefined();
    expect(denied.body.workspace).toBeUndefined();
  });

  it('never projects a workspace for an organization the caller does not belong to', async () => {
    const foreign = await api('owner', true, id(2)).get('/members?limit=5&offset=0');
    expect(foreign.status).toBe(403);
    expect(foreign.body.workspace).toBeUndefined();
  });

  it('ignores the projection on writes', async () => {
    const created = await api('owner', true).post('/members').send({ siteId: customerFixture.atlasOne, firstName: 'Ws', lastName: 'Write' });
    expect(created.status).toBe(201);
    expect(created.headers['x-gymtrack-workspace']).toBeUndefined();
    expect(created.body.workspace).toBeUndefined();
    expect(created.body.firstName).toBe('Ws');
  });
});

describe('combined scope and workspace projection', () => {
  const settle = <T>(work: Promise<T>) => work.then(
    (value) => ({ value }),
    (error: unknown) => ({
      denied: typeof error === 'object' && error !== null && 'response' in error ? error.response : undefined,
    }),
  );

  it.each([
    ['owner', atlas],
    ['manager', atlas],
    ['manager', customerFixture.rif],
    ['restricted', atlas],
    ['suspendedOwner', customerFixture.suspendedOrg],
    ['revokedManager', atlas],
    ['noStaff', atlas],
    ['owner', id(2)],
  ] as const)('matches the separate scope and workspace reads for %s in %s', async (token, organizationId) => {
    const user = { id: jwtUsers[token]! };
    const separate = await database.withIdentity(user.id, (tx) => settle((async () => {
      const scope = await resolveScope(tx, user.id, organizationId);
      return { scope, workspace: await loadSelectedWorkspace(tx, user, organizationId, rollout) };
    })()));
    const combined = await database.withIdentity(user.id, (tx) => settle(resolveScopeWithWorkspace(tx, user, organizationId, rollout)));
    expect(combined).toEqual(separate);
    if ('denied' in separate) expect(separate.denied).toMatchObject({ code: 'FORBIDDEN' });
    else expect(separate.value.workspace?.organization.id).toBe(organizationId);
  });

  it('reserves scope sites while hiding display sites for a suspended manager', async () => {
    const user = { id: jwtUsers.manager! };
    await harness!.admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${atlas}`;
    try {
      const separate = await database.withIdentity(user.id, (tx) => settle((async () => {
        const scope = await resolveScope(tx, user.id, atlas);
        return { scope, workspace: await loadSelectedWorkspace(tx, user, atlas, rollout) };
      })()));
      const combined = await database.withIdentity(user.id, (tx) => settle(resolveScopeWithWorkspace(tx, user, atlas, rollout)));
      expect(combined).toEqual(separate);
      if ('denied' in combined || 'denied' in separate) throw new Error('Expected a resolved scope');
      expect(separate.value.scope.siteIds).toEqual([customerFixture.atlasOne]);
      expect(separate.value.workspace?.organization.sites).toEqual([]);
      expect(combined.value.scope.siteIds).toEqual(separate.value.scope.siteIds);
      expect(combined.value.workspace?.organization.sites).toEqual([]);
    } finally {
      await harness!.admin`UPDATE app.organizations SET status = 'active' WHERE id = ${atlas}`;
    }
  });

  it('matches separate denial and hidden-workspace behavior while custom roles are disabled', async () => {
    const user = { id: jwtUsers.restricted! };
    const disabled = RbacRolloutState.disabled();
    const separate = await database.withIdentity(user.id, (tx) => settle((async () => {
      const scope = await resolveScope(tx, user.id, atlas);
      return { scope, workspace: await loadSelectedWorkspace(tx, user, atlas, disabled) };
    })()));
    const combined = await database.withIdentity(user.id, (tx) => settle(resolveScopeWithWorkspace(tx, user, atlas, disabled)));
    expect(combined).toEqual(separate);
    if ('denied' in combined || 'denied' in separate) throw new Error('Expected a resolved scope');
    expect(separate.value.workspace).toBeNull();
    expect(combined.value.workspace).toBeNull();
    expect(combined.value.scope.role).toBe('custom');
    expect(combined.value.scope.siteIds).toEqual([customerFixture.atlasOne]);
  });

  type ParityExpectation =
    | { kind: 'denied' }
    | {
        kind: 'hidden';
        role: 'owner' | 'manager' | 'custom';
        permissions: string[];
        siteIds: string[];
        organizationStatus: 'active' | 'suspended' | 'provisioning';
      }
    | {
        kind: 'visible';
        role: 'owner' | 'manager' | 'custom';
        permissions: string[];
        siteIds: string[];
        organizationStatus: 'active' | 'suspended' | 'provisioning';
        displaySites: string[];
        announcementSummary: unknown;
        customPermissions?: string[];
      };
  const parityCases: Array<{
    name: string;
    userId: string;
    organizationId: string;
    state: RbacRolloutState;
    expected: ParityExpectation;
  }> = [
    {
      name: 'owner active',
      userId: customerFixture.atlasOwner,
      organizationId: atlas,
      state: rollout,
      expected: {
        kind: 'visible', role: 'owner', permissions: [], siteIds: [], organizationStatus: 'active',
        displaySites: [customerFixture.atlasOne, customerFixture.atlasTwo],
        announcementSummary: { total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null },
      },
    },
    {
      name: 'owner suspended',
      userId: customerFixture.suspendedOwner,
      organizationId: customerFixture.suspendedOrg,
      state: rollout,
      expected: {
        kind: 'visible', role: 'owner', permissions: [], siteIds: [], organizationStatus: 'suspended',
        displaySites: [customerFixture.suspendedSite], announcementSummary: null,
      },
    },
    {
      name: 'owner provisioning',
      userId: customerFixture.provisioningOwner,
      organizationId: customerFixture.provisioningOrg,
      state: rollout,
      expected: {
        kind: 'visible', role: 'owner', permissions: [], siteIds: [], organizationStatus: 'provisioning',
        displaySites: [], announcementSummary: null,
      },
    },
    {
      name: 'manager active',
      userId: customerFixture.atlasManager,
      organizationId: atlas,
      state: rollout,
      expected: {
        kind: 'visible', role: 'manager', permissions: [], siteIds: [customerFixture.atlasOne],
        organizationStatus: 'active', displaySites: [customerFixture.atlasOne],
        announcementSummary: { total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null },
      },
    },
    {
      name: 'manager suspended',
      userId: suspendedManagerUser,
      organizationId: customerFixture.suspendedOrg,
      state: rollout,
      expected: {
        kind: 'visible', role: 'manager', permissions: [], siteIds: [customerFixture.suspendedSite],
        organizationStatus: 'suspended', displaySites: [], announcementSummary: null,
      },
    },
    {
      name: 'manager zero-sites',
      userId: customerFixture.zeroSiteManager,
      organizationId: atlas,
      state: rollout,
      expected: {
        kind: 'visible', role: 'manager', permissions: [], siteIds: [], organizationStatus: 'active',
        displaySites: [], announcementSummary: { total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null },
      },
    },
    {
      name: 'manager revoked',
      userId: customerFixture.revokedManager,
      organizationId: atlas,
      state: rollout,
      expected: { kind: 'denied' },
    },
    {
      name: 'custom active',
      userId: restrictedUser,
      organizationId: atlas,
      state: rollout,
      expected: {
        kind: 'visible', role: 'custom', permissions: ['members.read'], siteIds: [customerFixture.atlasOne],
        organizationStatus: 'active', displaySites: [customerFixture.atlasOne], announcementSummary: { total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null },
        customPermissions: ['members.read'],
      },
    },
    {
      name: 'custom disabled rollout',
      userId: restrictedUser,
      organizationId: atlas,
      state: RbacRolloutState.disabled(),
      expected: {
        kind: 'hidden', role: 'custom', permissions: ['members.read'], siteIds: [customerFixture.atlasOne],
        organizationStatus: 'active',
      },
    },
    {
      name: 'custom missing role',
      userId: missingRoleUser,
      organizationId: atlas,
      state: rollout,
      expected: {
        kind: 'hidden', role: 'custom', permissions: [], siteIds: [customerFixture.atlasOne],
        organizationStatus: 'active',
      },
    },
    {
      name: 'foreign tenant owner',
      userId: customerFixture.atlasOwner,
      organizationId: customerFixture.rif,
      state: rollout,
      expected: { kind: 'denied' },
    },
    {
      name: 'revoked membership',
      userId: customerFixture.revokedManager,
      organizationId: atlas,
      state: new RbacRolloutState(['members.read', 'memberships.read']),
      expected: { kind: 'denied' },
    },
  ];

  it('reuses the outer staff role join for custom permission keys', async () => {
    const user = { id: restrictedUser };
    let scopeSql = '';
    const result = await database.withIdentity(user.id, async (tx) => {
      const capture = new Proxy(tx, {
        get(target, property, receiver) {
          if (property === 'execute') {
            return (query: SQL) => {
              scopeSql = new PgDialect().sqlToQuery(query).sql;
              return target.execute(query);
            };
          }
          const value = Reflect.get(target, property, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      return resolveScopeWithWorkspace(capture, user, atlas, rollout);
    });
    expect(scopeSql).toMatch(/LEFT JOIN app\.staff_roles AS r ON r\.id = m\.custom_role_id\s+AND r\.organization_id = m\.organization_id/);
    expect(scopeSql).toContain('WHERE p.staff_role_id = r.id');
    expect(scopeSql).not.toContain('AS sr');
    expect(scopeSql.match(/LEFT JOIN app\.staff_roles AS r ON r\.id = m\.custom_role_id\s+AND r\.organization_id = m\.organization_id/g) ?? []).toHaveLength(1);
    expect(result.scope.role).toBe('custom');
    expect([...result.scope.permissions]).toEqual(['members.read']);
    expect(result.workspace?.organization.customRole?.permissions).toEqual(['members.read']);
  });

  it.each(parityCases)('matches separate projection for $name', async ({ userId, organizationId, state, expected }) => {
    const user = { id: userId };
    const separate = await database.withIdentity(userId, (tx) => settle((async () => {
      const scope = await resolveScope(tx, userId, organizationId);
      return { scope, workspace: await loadSelectedWorkspace(tx, user, organizationId, state) };
    })()));
    const combined = await database.withIdentity(userId, (tx) => settle(resolveScopeWithWorkspace(tx, user, organizationId, state)));
    expect(combined).toEqual(separate);
    if (expected.kind === 'denied') {
      expect('denied' in separate).toBe(true);
      if ('denied' in separate) expect(separate.denied).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
      return;
    }
    if ('denied' in separate || 'denied' in combined) throw new Error('Expected a resolved scope');
    const scope = separate.value.scope;
    expect(combined.value.scope).toEqual(scope);
    expect(scope.role).toBe(expected.role);
    expect([...scope.permissions].sort()).toEqual([...expected.permissions].sort());
    expect(scope.siteIds).toEqual(expected.siteIds);
    expect(scope.organizationStatus).toBe(expected.organizationStatus);
    expect(combined.value.workspace).toEqual(separate.value.workspace);
    if (expected.kind === 'hidden') {
      expect(separate.value.workspace).toBeNull();
      return;
    }
    const workspace = separate.value.workspace;
    if (!workspace) throw new Error('Expected a visible workspace');
    expect(workspace.organization.role).toBe(expected.role);
    expect(workspace.organization.status).toBe(expected.organizationStatus);
    expect(workspace.organization.sites.map((site) => site.id)).toEqual(expected.displaySites);
    expect(workspace.announcementSummary).toEqual(expected.announcementSummary);
    expect(workspace.accessFingerprint).toBe(
      accessFingerprint(userId, workspace.organization, workspace.organizationCount, workspace.platformAdmin, state),
    );
    if (expected.customPermissions) {
      expect(workspace.organization.customRole?.permissions).toEqual(expected.customPermissions);
    }
  });
});
