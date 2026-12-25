import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import type { AuthAdminService } from '../src/auth-admin/auth-admin.service.js';
import { StaffCredentialReissueService } from '../src/credentials/staff-credential-reissue.service.js';
import { CredentialOnboardingService } from '../src/credentials/credential-onboarding.service.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { StaffWriteService } from '../src/staff/staff-write.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import {
  customerFixture,
  expectDatabaseCode,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

/**
 * GYM-83 — Admin staff credential reissue through real restricted-role
 * PostgreSQL. The provider adapters are doubles; every database write goes
 * through the runtime grants and policies the production service uses.
 */

const { atlas } = customerFixture;
const staffUser = id(181);
const membershipId = id(182);
const operationId = id(183);
const seedIntentId = id(184);
const adminUser = id(14);

let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;
let roleId: string;

type CredentialOutcome = 'updated' | 'unknown' | 'rejected';
let credentialOutcome: CredentialOutcome = 'updated';
type Receipt =
  | { kind: 'found'; generation: number; operationId: string | null; mutationId: string | null }
  | { kind: 'absent' }
  | { kind: 'unknown' };
let receipt: Receipt = { kind: 'absent' };
type MailOutcome = 'sent' | 'rejected' | 'unknown' | 'unavailable';
let mailOutcome: MailOutcome = 'sent';
let receiptMode: 'fixed' | 'dynamic' = 'fixed';
const credentialScript: Array<() => Promise<{ kind: CredentialOutcome }>> = [];
const sent = vi.fn(async (_input: { generation: number; authUserId: string }) => ({
  kind: mailOutcome,
}));

const authAdmin = {
  isConfigured: () => true,
  findCredentialGeneration: async (authUserId: string) => {
    if (receiptMode === 'dynamic') {
      const [gate] = await admin`SELECT generation, mutation_id, staff_operation_id
        FROM private.credential_gates WHERE auth_user_id = ${authUserId}`;
      if (!gate?.mutation_id) return { kind: 'absent' as const };
      return {
        kind: 'found' as const,
        generation: gate.generation as number,
        operationId: gate.staff_operation_id as string,
        mutationId: gate.mutation_id as string,
      };
    }
    return receipt;
  },
  setInitialCredential: async () => {
    const scripted = credentialScript.shift();
    return scripted ? scripted() : { kind: credentialOutcome };
  },
  createPrincipal: async () => ({ kind: 'rejected' }),
  findPrincipalById: async () => ({ kind: 'absent' }),
} as unknown as AuthAdminService;

const mail = { sendCredential: sent } as never;

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function service(audit: AdminAuditService = new AdminAuditService()) {
  return new StaffCredentialReissueService(
    database,
    new PlatformAdminService(),
    authAdmin,
    mail,
    audit,
  );
}

async function seedGate(options: {
  generation?: number;
  expired?: boolean;
  mutationId?: string | null;
  mutationStatus?: string | null;
  mutationGeneration?: number | null;
} = {}): Promise<void> {
  const now = new Date();
  const generation = options.generation ?? 1;
  // The gate CHECK requires expires_at = issued_at + 72 hours.
  const issuedAt = new Date(
    now.getTime() - (options.expired ? 73 : 1) * 60 * 60 * 1000,
  );
  const expiresAt = new Date(issuedAt.getTime() + 72 * 60 * 60 * 1000);
  await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${staffUser}`;
  await admin`INSERT INTO private.credential_gates
    (auth_user_id, generation, state, organization_id, staff_operation_id,
     issued_at, expires_at, invalid_before, mutation_id, mutation_kind,
     mutation_status, mutation_generation)
    VALUES (${staffUser}, ${generation}, 'change_required', ${atlas}, ${operationId},
      ${issuedAt.toISOString()}::timestamptz, ${expiresAt.toISOString()}::timestamptz,
      ${issuedAt.toISOString()}::timestamptz,
      ${options.mutationId ?? null}, ${options.mutationId ? 'credential_issue' : null},
      ${options.mutationStatus ?? null}, ${options.mutationGeneration ?? null})`;
}

async function seedIntent(options: {
  generation?: number;
  status?: string;
  failureCode?: string | null;
} = {}): Promise<string> {
  const intentId = options.generation && options.generation > 1 ? randomUUID() : seedIntentId;
  await admin`INSERT INTO private.credential_delivery_intents
    (id, auth_user_id, generation, organization_id, staff_operation_id,
     status, attempt, fence, failure_code, sent_at)
    VALUES (${intentId}, ${staffUser}, ${options.generation ?? 1}, ${atlas}, ${operationId},
      ${options.status ?? 'sent'}, 1, 1, ${options.failureCode ?? null},
      ${(options.status ?? 'sent') === 'sent' ? new Date().toISOString() : null}::timestamptz)`;
  return intentId;
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 2 });
  admin = harness.admin;
  database = harness.database;

  roleId = randomUUID();
  await admin`INSERT INTO auth.users(id) VALUES (${staffUser})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
    VALUES (${roleId}, ${atlas}, 'Reissue desk', 1)`;
  await admin`INSERT INTO app.staff_memberships
    (id, organization_id, auth_user_id, role, custom_role_id, revoked_at)
    VALUES (${membershipId}, ${atlas}, ${staffUser}, NULL, ${roleId}, NULL)`;
  await admin`INSERT INTO private.staff_provisioning_operations
    (id, organization_id, actor_auth_user_id, reserved_principal_id, auth_user_id,
     idempotency_key_hash, request_fingerprint, display_name, contact_email,
     custom_role_id, site_ids, status, credential_generation)
    VALUES (${operationId}, ${atlas}, ${id(11)}, ${staffUser}, ${staffUser},
      ${'a'.repeat(64)}, ${'b'.repeat(64)}, 'Reissue Staff',
      'reissue@atlas.test', ${roleId}, ARRAY[]::uuid[], 'finalized', 1)`;
}, 180000);

afterAll(async () => {
  if (harness) await harness.close();
});

beforeEach(async () => {
  credentialOutcome = 'updated';
  mailOutcome = 'sent';
  receipt = { kind: 'absent' };
  receiptMode = 'fixed';
  credentialScript.length = 0;
  sent.mockClear();
  await admin`DELETE FROM private.credential_delivery_intents WHERE auth_user_id = ${staffUser}`;
  await admin`UPDATE private.staff_provisioning_operations
    SET status = 'finalized', credential_generation = 1, failure_code = NULL
    WHERE id = ${operationId}`;
  await seedGate();
  await seedIntent({ generation: 1, status: 'sent' });
});

describe('Admin staff credential reissue through restricted PostgreSQL (GYM-83)', () => {
  function onboarding(audit = new AdminAuditService()) {
    return new CredentialOnboardingService(database, new CredentialGateService(database), authAdmin, audit);
  }

  it('completes a real staff gate anchored only by staff_operation_id', async () => {
    const changed = await onboarding().changePassword({ id: staffUser, credentialGeneration: 1 }, 'synthetic', { newPassword: 'Staff-Changed-48!' });
    const [gate] = await admin`SELECT state, operation_id, staff_operation_id, invalid_before FROM private.credential_gates WHERE auth_user_id = ${staffUser}`;
    expect(changed).toEqual({ changed: true, sessionValidAfter: Math.floor(gate.invalid_before.getTime() / 1000) });
    expect(gate).toMatchObject({ state: 'completed', operation_id: null, staff_operation_id: operationId });
  });

  it('resumes staff completion after an audit rollback using its staff receipt', async () => {
    const interrupted = { record: async () => { throw new Error('synthetic staff audit interruption'); } } as unknown as AdminAuditService;
    const user = { id: staffUser, credentialGeneration: 1 };
    await expect(onboarding(interrupted).changePassword(user, 'synthetic', { newPassword: 'Staff-Changed-48!' })).rejects.toThrow('synthetic staff audit interruption');
    receiptMode = 'dynamic';
    await expect(onboarding().resumePasswordChange(user)).resolves.toEqual({ changed: true, sessionValidAfter: expect.any(Number) });
  });

  it('denies an expired staff gate before provider or recovery work', async () => {
    await seedGate({ expired: true });
    const user = { id: staffUser, credentialGeneration: 1 };
    await expect(onboarding().changePassword(user, 'synthetic', { newPassword: 'Staff-Changed-48!' })).rejects.toMatchObject({ response: { code: 'PASSWORD_CHANGE_EXPIRED' } });
    await expect(onboarding().resumePasswordChange(user)).rejects.toMatchObject({ response: { code: 'PASSWORD_CHANGE_EXPIRED' } });
  });

  it('keeps a receipt-confirmed mutation gated when the staff membership has been revoked', async () => {
    const user = { id: staffUser, credentialGeneration: 1 };
    const interrupted = { record: async () => { throw new Error('synthetic interruption'); } } as unknown as AdminAuditService;
    await expect(onboarding(interrupted).changePassword(user, 'synthetic', { newPassword: 'Staff-Changed-48!' })).rejects.toThrow('synthetic interruption');
    receiptMode = 'dynamic';
    await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${membershipId}`;
    try {
      await expect(onboarding().resumePasswordChange(user)).rejects.toMatchObject({ response: { code: 'PASSWORD_CHANGE_NOT_APPLIED' } });
      const [gate] = await admin`SELECT state, mutation_status FROM private.credential_gates WHERE auth_user_id = ${staffUser}`;
      expect(gate).toEqual({ state: 'change_required', mutation_status: 'auth_updated' });
    } finally { await admin`UPDATE app.staff_memberships SET revoked_at = NULL WHERE id = ${membershipId}`; }
  });

  it('reissues with only the granted insert columns and links the new intent', async () => {
    const result = await service().reissue({ id: adminUser }, operationId);
    expect(result).toEqual({ status: 'sent' });
    expect(sent.mock.calls[0]?.[0]).toMatchObject({ recipient: 'staff', generation: 2 });

    const [gate] = await admin`SELECT generation, state, mutation_id, mutation_status,
      staff_operation_id, expires_at FROM private.credential_gates
      WHERE auth_user_id = ${staffUser}`;
    expect(gate).toMatchObject({
      generation: 2,
      state: 'change_required',
      mutation_id: null,
      mutation_status: null,
      staff_operation_id: operationId,
    });
    expect(new Date(gate.expires_at as string).getTime()).toBeGreaterThan(Date.now());

    const intents = await admin`SELECT id, generation, status, staff_operation_id, sent_at
      FROM private.credential_delivery_intents WHERE auth_user_id = ${staffUser}
      ORDER BY generation`;
    expect(intents).toHaveLength(2);
    expect(intents[0]).toMatchObject({ generation: 1, status: 'superseded' });
    expect(intents[1]).toMatchObject({
      generation: 2,
      status: 'sent',
      staff_operation_id: operationId,
    });
    expect(intents[1]?.sent_at).not.toBeNull();

    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0]?.[0]).toMatchObject({
      authUserId: staffUser,
      generation: 2,
    });
    const audits = await admin`SELECT event_type, metadata FROM private.audit_events
      WHERE resource_id = ${intents[1]?.id ?? ''}
      ORDER BY event_type`;
    expect(audits.map((row) => row.event_type)).toEqual([
      'credential.delivery_recorded',
      'credential.staff_reissued',
    ]);
    expect(JSON.stringify(audits[1]?.metadata)).toContain(operationId);
  });

  it('denies direct writes that exceed the column-level insert grant', async () => {
    const [grant] = await admin`SELECT
      has_column_privilege('gymtrack_runtime', 'private.credential_delivery_intents',
        'failure_code', 'INSERT') AS failure_code,
      has_column_privilege('gymtrack_runtime', 'private.credential_delivery_intents',
        'staff_operation_id', 'INSERT') AS staff_operation_id`;
    expect(grant).toEqual({ failure_code: false, staff_operation_id: true });

    const named = await database
      .withIdentityWrite(adminUser, (tx) =>
        tx.execute(sql`INSERT INTO private.credential_delivery_intents
          (id, auth_user_id, generation, organization_id, staff_operation_id,
           status, attempt, fence, failure_code)
          VALUES (${randomUUID()}, ${staffUser}, 9, ${atlas}, ${operationId},
            'pending', 0, 0, 'NOT_GRANTED')`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(named, '42501');

    const tableWide = await database
      .withIdentityWrite(adminUser, (tx) =>
        tx.execute(sql`INSERT INTO private.credential_delivery_intents
          VALUES (${randomUUID()}, ${staffUser}, 9, ${atlas}, NULL,
            'pending', 0, 0, NULL, NULL, NULL, NULL, now(), now(), ${operationId})`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(tableWide, '42501');
  });

  it('keeps an unknown provider outcome durable without sending mail', async () => {
    credentialOutcome = 'unknown';
    const result = await service().reissue({ id: adminUser }, operationId);
    expect(result).toEqual({ status: 'reconciliation_required' });
    expect(sent).not.toHaveBeenCalled();

    const [gate] = await admin`SELECT generation, mutation_status, mutation_id
      FROM private.credential_gates WHERE auth_user_id = ${staffUser}`;
    expect(gate).toMatchObject({ generation: 2, mutation_status: 'unknown' });
    expect(gate.mutation_id).not.toBeNull();
    const [intent] = await admin`SELECT status, failure_code, sent_at
      FROM private.credential_delivery_intents WHERE auth_user_id = ${staffUser}
        AND generation = 2`;
    expect(intent).toMatchObject({
      status: 'unknown',
      failure_code: 'AUTH_UPDATE_UNKNOWN',
      sent_at: null,
    });
  });

  it('recovers a pending mutation only when the provider receipt matches', async () => {
    const mutationId = randomUUID();
    await admin`DELETE FROM private.credential_delivery_intents WHERE auth_user_id = ${staffUser}`;
    await seedGate({
      mutationId,
      mutationStatus: 'unknown',
      mutationGeneration: 1,
    });
    await seedIntent({ generation: 1, status: 'unknown', failureCode: 'AUTH_UPDATE_UNKNOWN' });

    receipt = {
      kind: 'found',
      generation: 1,
      operationId,
      mutationId,
    };
    const recovered = await service().reissue({ id: adminUser }, operationId);
    expect(recovered).toEqual({ status: 'sent' });
    const [gate] = await admin`SELECT generation, mutation_id FROM private.credential_gates
      WHERE auth_user_id = ${staffUser}`;
    expect(gate).toMatchObject({ generation: 2, mutation_id: null });

    // Reset and prove a mismatched receipt fails closed without rotating.
    await admin`DELETE FROM private.credential_delivery_intents WHERE auth_user_id = ${staffUser}`;
    await seedGate({
      mutationId,
      mutationStatus: 'unknown',
      mutationGeneration: 1,
    });
    await seedIntent({ generation: 1, status: 'unknown', failureCode: 'AUTH_UPDATE_UNKNOWN' });
    receipt = {
      kind: 'found',
      generation: 9,
      operationId,
      mutationId,
    };
    sent.mockClear();
    const blocked = await service().reissue({ id: adminUser }, operationId);
    expect(blocked).toEqual({ status: 'reconciliation_required' });
    const [unchanged] = await admin`SELECT generation FROM private.credential_gates
      WHERE auth_user_id = ${staffUser}`;
    expect(unchanged?.generation).toBe(1);
    expect(sent).not.toHaveBeenCalled();
  });

  it('reissues again after the mail outcome stayed unknown', async () => {
    mailOutcome = 'unknown';
    await expect(service().reissue({ id: adminUser }, operationId)).resolves.toEqual({
      status: 'reconciliation_required',
    });
    const [gate] = await admin`SELECT generation, mutation_id FROM private.credential_gates
      WHERE auth_user_id = ${staffUser}`;
    expect(gate).toMatchObject({ generation: 2, mutation_id: null });

    receipt = { kind: 'found', generation: 2, operationId, mutationId: randomUUID() };
    mailOutcome = 'sent';
    await expect(service().reissue({ id: adminUser }, operationId)).resolves.toEqual({
      status: 'sent',
    });
    const [next] = await admin`SELECT generation, mutation_id FROM private.credential_gates
      WHERE auth_user_id = ${staffUser}`;
    expect(next).toMatchObject({ generation: 3, mutation_id: null });
  });

  it('reissues an expired change-required gate with a fresh 72-hour window', async () => {
    await admin`DELETE FROM private.credential_delivery_intents WHERE auth_user_id = ${staffUser}`;
    await seedGate({ expired: true });
    await seedIntent({ generation: 1, status: 'failed', failureCode: 'MAIL_REJECTED' });

    const result = await service().reissue({ id: adminUser }, operationId);
    expect(result).toEqual({ status: 'sent' });
    const [gate] = await admin`SELECT generation, expires_at FROM private.credential_gates
      WHERE auth_user_id = ${staffUser}`;
    expect(gate?.generation).toBe(2);
    const remaining = new Date(gate?.expires_at as string).getTime() - Date.now();
    // quarantine: #109 existing wall-clock expiry/deadline assertion
    expect(remaining).toBeGreaterThan(71 * 60 * 60 * 1000);
  });

  it('records a mail failure after the credential was issued', async () => {
    mailOutcome = 'rejected';
    const result = await service().reissue({ id: adminUser }, operationId);
    expect(result).toEqual({ status: 'reconciliation_required' });
    const [gate] = await admin`SELECT generation, mutation_id, mutation_status
      FROM private.credential_gates WHERE auth_user_id = ${staffUser}`;
    expect(gate).toMatchObject({
      generation: 2,
      mutation_id: null,
      mutation_status: null,
    });
    const [intent] = await admin`SELECT status, failure_code, credentials_issued_at, sent_at
      FROM private.credential_delivery_intents WHERE auth_user_id = ${staffUser}
        AND generation = 2`;
    expect(intent).toMatchObject({
      status: 'failed',
      failure_code: 'MAIL_REJECTED',
      sent_at: null,
    });
    expect(intent?.credentials_issued_at).not.toBeNull();
  });

  it('does not fail a reissue whose intent a concurrent reissue superseded', async () => {
    const secondDatabase = harness?.runtimeDatabases[1];
    expect(secondDatabase).toBeDefined();
    const first = new StaffCredentialReissueService(
      database,
      new PlatformAdminService(),
      authAdmin,
      mail,
      new AdminAuditService(),
    );
    const second = new StaffCredentialReissueService(
      secondDatabase!,
      new PlatformAdminService(),
      authAdmin,
      mail,
      new AdminAuditService(),
    );
    const entered = deferred<void>();
    const release = deferred<void>();
    receiptMode = 'dynamic';
    credentialScript.push(async () => {
      entered.resolve();
      await release.promise;
      return { kind: 'updated' };
    });
    credentialScript.push(async () => ({ kind: 'updated' }));

    const firstPromise = first.reissue({ id: adminUser }, operationId);
    await entered.promise;
    await expect(second.reissue({ id: adminUser }, operationId)).rejects.toMatchObject({
      status: 409,
    });
    await admin`UPDATE private.credential_delivery_intents
      SET lease_expires_at = now() - interval '1 second'
      WHERE auth_user_id = ${staffUser} AND generation = 2`;
    const secondResult = await second.reissue({ id: adminUser }, operationId);
    expect(secondResult).toEqual({ status: 'sent' });
    release.resolve();
    const firstResult = await firstPromise;
    expect(firstResult).toEqual({ status: 'reconciliation_required' });

    const [gate] = await admin`SELECT generation, mutation_id, mutation_status
      FROM private.credential_gates WHERE auth_user_id = ${staffUser}`;
    expect(gate).toMatchObject({
      generation: 3,
      mutation_id: null,
      mutation_status: null,
    });
    const intents = await admin`SELECT generation, status FROM private.credential_delivery_intents
      WHERE auth_user_id = ${staffUser} ORDER BY generation`;
    expect(intents).toEqual([
      { generation: 1, status: 'superseded' },
      { generation: 2, status: 'superseded' },
      { generation: 3, status: 'sent' },
    ]);
  });

  it('keeps the Owner create response authoritative when a reissue supersedes its intent', async () => {
    receiptMode = 'dynamic';
    const roleId = randomUUID();
    const email = `create-reissue-${Date.now()}@atlas.test`;
    await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
      VALUES (${roleId}, ${atlas}, 'Create reissue', 1)`;
    const created = new Map<string, { id: string; email: string; operationId: string }>();
    const createAuth = {
      isConfigured: () => true,
      createPrincipal: async (input: {
        principalId: string;
        email: string;
        operationId: string;
      }) => {
        created.set(input.principalId, {
          id: input.principalId,
          email: input.email,
          operationId: input.operationId,
        });
        await admin`INSERT INTO auth.users(id) VALUES (${input.principalId}) ON CONFLICT DO NOTHING`;
        return {
          kind: 'created' as const,
          principal: { id: input.principalId, email: input.email },
        };
      },
      findPrincipalById: async (principalId: string) => {
        const principal = created.get(principalId);
        return principal
          ? {
              kind: 'found' as const,
              principal: { id: principal.id, email: principal.email },
              operationId: principal.operationId,
            }
          : { kind: 'absent' as const };
      },
      setInitialCredential: async () => ({ kind: 'updated' as const }),
      findCredentialGeneration: (authUserId: string) =>
        authAdmin.findCredentialGeneration(authUserId),
    };
    let inReissue = false;
    const createMail = {
      sendCredential: async () => {
        if (!inReissue) {
          inReissue = true;
          try {
            const [operation] = await admin`SELECT id FROM private.staff_provisioning_operations
              WHERE organization_id = ${atlas} AND contact_email = ${email}`;
            expect(operation?.id).toBeDefined();
            await expect(
              service().reissue({ id: adminUser }, operation!.id as string),
            ).rejects.toMatchObject({ status: 409 });
            await admin`UPDATE private.credential_delivery_intents
              SET lease_expires_at = now() - interval '1 second'
              WHERE staff_operation_id = ${operation!.id as string}`;
            const result = await service().reissue({ id: adminUser }, operation!.id as string);
            expect(result).toEqual({ status: 'sent' });
          } finally {
            inReissue = false;
          }
        }
        return { kind: 'sent' as const };
      },
    };
    const createService = new StaffWriteService(
      database,
      createAuth as never,
      new AdminAuditService(),
      createMail as never,
    );

    const result = await createService.create(
      { id: id(11) },
      atlas,
      { displayName: 'Create Reissue', email, customRoleId: roleId, siteIds: [] },
      `create-reissue-${Date.now()}-0000000000000001`,
    );
    expect(result.status).toBe('provisioned');

    const [operation] = await admin`SELECT status, failure_code FROM private.staff_provisioning_operations
      WHERE organization_id = ${atlas} AND contact_email = ${email}`;
    expect(operation).toEqual({ status: 'finalized', failure_code: null });
    const [membership] = await admin`SELECT auth_user_id FROM app.staff_memberships
      WHERE organization_id = ${atlas} AND contact_email = ${email}`;
    const [gate] = await admin`SELECT generation, mutation_id, mutation_status
      FROM private.credential_gates WHERE auth_user_id = ${membership?.auth_user_id}`;
    expect(gate).toMatchObject({
      generation: 2,
      mutation_id: null,
      mutation_status: null,
    });
    const intents = await admin`SELECT generation, status FROM private.credential_delivery_intents
      WHERE staff_operation_id = (SELECT id FROM private.staff_provisioning_operations
        WHERE organization_id = ${atlas} AND contact_email = ${email})
      ORDER BY generation`;
    expect(intents).toEqual([
      { generation: 1, status: 'superseded' },
      { generation: 2, status: 'sent' },
    ]);
  });

  it('does not expose a non-Owner membership to a non-platform-admin with the readiness scope', async () => {
    const rows = await database.withIdentity(id(12), async (tx) => {
      await tx.execute(
        sql`SELECT set_config('gymtrack.admin_readiness_organization_id', ${atlas}, true)`,
      );
      return tx.execute(
        sql`SELECT id FROM app.staff_memberships WHERE id = ${membershipId}`,
      );
    });
    expect(rows).toHaveLength(0);
  });

  it('rolls the claim back when the audit write fails', async () => {
    const failingAudit = {
      record: async () => {
        throw new Error('audit unavailable');
      },
    } as unknown as AdminAuditService;
    await expect(
      service(failingAudit).reissue({ id: adminUser }, operationId),
    ).rejects.toThrow('audit unavailable');

    const [gate] = await admin`SELECT generation, mutation_id, mutation_status
      FROM private.credential_gates WHERE auth_user_id = ${staffUser}`;
    expect(gate).toMatchObject({
      generation: 1,
      mutation_id: null,
      mutation_status: null,
    });
    const intents = await admin`SELECT generation, status FROM private.credential_delivery_intents
      WHERE auth_user_id = ${staffUser} ORDER BY generation`;
    expect(intents).toEqual([{ generation: 1, status: 'sent' }]);
    const [operation] = await admin`SELECT credential_generation FROM private.staff_provisioning_operations
      WHERE id = ${operationId}`;
    expect(operation?.credential_generation).toBe(1);
    expect(sent).not.toHaveBeenCalled();
  });
});
