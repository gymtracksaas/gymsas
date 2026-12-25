import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import type { AuthAdminCreateOutcome, AuthAdminLookupOutcome } from '../src/auth-admin/auth-admin.service.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { StaffController } from '../src/staff/staff.controller.js';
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
 * GYM-83 — Owner creates a custom-role staff member.
 *
 * The database is the real restricted-role PostgreSQL fixture: the membership,
 * site-assignment, credential-gate, delivery-intent, operation-ledger and audit
 * writes all pass the reviewed RLS policies and column grants. The Auth and mail
 * adapters are doubles because this task must never call a real provider; their
 * outcomes (created, unknown, email exists) are scripted per case.
 */

const { atlas, rif, suspendedOrg } = customerFixture;

let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;
let app: INestApplication;

const jwtUsers: Record<string, string> = {
  owner: id(11),
  manager: id(12),
  rifOwner: id(60),
};
const verifyJwt = async (token: string) => {
  const userId = jwtUsers[token];
  if (!userId) throw new Error('Invalid synthetic JWT');
  return { id: userId };
};

type Principal = { id: string; email: string; operationId: string | null };
type CreateInput = { principalId: string; email: string; operationId: string };
const principals = new Map<string, Principal>();
// Deterministic script for concurrency tests: one entry per create call.
const createScript: Array<
  (input: CreateInput) => Promise<AuthAdminCreateOutcome>
> = [];
let createMode: 'created' | 'unknown-with-create' | 'unknown-without-create' | 'email-exists' = 'created';
let passwordUpdateMode: 'updated' | 'unknown' = 'updated';
const sent = vi.fn<(input: { to: string; temporaryPassword: string }) => Promise<{ kind: 'sent' } | { kind: 'rejected' }>>(
  async () => ({ kind: 'sent' }),
);

async function completeCreate(
  input: CreateInput,
): Promise<AuthAdminCreateOutcome> {
  principals.set(input.principalId, {
    id: input.principalId,
    email: input.email,
    operationId: input.operationId,
  });
  await admin`INSERT INTO auth.users(id) VALUES (${input.principalId}) ON CONFLICT DO NOTHING`;
  return { kind: 'created', principal: { id: input.principalId, email: input.email } };
}

const authAdmin = {
  isConfigured: () => true,
  createPrincipal: async (input: CreateInput): Promise<AuthAdminCreateOutcome> => {
    const scripted = createScript.shift();
    if (scripted) return scripted(input);
    if (createMode === 'email-exists') return { kind: 'email_exists' };
    const existing = [...principals.values()].find(
      (principal) => principal.email.toLowerCase() === input.email.toLowerCase(),
    );
    if (existing) return { kind: 'email_exists' };
    if (createMode === 'unknown-without-create') return { kind: 'unknown' };
    if (createMode === 'unknown-with-create') {
      await completeCreate(input);
      return { kind: 'unknown' };
    }
    return completeCreate(input);
  },
  findPrincipalById: async (principalId: string): Promise<AuthAdminLookupOutcome> => {
    const principal = principals.get(principalId);
    if (!principal) return { kind: 'absent' };
    return {
      kind: 'found',
      principal: { id: principal.id, email: principal.email },
      operationId: principal.operationId,
    };
  },
  setInitialCredential: async () =>
    passwordUpdateMode === 'updated'
      ? ({ kind: 'updated' } as const)
      : ({ kind: 'unknown' } as const),
  signOutGlobal: async () => ({ kind: 'signed-out' } as const),
};

const mail = { sendCredential: sent };

