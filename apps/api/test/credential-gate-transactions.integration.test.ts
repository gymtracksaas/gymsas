import { ConfigService } from '@nestjs/config';
import { MembershipPlansController } from '../src/membership-plans/membership-plans.controller.js';
import { MembershipPlansReadService } from '../src/membership-plans/membership-plans-read.service.js';
import { MembershipPlansWriteService } from '../src/membership-plans/membership-plans-write.service.js';
import { MembershipsController } from '../src/memberships/memberships.controller.js';
import { MembershipsReadService } from '../src/memberships/memberships-read.service.js';
import { MembershipsWriteService } from '../src/memberships/memberships-write.service.js';
import { MembershipPaymentService } from '../src/memberships/membership-payment.service.js';
import { CoverageBatchService } from '../src/memberships/coverage-batch.service.js';
import { StaffRolesController } from '../src/staff-roles/staff-roles.controller.js';
import { StaffRolesReadService } from '../src/staff-roles/staff-roles-read.service.js';
import { StaffRolesWriteService } from '../src/staff-roles/staff-roles-write.service.js';
import { SitesController } from '../src/sites/sites.controller.js';
import { SitesService } from '../src/sites/sites.service.js';
import { MembershipDeadlinesController } from '../src/membership-deadlines/membership-deadlines.controller.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { RenewalService } from '../src/membership-deadlines/renewal.service.js';
import { MembershipPeriodsController } from '../src/payments/financial.controller.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { FinancialWriteService } from '../src/payments/financial-write.service.js';
import { CashCommandController } from '../src/payments/cash-command.controller.js';
import { CashCommandService } from '../src/payments/cash-command.service.js';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { DatabaseService } from '../src/database/database.service.js';
import { AuthAdminService } from '../src/auth-admin/auth-admin.service.js';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { ResendCredentialMailService } from '../src/mail/resend-credential-mail.service.js';
import { MembersController } from '../src/members/members.controller.js';
import { StaffController } from '../src/staff/staff.controller.js';
import { StaffReadService } from '../src/staff/staff-read.service.js';
import { StaffWriteService } from '../src/staff/staff-write.service.js';
import { PlatformAdminGuard } from '../src/platform-admin/platform-admin.guard.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { MembersReadService } from '../src/members/members-read.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { RegisterAndCollectService } from '../src/members/register-and-collect.service.js';
import {
  customerFixture,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas, atlasOne, atlasTwo, atlasOwner, atlasManager, revokedManager } = customerFixture;
const users: Record<string, string> = { owner: atlasOwner, manager: atlasManager, revoked: revokedManager };

let harness: CustomerPostgresHarness;
let database: DatabaseService;
let app: INestApplication;
let staffConfigured = true;

const post = (token: string, body: unknown) => request(app.getHttpServer()).post('/members')
  .set('Authorization', `Bearer ${token}`).set('X-Organization-Id', atlas).send(body as object);

const member = (siteId: string, lastName: string) => ({
  siteId, firstName: 'Gate', lastName, phone: null, email: null, status: 'active',
});

async function membersNamed(lastName: string): Promise<number> {
  const [row] = await harness.admin<{ count: number }[]>`
    SELECT count(*)::int AS count FROM app.customers WHERE last_name = ${lastName}`;
  return row?.count ?? -1;
}

