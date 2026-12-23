import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DashboardOverviewController } from '../src/dashboard-overview/dashboard-overview.controller.js';
import { DashboardOverviewService } from '../src/dashboard-overview/dashboard-overview.service.js';
import type { DatabaseService } from '../src/database/database.service.js';
import { AccessCheckController } from '../src/me/access-check.controller.js';
import { AccessCheckService } from '../src/me/access-check.service.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime, type DatabaseOperationName } from '../src/telemetry/telemetry.runtime.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas, rif, atlasOne, atlasTwo } = customerFixture;
const rollout = new RbacRolloutState(['members.read', 'memberships.read', 'plans.read', 'payments.summary.read']);
const customUser = id(9101);
const customRole = id(9102);
const customMembership = id(9103);
const managerMembership = id(33);
const gatedUser = id(9120);
const platformManager = id(9130);
const supervisorUser = id(9140);
const supervisorRole = id(9141);
const supervisorMembership = id(9142);
const supervisorAtlasOne = id(9143);
const supervisorAtlasTwo = id(9144);

const jwtUsers: Record<string, string> = {
  owner: customerFixture.atlasOwner,
  manager: customerFixture.atlasManager,
  dual: customerFixture.dualUser,
  platformOnly: customerFixture.platformOnly,
  revoked: customerFixture.revokedManager,
  provisioning: customerFixture.provisioningOwner,
  custom: customUser,
  suspended: customerFixture.suspendedOwner,
  gated: gatedUser,
  platformManager,
  supervisor: supervisorUser,
};

let harness: CustomerPostgresHarness | undefined;
let database: DatabaseService;
let app: INestApplication;

function authorized(token: string, path: string, organizationId?: string) {
  const call = request(app.getHttpServer()).get(path).set('Authorization', 'Bearer ' + token);
  return organizationId === undefined ? call : call.set('X-Organization-Id', organizationId);
}