const api = (token = 'owner', organizationId = atlas) => ({
  post: (path: string, key?: string, body?: unknown) => {
    const call = request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId);
    if (key) call.set('Idempotency-Key', key);
    return body === undefined ? call : call.send(body as object);
  },
  get: (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const key = (suffix: string) => `staff-create-${suffix}-0000000000000001`;
const uniqueEmail = () => `staff-${Date.now()}-${Math.random().toString(16).slice(2)}@atlas.test`;

async function createRole(permissions: string[] = ['members.read'], organizationId = atlas): Promise<string> {
  const roleId = randomUUID();
  await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
    VALUES (${roleId}, ${organizationId}, ${`Role ${Date.now()} ${Math.random()}`}, 1)`;
  for (const permission of permissions) {
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES (${roleId}, ${permission})`;
  }
  return roleId;
}

const body = (customRoleId: string, overrides: Record<string, unknown> = {}) => ({
  displayName: 'Nour Staff',
  email: uniqueEmail(),
  customRoleId,
  siteIds: [],
  ...overrides,
});

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 2 });
  admin = harness.admin;
  database = harness.database;
  await admin`INSERT INTO auth.users(id) VALUES (${id(60)})`;
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, revoked_at)
    VALUES (${id(61)}, ${rif}, ${id(60)}, 'owner', NULL)`;

  const module = await Test.createTestingModule({
    controllers: [StaffController],
    providers: [
      SupabaseJwtGuard,
      PlatformAdminService,
      { provide: DatabaseService, useValue: database },
      realCredentialGateProvider(database),
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: StaffReadService, useValue: new StaffReadService(database) },
      {
        provide: StaffWriteService,
        useValue: new StaffWriteService(
          database,
          authAdmin as never,
          new AdminAuditService(),
          mail as never,
        ),
      },
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

beforeEach(() => {
  createMode = 'created';
  createScript.length = 0;
  passwordUpdateMode = 'updated';
  sent.mockClear();
});

async function expectAuthoritativeSingleSuccess(
  email: string,
  operationId: string,
  deliveryStatus = 'sent',
): Promise<void> {
  const [operation] = await admin`SELECT status, failure_code FROM private.staff_provisioning_operations
    WHERE id = ${operationId}`;
  expect(operation).toMatchObject({ status: 'finalized', failure_code: null });
  const memberships = await admin`SELECT id, auth_user_id FROM app.staff_memberships
    WHERE organization_id = ${atlas} AND contact_email = ${email}`;
  expect(memberships).toHaveLength(1);
  const gates = await admin`SELECT state, generation, mutation_status FROM private.credential_gates
    WHERE auth_user_id = ${memberships[0]?.auth_user_id}`;
  expect(gates).toEqual([
    { state: 'change_required', generation: 1, mutation_status: null },
  ]);
  const intents = await admin`SELECT status FROM private.credential_delivery_intents
    WHERE staff_operation_id = ${operationId}`;
  expect(intents).toEqual([{ status: deliveryStatus }]);
  const audits = await admin`SELECT event_type, COUNT(*)::int AS count
    FROM private.audit_events WHERE resource_id = ${memberships[0]?.id}
    GROUP BY event_type`;
  expect(audits).toEqual([{ event_type: 'staff.created', count: 1 }]);
  const operationAudits = await admin`SELECT event_type, COUNT(*)::int AS count
    FROM private.audit_events WHERE resource_id = ${operationId}
    GROUP BY event_type`;
  expect(operationAudits).toEqual([{ event_type: 'staff.provisioning_started', count: 1 }]);
  expect(sent).toHaveBeenCalledTimes(1);
}

describe('Owner staff creation through real restricted-role PostgreSQL (GYM-83)', () => {
  it('creates one custom-role membership with a credential gate and no plaintext password', async () => {
    const roleId = await createRole(['members.read', 'plans.read']);
    const email = uniqueEmail();
    const response = await api().post(
      '/staff',
      key('happy'),
      body(roleId, { siteIds: [id(20)], email }),
    ).expect(200);

    expect(response.body).toMatchObject({ status: 'provisioned' });
    expect(typeof response.body.operationId).toBe('string');
    expect(JSON.stringify(response.body)).not.toMatch(/password/i);

    const [membership] = await admin`SELECT id, auth_user_id, role, custom_role_id,
      display_name, contact_email, revoked_at FROM app.staff_memberships
      WHERE organization_id = ${atlas} AND contact_email = ${email}`;
    expect(membership).toMatchObject({
      role: null,
      custom_role_id: roleId,
      display_name: 'Nour Staff',
      contact_email: email,
      revoked_at: null,
    });
    const assignments = await admin`SELECT site_id FROM app.site_assignments
      WHERE staff_membership_id = ${membership?.id}`;
    expect(assignments.map((row) => row.site_id)).toEqual([id(20)]);

    const [gate] = await admin`SELECT state, organization_id, staff_operation_id,
      mutation_status, generation, mutation_id, auth_user_id FROM private.credential_gates
      WHERE auth_user_id = ${membership?.auth_user_id}`;
    expect(gate).toMatchObject({
      state: 'change_required',
      organization_id: atlas,
      staff_operation_id: response.body.operationId,
      mutation_status: null,
      generation: 1,
    });
    const [intent] = await admin`SELECT status, failure_code FROM private.credential_delivery_intents
      WHERE staff_operation_id = ${response.body.operationId}`;
    expect(intent).toMatchObject({ status: 'sent', failure_code: null });

    // Exactly one password was generated for the mail channel and it never
    // reached storage, logs under test or the HTTP response.
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0]?.[0]?.temporaryPassword.length).toBeGreaterThanOrEqual(16);
    expect(sent.mock.calls[0]?.[0]).toMatchObject({ recipient: 'staff' });
    const columns = await admin`SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'private' AND table_name = 'credential_gates'
        AND column_name ILIKE '%password%'`;
    expect(columns).toEqual([]);

    // The directory now reports the profile and the custom role label.
    const listed = await api().get('/staff?limit=100').expect(200);
    const created = listed.body.items.find(
      (item: { id: string }) => item.id === membership?.id,
    );
    expect(created).toMatchObject({
      displayName: 'Nour Staff',
      contactEmail: email,
      customRoleName: expect.any(String),
      role: null,
      siteIds: [id(20)],
    });
  });

  it('assigns every requested site in one create', async () => {
    const roleId = await createRole(['members.read', 'plans.read']);
    const email = uniqueEmail();
    await api().post(
      '/staff',
      key('multi-site'),
      body(roleId, { siteIds: [id(20), id(21)], email }),
    ).expect(200);

    const [membership] = await admin`SELECT id FROM app.staff_memberships
      WHERE organization_id = ${atlas} AND contact_email = ${email}`;
    const assignments = await admin`SELECT site_id FROM app.site_assignments
      WHERE staff_membership_id = ${membership?.id} ORDER BY site_id`;
    expect(assignments.map((row) => row.site_id)).toEqual([id(20), id(21)]);
  });

  it('allows zero sites while organization-wide plan reads still follow the role', async () => {
    const roleId = await createRole(['plans.read']);
    const email = uniqueEmail();
    await api().post('/staff', key('zero-site'), body(roleId, { email })).expect(200);

    const [membership] = await admin`SELECT id, auth_user_id FROM app.staff_memberships
      WHERE organization_id = ${atlas} AND contact_email = ${email}`;
    const assignments = await admin`SELECT count(*)::int AS count FROM app.site_assignments
      WHERE staff_membership_id = ${membership?.id}`;
    expect(assignments[0]?.count).toBe(0);

    // The new identity stays credential-gated until its first password change,
    // so prove the zero-site scope through an ungated holder of the same role
    // rather than by weakening the gate. The scope keeps the organization and
    // drops every site, so an organization-wide grant still applies while
    // site-scoped access cannot.
    const ungated = id(19);
    await admin`INSERT INTO auth.users(id) VALUES (${ungated}) ON CONFLICT DO NOTHING`;
    await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id, revoked_at)
      VALUES (${id(63)}, ${atlas}, ${ungated}, NULL, ${roleId}, NULL)`;
    const { resolveScope } = await import('../src/customer-domain/scope/customer-scope.js');
    const scope = await database.withIdentity(
      ungated,
      (tx) => resolveScope(tx, ungated, atlas),
    );
    expect(scope).toMatchObject({ organizationId: atlas, role: 'custom', siteIds: [] });
    expect(scope.permissions).toContain('plans.read');
    expect(scope.permissions).not.toContain('members.read');
  });

  it('is idempotent for the same key and request and rejects a changed request', async () => {
    const roleId = await createRole();
    const email = uniqueEmail();
    const payload = body(roleId, { email, siteIds: [id(20)] });
    const first = await api().post('/staff', key('idem'), payload).expect(200);
    const second = await api().post('/staff', key('idem'), payload).expect(200);
    expect(second.body.operationId).toBe(first.body.operationId);
    expect(second.body.status).toBe('provisioned');

    const memberships = await admin`SELECT count(*)::int AS count FROM app.staff_memberships
      WHERE organization_id = ${atlas} AND contact_email = ${email}`;
    expect(memberships[0]?.count).toBe(1);
    expect(sent).toHaveBeenCalledTimes(1);

    await api().post('/staff', key('idem'), { ...payload, displayName: 'Changed' }).expect(409);
    const ops = await admin`SELECT count(*)::int AS count FROM private.staff_provisioning_operations
      WHERE organization_id = ${atlas} AND contact_email = ${email}`;
    expect(ops[0]?.count).toBe(1);
  });

  it('fails closed for an existing staff email without creating an identity', async () => {
    const roleId = await createRole();
    const email = uniqueEmail();
    await admin`UPDATE app.staff_memberships SET contact_email = ${email} WHERE id = ${id(61)}`;
    const before = await admin`SELECT count(*)::int AS count FROM private.staff_provisioning_operations`;
    await api().post('/staff', key('existing-email'), body(roleId, { email })).expect(409);
    const after = await admin`SELECT count(*)::int AS count FROM private.staff_provisioning_operations`;
    expect(after[0]?.count).toBe(before[0]?.count);
    expect([...principals.values()].some((principal) => principal.email === email)).toBe(false);
  });

  it('refuses foreign roles, foreign sites, non-Owners, inactive gyms and revoked callers', async () => {
    const roleId = await createRole();
    const rifRoleId = await createRole([], rif);
    const before = await admin`SELECT count(*)::int AS count FROM app.staff_memberships
      WHERE organization_id = ${atlas} AND contact_email LIKE 'staff-%@atlas.test'`;

    await api().post('/staff', key('foreign-role'), body(rifRoleId)).expect(404);
    await api().post('/staff', key('foreign-site'), body(roleId, { siteIds: [id(22)] })).expect(400);
    await api('manager').post('/staff', key('manager'), body(roleId)).expect(403);
    await api('owner', rif).post('/staff', key('cross-gym'), body(roleId)).expect(403);
    await api('owner', suspendedOrg).post('/staff', key('suspended'), body(roleId)).expect(403);

    // A revoked Owner is not live authority even with a valid JWT.
    await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${id(61)}`;
    await api('rifOwner').post('/staff', key('revoked-owner'), body(roleId)).expect(403);
    await admin`UPDATE app.staff_memberships SET revoked_at = NULL WHERE id = ${id(61)}`;

    // No refused attempt created a membership or a cross-tenant assignment.
    const after = await admin`SELECT count(*)::int AS count FROM app.staff_memberships
      WHERE organization_id = ${atlas} AND contact_email LIKE 'staff-%@atlas.test'`;
    expect(after[0]?.count).toBe(before[0]?.count);
    const foreignAssignments = await admin`SELECT count(*)::int AS count FROM app.site_assignments
      WHERE site_id = ${id(22)} AND organization_id = ${atlas}`;
    expect(foreignAssignments[0]?.count).toBe(0);
  });

  it('requires an idempotency key and validates the exact request shape', async () => {
    const roleId = await createRole();
    const missingKey = await api().post('/staff', undefined, body(roleId));
    expect(missingKey.status).toBe(400);
    await api().post('/staff', 'short', body(roleId)).expect(400);
    await api().post('/staff', key('bad-email'), body(roleId, { email: 'not-an-email' })).expect(400);
    await api().post('/staff', key('missing-role'), { displayName: 'A', email: uniqueEmail(), siteIds: [] }).expect(400);
    await api().post('/staff', key('dupe-sites'), body(roleId, { siteIds: [id(20), id(20)] })).expect(400);
    await api().post('/staff', key('extra'), { ...body(roleId), platformAdmin: true }).expect(400);
  });

  it('reconciles an unknown provider outcome without duplicating the identity', async () => {
    const roleId = await createRole();
    const email = uniqueEmail();
    const payload = body(roleId, { email });

    createMode = 'unknown-with-create';
    const first = await api().post('/staff', key('unknown'), payload).expect(200);
    expect(first.body.status).toBe('reconciliation_required');
    let memberships = await admin`SELECT count(*)::int AS count FROM app.staff_memberships
      WHERE organization_id = ${atlas} AND contact_email = ${email}`;
    expect(memberships[0]?.count).toBe(0);

    // The retry correlates the reserved principal and completes the saga.
    createMode = 'created';
    const second = await api().post('/staff', key('unknown'), payload).expect(200);
    expect(second.body).toMatchObject({
      operationId: first.body.operationId,
      status: 'provisioned',
    });
    memberships = await admin`SELECT count(*)::int AS count FROM app.staff_memberships
      WHERE organization_id = ${atlas} AND contact_email = ${email}`;
    expect(memberships[0]?.count).toBe(1);
    expect([...principals.values()].filter((principal) => principal.email === email)).toHaveLength(1);
    const [operation] = await admin`SELECT status, failure_code FROM private.staff_provisioning_operations
      WHERE id = ${first.body.operationId}`;
    expect(operation).toEqual({ status: 'finalized', failure_code: null });
  });

  it('does not finalize when the provider reports the email already exists', async () => {
    const roleId = await createRole();
    const email = uniqueEmail();
    createMode = 'email-exists';
    const unrelatedPrincipal = randomUUID();
    principals.set(unrelatedPrincipal, { id: unrelatedPrincipal, email, operationId: null });
    const response = await api().post('/staff', key('provider-email'), body(roleId, { email })).expect(409);
    expect(response.body.code).toBe('BUSINESS_CONFLICT');
    const memberships = await admin`SELECT count(*)::int AS count FROM app.staff_memberships
      WHERE organization_id = ${atlas} AND contact_email = ${email}`;
    expect(memberships[0]?.count).toBe(0);
    const [operation] = await admin`SELECT status, failure_code FROM private.staff_provisioning_operations
      WHERE organization_id = ${atlas} AND contact_email = ${email}`;
    expect(operation).toMatchObject({ status: 'failed', failure_code: 'EMAIL_EXISTS' });
  });

  it('keeps a genuine initial Auth rejection as a creation conflict', async () => {
    const roleId = await createRole();
    const email = uniqueEmail();
    createScript.push(async () => ({ kind: 'rejected' }));
    const response = await api().post('/staff', key('auth-rejected'), body(roleId, { email })).expect(409);
    expect(response.body.code).toBe('BUSINESS_CONFLICT');
    expect(await admin`SELECT status, failure_code FROM private.staff_provisioning_operations
      WHERE organization_id = ${atlas} AND contact_email = ${email}`).toEqual([
      { status: 'failed', failure_code: 'AUTH_REJECTED' },
    ]);
    expect(await admin`SELECT id FROM app.staff_memberships
      WHERE organization_id = ${atlas} AND contact_email = ${email}`).toHaveLength(0);
    expect(sent).not.toHaveBeenCalled();
  });

  it('keeps the credential gate when the password update outcome is unknown', async () => {
    const roleId = await createRole();
    const email = uniqueEmail();
    passwordUpdateMode = 'unknown';
    const response = await api().post('/staff', key('password-unknown'), body(roleId, { email })).expect(200);
    expect(response.body.status).toBe('reconciliation_required');
    const [gate] = await admin`SELECT state, mutation_status FROM private.credential_gates
      WHERE organization_id = ${atlas}
        AND auth_user_id = (SELECT auth_user_id FROM app.staff_memberships WHERE contact_email = ${email})`;
    expect(gate).toMatchObject({ state: 'change_required', mutation_status: 'unknown' });
    const [intent] = await admin`SELECT status, failure_code FROM private.credential_delivery_intents
      WHERE staff_operation_id = ${response.body.operationId}`;
    expect(intent).toMatchObject({ status: 'unknown', failure_code: 'AUTH_UPDATE_UNKNOWN' });

    const retry = await api().post('/staff', key('password-unknown'), body(roleId, { email })).expect(200);
    expect(retry.body).toMatchObject({
      operationId: response.body.operationId,
      status: 'reconciliation_required',
    });
    expect(sent).not.toHaveBeenCalled();
  });

  it('converges concurrent creates with different keys and one email', async () => {
    const roleId = await createRole();
    const email = uniqueEmail();
    const payload = body(roleId, { email });
    const results = await Promise.all([
      api().post('/staff', key('race-a'), payload),
      api().post('/staff', key('race-b'), payload),
    ]);
    const statuses = results.map((result) => result.status).sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const memberships = await admin`SELECT count(*)::int AS count FROM app.staff_memberships
      WHERE organization_id = ${atlas} AND contact_email = ${email}`;
    expect(memberships[0]?.count).toBe(1);
    expect([...principals.values()].filter((principal) => principal.email === email)).toHaveLength(1);
    const grants = await admin`SELECT count(*)::int AS count FROM private.credential_gates
      WHERE organization_id = ${atlas}
        AND auth_user_id = (SELECT auth_user_id FROM app.staff_memberships WHERE contact_email = ${email})`;
    expect(grants[0]?.count).toBe(1);
  });

  it('serializes equal idempotency keys across independent restricted-runtime connections', async () => {
    const roleId = await createRole();
    const email = uniqueEmail();
    const payload = body(roleId, { email, siteIds: [id(20)] });
    const secondDatabase = harness?.runtimeDatabases[1];
    expect(secondDatabase).toBeDefined();
    const firstService = new StaffWriteService(database, authAdmin as never, new AdminAuditService(), mail as never);
    const secondService = new StaffWriteService(secondDatabase!, authAdmin as never, new AdminAuditService(), mail as never);

    const [first, second] = await Promise.all([
      firstService.create({ id: id(11) }, atlas, payload, key('independent-race')),
      secondService.create({ id: id(11) }, atlas, payload, key('independent-race')),
    ]);

    expect(first.operationId).toBe(second.operationId);
    expect(['provisioned', 'reconciliation_required']).toContain(first.status);
    expect(['provisioned', 'reconciliation_required']).toContain(second.status);
    const reconciled = await firstService.create(
      { id: id(11) },
      atlas,
      payload,
      key('independent-race'),
    );
    expect(reconciled.status).toBe('provisioned');
    expect(sent).toHaveBeenCalledTimes(1);
    expect([...principals.values()].filter((principal) => principal.email === email)).toHaveLength(1);
    expect(await admin`SELECT count(*)::int AS count FROM app.staff_memberships
      WHERE organization_id = ${atlas} AND contact_email = ${email}`).toEqual([{ count: 1 }]);
    expect(await admin`SELECT count(*)::int AS count FROM private.credential_gates
      WHERE organization_id = ${atlas}
        AND auth_user_id = (SELECT auth_user_id FROM app.staff_memberships WHERE contact_email = ${email})`).toEqual([{ count: 1 }]);
  });

  it('keeps finalized success when a same-key request returns unknown late', async () => {
    const roleId = await createRole();
    const email = uniqueEmail();
    const payload = body(roleId, { email, siteIds: [id(20)] });
    const secondDatabase = harness?.runtimeDatabases[1];
    expect(secondDatabase).toBeDefined();
    const firstService = new StaffWriteService(database, authAdmin as never, new AdminAuditService(), mail as never);
    const secondService = new StaffWriteService(secondDatabase!, authAdmin as never, new AdminAuditService(), mail as never);
    const entered = deferred<void>();
    const release = deferred<void>();
    createScript.push(async () => {
      entered.resolve();
      await release.promise;
      return { kind: 'unknown' };
    });
    createScript.push((input) => completeCreate(input));

    const latePromise = firstService.create({ id: id(11) }, atlas, payload, key('late-unknown'));
    await entered.promise;
    const winner = await secondService.create({ id: id(11) }, atlas, payload, key('late-unknown'));
    expect(winner.status).toBe('provisioned');
    release.resolve();
    const late = await latePromise;
    expect(late).toMatchObject({ operationId: winner.operationId, status: 'provisioned' });

    await expectAuthoritativeSingleSuccess(email, winner.operationId);
  });

  it('reconciles a late duplicate-email response against the reserved principal', async () => {
    const roleId = await createRole();
    const email = uniqueEmail();
    const payload = body(roleId, { email, siteIds: [id(20)] });
    const secondDatabase = harness?.runtimeDatabases[1];
    const firstService = new StaffWriteService(database, authAdmin as never, new AdminAuditService(), mail as never);
    const secondService = new StaffWriteService(secondDatabase!, authAdmin as never, new AdminAuditService(), mail as never);
    const entered = deferred<void>();
    const release = deferred<void>();
    createScript.push(async () => {
      entered.resolve();
      await release.promise;
      return { kind: 'email_exists' };
    });
    createScript.push((input) => completeCreate(input));

    const latePromise = firstService.create({ id: id(11) }, atlas, payload, key('late-duplicate'));
    await entered.promise;
    const winner = await secondService.create({ id: id(11) }, atlas, payload, key('late-duplicate'));
    expect(winner.status).toBe('provisioned');
    release.resolve();
    const late = await latePromise;
    expect(late).toMatchObject({ operationId: winner.operationId, status: 'provisioned' });

    await expectAuthoritativeSingleSuccess(email, winner.operationId);
  });

  it('clears a late failure code when the winning request finalizes afterwards', async () => {
    const roleId = await createRole();
    const email = uniqueEmail();
    const payload = body(roleId, { email, siteIds: [id(20)] });
    const secondDatabase = harness?.runtimeDatabases[1];
    const firstService = new StaffWriteService(database, authAdmin as never, new AdminAuditService(), mail as never);
    const secondService = new StaffWriteService(secondDatabase!, authAdmin as never, new AdminAuditService(), mail as never);
    const lateEntered = deferred<void>();
    const winnerEntered = deferred<void>();
    const releaseLate = deferred<void>();
    const releaseWinner = deferred<void>();
    createScript.push(async () => {
      lateEntered.resolve();
      await releaseLate.promise;
      return { kind: 'unknown' };
    });
    createScript.push(async (input) => {
      winnerEntered.resolve();
      await releaseWinner.promise;
      return completeCreate(input);
    });

    // The late outcome commits first; only then may the winner finalize.
    const latePromise = firstService.create({ id: id(11) }, atlas, payload, key('reverse-order'));
    await lateEntered.promise;
    const winnerPromise = secondService.create({ id: id(11) }, atlas, payload, key('reverse-order'));
    await winnerEntered.promise;
    releaseLate.resolve();
    const late = await latePromise;
    expect(late.status).toBe('reconciliation_required');
    releaseWinner.resolve();
    const winner = await winnerPromise;
    expect(winner.status).toBe('provisioned');

    await expectAuthoritativeSingleSuccess(email, winner.operationId);
  });

  it('keeps finalized success when an earlier blocked request is rejected later', async () => {
    const roleId = await createRole();
    const email = uniqueEmail();
    const payload = body(roleId, { email, siteIds: [id(20)] });
    const secondDatabase = harness?.runtimeDatabases[1];
    const firstService = new StaffWriteService(database, authAdmin as never, new AdminAuditService(), mail as never);
    const secondService = new StaffWriteService(secondDatabase!, authAdmin as never, new AdminAuditService(), mail as never);
    const entered = deferred<void>();
    const release = deferred<void>();
    createScript.push(async () => {
      entered.resolve();
      await release.promise;
      return { kind: 'rejected' };
    });
    createScript.push((input) => completeCreate(input));

    // The blocked request starts first (so its snapshot is `reserved`), then
    // the second request completes the operation, then the first is released.
    const blockedPromise = secondService.create({ id: id(11) }, atlas, payload, key('late-rejected'));
    await entered.promise;
    const winner = await firstService.create({ id: id(11) }, atlas, payload, key('late-rejected'));
    expect(winner.status).toBe('provisioned');
    release.resolve();
    const blocked = await blockedPromise;
    expect(blocked).toMatchObject({ operationId: winner.operationId, status: 'provisioned' });

    await expectAuthoritativeSingleSuccess(email, winner.operationId);
  });

  it.each(
    (['rejected', 'email_exists'] as const).flatMap((authOutcome) =>
      (['pending', 'failed', 'sent'] as const).map((delivery) => ({ authOutcome, delivery })),
    ),
  )('returns authoritative $delivery delivery after late $authOutcome', async ({ authOutcome, delivery }) => {
    const roleId = await createRole();
    const email = uniqueEmail();
    const payload = body(roleId, { email, siteIds: [id(20)] });
    const secondDatabase = harness!.runtimeDatabases[1]!;
    expect(secondDatabase).not.toBe(database);
    const authEntered = deferred<void>();
    const releaseAuth = deferred<void>();
    const mailEntered = deferred<void>();
    const releaseMail = deferred<void>();
    // Only A's duplicate fallback gets an uncorrelated lookup. B still uses
    // the reserved identity and operation provenance to create and finalize.
    const creates = vi.spyOn(authAdmin, 'createPrincipal');
    const credentials = vi.spyOn(authAdmin, 'setInitialCredential');
    const lateAuth = {
      ...authAdmin,
      findPrincipalById: async (): Promise<AuthAdminLookupOutcome> => ({ kind: 'absent' }),
    };
    sent.mockImplementationOnce(async () => {
      mailEntered.resolve();
      await releaseMail.promise;
      if (delivery === 'failed') return { kind: 'rejected' };
      return { kind: 'sent' };
    });
    const firstService = new StaffWriteService(database, lateAuth as never, new AdminAuditService(), mail as never);
    const secondService = new StaffWriteService(secondDatabase, authAdmin as never, new AdminAuditService(), mail as never);
    createScript.push(async () => {
      authEntered.resolve();
      await releaseAuth.promise;
      return { kind: authOutcome };
    });
    createScript.push((input) => completeCreate(input));
    const requestKey = key(`incomplete-${authOutcome}-${delivery}`);
    const latePromise = firstService.create({ id: id(11) }, atlas, payload, requestKey);
    // Attach immediately so a regression rejection is observed and cleanup
    // can always release B's provider barrier before the assertion fails.
    const lateResult = latePromise.then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: null, error }),
    );
    let winnerPromise: ReturnType<StaffWriteService['create']> | undefined;
    try {
      await authEntered.promise;
      winnerPromise = secondService.create({ id: id(11) }, atlas, payload, requestKey);
      await mailEntered.promise;
      const [operation] = await admin`SELECT id, status, failure_code FROM private.staff_provisioning_operations
        WHERE organization_id = ${atlas} AND contact_email = ${email}`;
      expect(operation).toMatchObject({ status: 'finalized', failure_code: null });
      expect(await admin`SELECT status FROM private.credential_delivery_intents
        WHERE staff_operation_id = ${operation!.id}`).toEqual([{ status: 'pending' }]);
      if (delivery !== 'pending') {
        releaseMail.resolve();
        await winnerPromise;
      }
      releaseAuth.resolve();
      const late = await lateResult;
      expect(late.error).toBeNull();
      expect(late.value).toEqual({
        operationId: operation!.id,
        status: delivery === 'sent' ? 'provisioned' : 'reconciliation_required',
      });
      // A's response must not issue credentials or send another message,
      // including while B's first message is still pending.
      expect(creates).toHaveBeenCalledTimes(2);
      expect(credentials).toHaveBeenCalledTimes(1);
      expect(sent).toHaveBeenCalledTimes(1);
      releaseMail.resolve();
      const winner = await winnerPromise;
      const expected = { operationId: operation!.id, status: delivery === 'failed' ? 'reconciliation_required' : 'provisioned' };
      expect(winner).toEqual(expected);
      expect(await firstService.create({ id: id(11) }, atlas, payload, requestKey)).toEqual(expected);
      await expectAuthoritativeSingleSuccess(email, operation!.id, delivery === 'failed' ? 'failed' : 'sent');
      expect([...principals.values()].filter((principal) => principal.email === email)).toHaveLength(1);
      expect(creates).toHaveBeenCalledTimes(2);
      expect(credentials).toHaveBeenCalledTimes(1);
    } finally {
      releaseAuth.resolve();
      releaseMail.resolve();
      await lateResult;
      if (winnerPromise) await winnerPromise;
      creates.mockRestore();
      credentials.mockRestore();
    }
  });

  it('writes the creation audit event once with no credential material', async () => {
    const roleId = await createRole();
    const email = uniqueEmail();
    const response = await api().post('/staff', key('audit'), body(roleId, { email })).expect(200);
    const audits = await admin`SELECT event_type, actor_auth_user_id, metadata
      FROM private.audit_events WHERE resource_id =
        (SELECT id FROM app.staff_memberships WHERE contact_email = ${email})`;
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      event_type: 'staff.created',
      actor_auth_user_id: id(11),
    });
    expect(JSON.stringify(audits[0]?.metadata)).not.toMatch(/password/i);
    expect(JSON.stringify(audits[0]?.metadata)).toContain(response.body.operationId);
  });
});