async function setGate(state: 'change_required' | 'revoked') {
  const issued = new Date(Date.now() - 60_000);
  await harness.admin`INSERT INTO private.credential_gates
    (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, revoked_at)
    VALUES (${atlasOwner}, 1, ${state}, ${atlas}, ${issued}, ${new Date(issued.getTime() + 72 * 3_600_000)},
      ${issued}, ${state === 'revoked' ? new Date() : null})`;
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  database = harness.database;
  const gate = new CredentialGateService(database);
  const module = await Test.createTestingModule({
    providers: [
      SupabaseJwtGuard,
      { provide: MembershipPlansReadService, useValue: {} },
      { provide: MembershipPlansWriteService, useValue: new MembershipPlansWriteService(database) },
      { provide: MembershipsReadService, useValue: {} },
      { provide: MembershipsWriteService, useValue: new MembershipsWriteService(database) },
      { provide: MembershipPaymentService, useValue: new MembershipPaymentService(database) },
      { provide: CoverageBatchService, useValue: new CoverageBatchService(database) },
      { provide: StaffRolesReadService, useValue: {} },
      { provide: StaffRolesWriteService, useValue: new StaffRolesWriteService(database, {} as AdminAuditService) },
      { provide: SitesService, useValue: new SitesService(database) },
      { provide: MembershipDeadlinesService, useValue: new MembershipDeadlinesService(database, RbacRolloutState.disabled(), gate) },
      { provide: RenewalService, useValue: new RenewalService(database) },
      { provide: FinancialReadService, useValue: {} },
      { provide: FinancialWriteService, useValue: new FinancialWriteService(database) },
      { provide: CashCommandService, useValue: new CashCommandService(database, new ConfigService()) },
      {
        provide: SupabaseJwtService,
        useValue: {
          verify: async (token: string) => {
            const userId = users[token];
            if (!userId) throw new Error('Invalid synthetic JWT');
            return { id: userId };
          },
        },
      },
      { provide: CredentialGateService, useValue: gate },
      { provide: MembersReadService, useValue: new MembersReadService(database, RbacRolloutState.disabled(), gate) },
      { provide: MembersWriteService, useValue: new MembersWriteService(database) },
      { provide: RegisterAndCollectService, useValue: new RegisterAndCollectService(database) },
      {
        provide: StaffWriteService,
        useValue: new StaffWriteService(
          database,
          { isConfigured: () => staffConfigured } as unknown as AuthAdminService,
          { record: async () => undefined } as unknown as AdminAuditService,
          { sendCredential: async () => ({ kind: 'rejected' }) } as unknown as ResendCredentialMailService,
        ),
      },
      { provide: StaffReadService, useValue: {} },
      { provide: PlatformAdminGuard, useValue: { canActivate: () => true } },
      { provide: DatabaseService, useValue: database },
      { provide: PlatformAdminService, useValue: { isEligible: async () => true } },
    ],
    controllers: [MembersController, StaffController, MembershipPlansController, MembershipsController, StaffRolesController, SitesController, MembershipDeadlinesController, MembershipPeriodsController, CashCommandController],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180_000);

afterEach(async () => {
  vi.restoreAllMocks();
  staffConfigured = true;
  await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
});

afterAll(async () => {
  await app?.close();
  await harness?.close();
});

describe('customer writes check the credential gate inside their own transaction', () => {
  it('creates and edits a member with one write transaction and no separate gate read', async () => {
    const reads = vi.spyOn(database, 'withIdentity');
    const writes = vi.spyOn(database, 'withIdentityWrite');
    const created = await post('owner', member(atlasOne, 'SingleWrite')).expect(201);
    expect(reads).not.toHaveBeenCalled();
    expect(writes).toHaveBeenCalledOnce();

    writes.mockClear();
    await request(app.getHttpServer()).patch(`/members/${created.body.id}`)
      .set('Authorization', 'Bearer owner').set('X-Organization-Id', atlas)
      .send({ lastName: 'SingleWriteEdited' }).expect(200);
    expect(reads).not.toHaveBeenCalled();
    expect(writes).toHaveBeenCalledOnce();
  });

  it.each([
    ['change_required', 403, 'FORBIDDEN'],
    ['revoked', 403, 'FORBIDDEN'],
  ] as const)('answers a %s gate before validating malformed input', async (state, status, code) => {
    await setGate(state);
    const malformed = await post('owner', { siteId: 'not-a-uuid', unexpected: true });
    expect(malformed.status).toBe(status);
    expect(malformed.body).toMatchObject({ code });
    const wellFormed = await post('owner', member(atlasOne, `Gated${state}`));
    expect(wellFormed.status).toBe(status);
    expect(wellFormed.body).toEqual(malformed.body);
    expect(await membersNamed(`Gated${state}`)).toBe(0);
  });

  it('answers 503 instead of 400 when the gate cannot be read for malformed input', async () => {
    vi.spyOn(database, 'withIdentity').mockRejectedValue(new Error('pool exhausted'));
    vi.spyOn(database, 'withIdentityWrite').mockRejectedValue(new Error('pool exhausted'));
    const malformed = await post('owner', { siteId: 'not-a-uuid' });
    expect(malformed.status).toBe(503);
    expect(malformed.body).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    const wellFormed = await post('owner', member(atlasOne, 'Unavailable'));
    expect(wellFormed.status).toBe(503);
    expect(wellFormed.body).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(await membersNamed('Unavailable')).toBe(0);
  });

  it('keeps validation errors for an allowed identity and denies revoked or unassigned staff without writing', async () => {
    await post('owner', { siteId: 'not-a-uuid' }).expect(400);
    await post('revoked', member(atlasOne, 'RevokedStaff')).expect(403);
    await post('manager', member(atlasTwo, 'UnassignedSite')).expect(403);
    expect(await membersNamed('RevokedStaff')).toBe(0);
    expect(await membersNamed('UnassignedSite')).toBe(0);
  });

  it('sees a gate set while the identity is already signed in on the very next write', async () => {
    await post('owner', member(atlasOne, 'BeforeGate')).expect(201);
    await setGate('change_required');
    await post('owner', member(atlasOne, 'AfterGate')).expect(403);
    expect(await membersNamed('AfterGate')).toBe(0);
  });
});

describe('staff provisioning keeps the gate ahead of configuration and input', () => {
  const staffPost = (token: string, body: unknown) => request(app.getHttpServer()).post('/staff')
    .set('Authorization', `Bearer ${token}`).set('X-Organization-Id', atlas)
    .set('Idempotency-Key', 'integration-idempotency-key').send(body as object);

  const validStaff = {
    displayName: 'Gate Staff', email: 'gate.staff@example.com',
    customRoleId: '00000000-0000-4000-8000-000000000099', siteIds: [],
  };

  it('answers a revoked gate before an unconfigured provider or malformed body', async () => {
    staffConfigured = false;
    await setGate('revoked');
    const writes = vi.spyOn(database, 'withIdentityWrite');
    const reads = vi.spyOn(database, 'withIdentity');
    const malformed = await staffPost('owner', { unexpected: true });
    expect(malformed.status).toBe(403);
    expect(malformed.body).toMatchObject({ code: 'FORBIDDEN' });
    expect(writes).toHaveBeenCalledOnce();
    expect(reads).not.toHaveBeenCalled();
    const [row] = await harness.admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM private.staff_provisioning_operations`;
    expect(row?.count).toBe(0);
  });

  it('answers 503 for an allowed identity when provisioning is unconfigured', async () => {
    staffConfigured = false;
    const response = await staffPost('owner', validStaff);
    expect(response.status).toBe(503);
  });

  it('validates a malformed body after the gate in the same transaction', async () => {
    staffConfigured = true;
    const writes = vi.spyOn(database, 'withIdentityWrite');
    const reads = vi.spyOn(database, 'withIdentity');
    const response = await staffPost('owner', { unexpected: true });
    expect(response.status).toBe(400);
    expect(writes).toHaveBeenCalledOnce();
    expect(reads).not.toHaveBeenCalled();
  });
});

const writePaths = [
  'members', 'members/register-and-collect', 'memberships', 'membership-plans',
  'membership-deadlines/bad/renewal', 'membership-periods', 'payments', 'payments/bad/reversals', 'payments/bad/returns', 'payments/bad/replacements',
  'payments/cash-code', 'sites', 'staff', 'staff/bad/assignment-edits',
  'staff/bad/assignment-edits/confirm', 'staff/bad/deactivate', 'staff/bad/cash-pin/reset',
  'staff-roles', 'staff-roles/bad/permission-edits', 'staff-roles/bad/permission-edits/confirm',
].map((path) => ({ method: 'post' as const, path }));

const readPostPaths = [{ method: 'post' as const, path: 'membership-deadlines/bad/message-check' }];

const patchPaths = ['members/bad', 'memberships/bad', 'membership-plans/bad', 'sites/bad', 'payments/cash-pin-policy']
  .map((path) => ({ method: 'patch' as const, path }));

describe('credential ordering across all customer writes and body reads', () => {
  it.each([...writePaths, ...readPostPaths, ...patchPaths])('$method $path checks credentials once before parsing', async ({ method, path }) => {
    const send = () => request(app.getHttpServer())[method]('/' + path)
      .set('Authorization', 'Bearer owner').set('X-Organization-Id', 'bad').send({ unexpected: true });
    const reads = vi.spyOn(database, 'withIdentity');
    const writes = vi.spyOn(database, 'withIdentityWrite');
    const expectOne = () => {
      expect(reads.mock.calls.length + writes.mock.calls.length).toBe(1);
      reads.mockClear();
      writes.mockClear();
    };
    await send().expect(400);
    expectOne();
    await setGate('revoked');
    await send().expect(403);
    expectOne();
    reads.mockRejectedValue(new Error('pool exhausted'));
    writes.mockRejectedValue(new Error('pool exhausted'));
    await send().expect(503);
    expectOne();
  });
});