function lines(text: string): Array<Record<string, unknown>> {
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function fingerprint(token: string, organizationId = atlas): Promise<string> {
  const response = await authorized(token, '/access-check', organizationId).expect(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(Object.keys(response.body as object).sort()).toEqual(['accessFingerprint', 'organizationId']);
  expect(response.body.organizationId).toBe(organizationId);
  return response.body.accessFingerprint as string;
}

async function recordOperations<T>(work: () => PromiseLike<T>): Promise<{ result: T; operations: string[] }> {
  const previous = getActiveTelemetryRuntime();
  const operations: string[] = [];
  setActiveTelemetryRuntime({
    reportUnexpectedError: () => undefined,
    async traceDatabaseOperation(operation, run) {
      operations.push(operation);
      return run(() => undefined);
    },
  });
  try {
    return { result: await work(), operations };
  } finally {
    setActiveTelemetryRuntime(previous);
  }
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  await harness.admin.begin(async (tx) => {
    await tx`INSERT INTO auth.users VALUES (${customUser})`;
    await tx`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
      VALUES (${customRole}, ${atlas}, 'Access desk', 1)`;
    await tx`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES (${customRole}, 'members.read')`;
    await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id)
      VALUES (${customMembership}, ${atlas}, ${customUser}, NULL, ${customRole})`;
    await tx`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
      VALUES (${id(9104)}, ${atlas}, ${customMembership}, ${atlasOne})`;
    await tx`INSERT INTO auth.users VALUES (${gatedUser})`;
    await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role)
      VALUES (${id(9121)}, ${atlas}, ${gatedUser}, 'manager')`;
    await tx`INSERT INTO auth.users VALUES (${platformManager})`;
    await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role)
      VALUES (${id(9131)}, ${atlas}, ${platformManager}, 'manager')`;
    await tx`INSERT INTO private.platform_admins(auth_user_id) VALUES (${platformManager})`;
    const issued = new Date(Date.now() - 60_000);
    await tx`INSERT INTO private.credential_gates
      (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before)
      VALUES (${gatedUser}, 1, 'change_required', ${atlas}, ${issued},
        ${new Date(issued.getTime() + 72 * 3_600_000)}, ${issued})`;
    await tx`INSERT INTO auth.users VALUES (${supervisorUser})`;
    await tx`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
      VALUES (${supervisorRole}, ${atlas}, 'Cash supervisor', 1)`;
    await tx`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
      (${supervisorRole}, 'payments.summary.read'),
      (${supervisorRole}, 'memberships.read'),
      (${supervisorRole}, 'members.read')`;
    await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id)
      VALUES (${supervisorMembership}, ${atlas}, ${supervisorUser}, NULL, ${supervisorRole})`;
    await tx`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
      (${supervisorAtlasOne}, ${atlas}, ${supervisorMembership}, ${atlasOne}),
      (${supervisorAtlasTwo}, ${atlas}, ${supervisorMembership}, ${atlasTwo})`;
    await tx`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status) VALUES
      (${id(9150)}, ${atlas}, ${atlasOne}, ${id(50)}, ${id(70)}, '2026-10-01', '2026-11-01', '2026-10-01', 25000, 'expected'),
      (${id(9151)}, ${atlas}, ${atlasTwo}, ${id(51)}, ${id(71)}, '2026-10-01', '2026-11-01', '2026-10-01', 25000, 'expected')`;
    await tx`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at,
        recorded_by_auth_user_id, collected_site_id) VALUES
      (${id(9160)}, ${atlas}, ${id(9150)}, 30000, now(), ${customerFixture.atlasOwner}, ${atlasOne}),
      (${id(9161)}, ${atlas}, ${id(9151)}, 7000, now(), ${customerFixture.atlasOwner}, ${atlasOne}),
      (${id(9162)}, ${atlas}, ${id(9151)}, 50000, now(), ${customerFixture.atlasOwner}, ${atlasTwo})`;
  });
  database = harness.database;
  const gate = new CredentialGateService(database);
  const module = await Test.createTestingModule({
    controllers: [DashboardOverviewController, AccessCheckController],
    providers: [
      SupabaseJwtGuard,
      DashboardOverviewService,
      { provide: SupabaseJwtService, useValue: { verify: async (token: string) => {
        const userId = jwtUsers[token];
        if (!userId) throw new Error('Invalid synthetic JWT');
        return { id: userId };
      } } },
      { provide: CredentialGateService, useValue: gate },
      { provide: RbacRolloutState, useValue: rollout },
      { provide: FinancialReadService, useValue: new FinancialReadService(database, rollout) },
      { provide: MembershipDeadlinesService, useValue: new MembershipDeadlinesService(database, rollout, gate) },
      { provide: AccessCheckService, useValue: new AccessCheckService(gate, rollout) },
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

describe('GET /dashboard-overview?entry=login', () => {
  it('opens the only workspace first without an organization header', async () => {
    const response = await authorized('owner', '/dashboard-overview?entry=login').expect(200);
    expect(response.headers['cache-control']).toBe('private, no-store, no-transform');
    const records = lines(response.text);
    expect(Object.keys(records[0]!)).toEqual(['workspace']);
    expect(records[0]!.workspace).toMatchObject({
      user: { id: customerFixture.atlasOwner },
      organization: { id: atlas, role: 'owner' },
      organizationCount: 1,
      accessFingerprint: await fingerprint('owner'),
    });
    expect(records.map((record) => Object.keys(record)[0])).toEqual(['workspace', 'upcoming', 'expired', 'overdue', 'summary']);
  });

  it.each([
    ['manager', 'manager', ['workspace', 'upcoming', 'expired', 'overdue']],
    ['custom', 'custom', ['workspace']],
    ['suspended', 'owner', ['workspace', 'upcoming', 'expired', 'overdue', 'summary']],
  ])('opens the only workspace of the %s caller with the sections of that role', async (token, role, sections) => {
    const records = lines((await authorized(token, '/dashboard-overview?entry=login').expect(200)).text);
    expect(records[0]!.workspace).toMatchObject({
      user: { id: jwtUsers[token] }, organization: { role }, organizationCount: 1, platformAdmin: false,
    });
    expect(records.map((record) => Object.keys(record)[0])).toEqual(sections);
  });

  it('refuses the entry without a verified session', async () => {
    await request(app.getHttpServer()).get('/dashboard-overview?entry=login').expect(401);
    await authorized('expired', '/dashboard-overview?entry=login').expect(401);
  });

  it.each([
    ['dual', 'choose'],
    ['platformOnly', 'admin'],
    ['revoked', 'no-access'],
    ['provisioning', 'start'],
    ['platformManager', 'start'],
  ])('routes %s to %s with no workspace or widget work', async (token, route) => {
    const { result, operations } = await recordOperations(() => authorized(token, '/dashboard-overview?entry=login').expect(200));
    expect(lines(result.text)).toEqual([{ route }]);
    expect(operations).toContain('dashboard_entry');
    for (const unauthorized of ['customer_scope', 'customer_workspace', 'selected_workspace', 'dashboard_upcoming', 'dashboard_expired', 'dashboard_expired_overdue', 'dashboard_cash_summary', 'payments_summary_rows'] as const) {
      expect(operations).not.toContain(unauthorized);
    }
  });

  it.each([
    ['an organization header in the entry mode', '/dashboard-overview?entry=login', atlas],
    ['an unknown entry mode', '/dashboard-overview?entry=sidebar', undefined],
    ['a missing organization without the entry mode', '/dashboard-overview', undefined],
  ])('rejects %s', async (_name, path, organizationId) => {
    const response = await authorized('owner', path, organizationId).expect(400);
    expect(response.body).toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('answers a credential-restricted account with its gate denial before any entry work', async () => {
    const { result, operations } = await recordOperations(() => authorized('gated', '/dashboard-overview?entry=login').expect(403));
    expect(result.body).toMatchObject({ code: 'PASSWORD_CHANGE_REQUIRED' });
    expect(result.headers['content-type']).toMatch(/application\/json/);
    expect(operations).not.toContain('dashboard_entry');
    expect(operations).not.toContain('customer_scope');
    expect(operations).not.toContain('customer_workspace');
  });

  it.each([
    ['the login entry', '/dashboard-overview?entry=login', undefined],
    ['an explicit selection', '/dashboard-overview', atlas],
  ])('resolves live scope and the workspace in one statement for %s', async (_name, path, organizationId) => {
    const { result, operations } = await recordOperations(() => authorized('owner', path, organizationId).expect(200));
    expect(Object.keys(lines(result.text)[0]!)).toEqual(['workspace']);
    expect(operations.filter((operation) => operation === 'customer_workspace')).toHaveLength(1);
    expect(operations).not.toContain('customer_scope');
    expect(operations).not.toContain('selected_workspace');
    expect(operations.indexOf('customer_workspace')).toBeLessThan(operations.indexOf('dashboard_upcoming'));
  });

  it('refuses the dashboard when the membership is revoked just before the combined projection', async () => {
    const previous = getActiveTelemetryRuntime();
    const operations: DatabaseOperationName[] = [];
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      async traceDatabaseOperation(operation, run) {
        operations.push(operation);
        if (operation === 'customer_workspace') {
          await harness!.admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${managerMembership}`;
        }
        return run(() => undefined);
      },
    });
    try {
      const denied = await authorized('manager', '/dashboard-overview', atlas).expect(403);
      expect(denied.body).toMatchObject({ code: 'FORBIDDEN' });
      expect(denied.headers['content-type']).toMatch(/application\/json/);
      for (const unexpected of ['dashboard_upcoming', 'dashboard_expired', 'dashboard_expired_overdue', 'dashboard_cash_summary'] as const) {
        expect(operations).not.toContain(unexpected);
      }
    } finally {
      setActiveTelemetryRuntime(previous);
      await harness!.admin`UPDATE app.staff_memberships SET revoked_at = NULL WHERE id = ${managerMembership}`;
    }
    await authorized('manager', '/dashboard-overview', atlas).expect(200);
  });

  it('reuses the lightweight request, workspace and section timing operations', async () => {
    const { result, operations } = await recordOperations(() =>
      authorized('owner', '/dashboard-overview', atlas).expect(200));
    expect(Object.keys(lines(result.text)[0]!)).toEqual(['workspace']);
    expect(operations).toEqual(expect.arrayContaining([
      'identity_read',
      'customer_workspace',
      'dashboard_upcoming',
      'dashboard_expired_overdue',
      'dashboard_cash_summary',
    ]));
    expect(operations.filter((operation) => operation === 'customer_workspace')).toHaveLength(1);
    expect(operations.indexOf('customer_workspace')).toBeLessThan(operations.indexOf('dashboard_upcoming'));
    expect(operations).not.toContain('dashboard_deadlines_pair');
    expect(operations).not.toContain('dashboard_expired');
    expect(operations).not.toContain('dashboard_overdue');
    expect(operations.filter((operation) => operation === 'membership_deadline_rows')).toHaveLength(2);
  });

  it('keeps refusing a foreign organization on the explicit path', async () => {
    const response = await authorized('owner', '/dashboard-overview', rif).expect(403);
    expect(response.body).toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('GET /dashboard-overview cash section follows the next request', () => {
  const bucket = (count: number, netAmountMinor: string) =>
    ({ count, netAmountMinor, reversedCount: 0, reversedAmountMinor: '0' });
  const one = { siteId: atlasOne, siteName: 'Atlas One', month: bucket(2, '37000') };
  const two = { siteId: atlasTwo, siteName: 'Atlas Two', month: bucket(1, '50000') };
  const bothSites = { month: bucket(3, '87000'), sites: [one, two] };

  type CashSection = {
    today: object;
    week: object;
    month: object;
    sites: Array<{ siteId: string; siteName: string; month: object }>;
  };

  async function supervisorSections() {
    const response = await authorized('supervisor', '/dashboard-overview', atlas).expect(200);
    return Object.assign({}, ...lines(response.text)) as { upcoming?: object | null; expired?: object | null; summary?: CashSection };
  }

  async function supervisorMonth() {
    const { summary } = await supervisorSections();
    return {
      month: summary?.month,
      sites: summary?.sites.map(({ siteId, siteName, month }) => ({ siteId, siteName, month })),
    };
  }

  const removeSites = (assignments: string[]) =>
    harness!.admin`UPDATE app.site_assignments SET revoked_at = now() WHERE id IN ${harness!.admin(assignments)}`;
  const restoreSites = () =>
    harness!.admin`UPDATE app.site_assignments SET revoked_at = NULL WHERE staff_membership_id = ${supervisorMembership}`;

  it('drops a removed site and its total from the next request', async () => {
    expect(await supervisorMonth()).toEqual(bothSites);
    try {
      await removeSites([supervisorAtlasOne]);
      expect(await supervisorMonth()).toEqual({ month: two.month, sites: [two] });
    } finally {
      await restoreSites();
    }
    expect(await supervisorMonth()).toEqual(bothSites);
  });

  it('shows no site and zero totals after the last site is removed', async () => {
    expect(await supervisorMonth()).toEqual(bothSites);
    try {
      await removeSites([supervisorAtlasOne, supervisorAtlasTwo]);
      const zero = bucket(0, '0');
      expect((await supervisorSections()).summary).toMatchObject({ today: zero, week: zero, month: zero, sites: [] });
    } finally {
      await restoreSites();
    }
  });

  it('keeps loading without a cash section after the permission leaves the role', async () => {
    expect(await supervisorMonth()).toEqual(bothSites);
    try {
      await harness!.admin`DELETE FROM app.staff_role_permissions
        WHERE staff_role_id = ${supervisorRole} AND permission_key = 'payments.summary.read'`;
      const after = await supervisorSections();
      expect(after).not.toHaveProperty('summary');
      expect(after.upcoming).toMatchObject({ items: expect.any(Array) });
      expect(after.expired).toMatchObject({ items: expect.any(Array) });
    } finally {
      await harness!.admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
        VALUES (${supervisorRole}, 'payments.summary.read') ON CONFLICT DO NOTHING`;
    }
    expect(await supervisorMonth()).toEqual(bothSites);
  });

  it('refuses a platform administrator without a membership', async () => {
    const response = await authorized('platformOnly', '/dashboard-overview', atlas).expect(403);
    expect(response.body).toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('GET /access-check', () => {
  it('matches the initial workspace fingerprint and runs no scope, widget or financial SQL', async () => {
    const overview = await authorized('manager', '/dashboard-overview', atlas).expect(200);
    const initial = (lines(overview.text)[0]!.workspace as { accessFingerprint: string }).accessFingerprint;

    const { result, operations } = await recordOperations(() => fingerprint('manager'));
    expect(result).toBe(initial);
    expect(operations.filter((operation) => operation === 'access_check')).toHaveLength(1);
    for (const unexpected of ['me_context', 'customer_scope', 'customer_workspace', 'selected_workspace', 'dashboard_upcoming', 'dashboard_expired', 'dashboard_expired_overdue', 'dashboard_cash_summary', 'payments_summary_rows'] as const) {
      expect(operations).not.toContain(unexpected);
    }
    expect(await fingerprint('manager')).toBe(initial);
  });

  it('changes on site reassignment and returns once the assignment is revoked again', async () => {
    const before = await fingerprint('manager');
    await harness!.admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
      VALUES (${id(9110)}, ${atlas}, ${managerMembership}, ${atlasTwo})`;
    const reassigned = await fingerprint('manager');
    expect(reassigned).not.toBe(before);
    await harness!.admin`UPDATE app.site_assignments SET revoked_at = now() WHERE id = ${id(9110)}`;
    expect(await fingerprint('manager')).toBe(before);
  });

  it('changes when the organization lifecycle changes', async () => {
    const before = await fingerprint('owner');
    await harness!.admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${atlas}`;
    try {
      expect(await fingerprint('owner')).not.toBe(before);
    } finally {
      await harness!.admin`UPDATE app.organizations SET status = 'active' WHERE id = ${atlas}`;
    }
    expect(await fingerprint('owner')).toBe(before);
  });

  it('changes when a custom role gains an activated grant', async () => {
    const before = await fingerprint('custom');
    await harness!.admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES (${customRole}, 'plans.read')`;
    expect(await fingerprint('custom')).not.toBe(before);
  });

  it('denies a foreign organization, a non-member and a revoked membership', async () => {
    await authorized('owner', '/access-check', rif).expect(403);
    await authorized('platformOnly', '/access-check', atlas).expect(403);
    await authorized('revoked', '/access-check', atlas).expect(403);

    await fingerprint('dual');
    await harness!.admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${id(30)}`;
    const revoked = await authorized('dual', '/access-check', atlas).expect(403);
    expect(revoked.body).toMatchObject({ code: 'FORBIDDEN' });
    expect(revoked.headers['cache-control']).toBe('private, no-store');
  });

  it('answers a credential-restricted account with its gate denial without the projection', async () => {
    const { result, operations } = await recordOperations(() => authorized('gated', '/access-check', atlas).expect(403));
    expect(result.body).toMatchObject({ code: 'PASSWORD_CHANGE_REQUIRED' });
    expect(result.headers['cache-control']).toBe('private, no-store');
    expect(operations).not.toContain('access_check');
  });

  it('rejects missing or malformed selection and unauthenticated callers', async () => {
    await authorized('owner', '/access-check').expect(400);
    await authorized('owner', '/access-check', 'not-a-uuid').expect(400);
    await authorized('owner', '/access-check?fingerprint=x', atlas).expect(400);
    await request(app.getHttpServer()).get('/access-check').set('X-Organization-Id', atlas).expect(401);
  });
});
