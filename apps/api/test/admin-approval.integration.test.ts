import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AdminApprovalService } from '../src/admin-approval/admin-approval.service.js';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { CredentialIssuanceService } from '../src/credentials/credential-issuance.service.js';
import { CredentialOnboardingService } from '../src/credentials/credential-onboarding.service.js';
import { OwnerOnboardingService } from '../src/owner-onboarding/owner-onboarding.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { DemoRequestsService } from '../src/demo-requests/demo-requests.service.js';
import { demoRequestKeyHash } from '../src/demo-requests/demo-requests.validation.js';
import { GymSubscriptionsController } from '../src/gym-subscriptions/gym-subscriptions.controller.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import type { ResendCredentialMailService } from '../src/mail/resend-credential-mail.service.js';
import {
  provisioningOperationId,
  provisioningOrganizationId,
  provisioningOrganizationSlug,
  reservedPrincipalId,
} from '../src/admin-approval/provisioning-identifiers.js';
import { parseProvisioningOperationReturningRow } from '../src/admin-approval/provisioning-operation-row.js';
import {
  setActiveTelemetryRuntime,
  type UnexpectedErrorInput,
} from '../src/telemetry/telemetry.runtime.js';
import type {
  AuthAdminCreateOutcome,
  AuthAdminCredentialGenerationOutcome,
  AuthAdminLookupOutcome,
  AuthAdminPasswordOutcome,
  AuthAdminService,
} from '../src/auth-admin/auth-admin.service.js';
import {
  customerFixture,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

/**
 * The approval provisioning flow against real PostgreSQL.
 *
 * The provider is a double: it writes the same rows the provider would write
 * (the principal in auth.users and the operation correlation), so the database
 * rules are exercised for real without a single external call.
 */

const INPUT = {
  fullName: 'Salma El Amrani',
  email: 'salma@example.ma',
  phone: '+212612345678',
  gymName: 'Atlas Gym',
};

let keySequence = 0;
let addressSequence = 0;
function nextKey(): string {
  keySequence += 1;
  return `40000000-0000-4000-8000-${String(keySequence).padStart(12, '0')}`;
}
function nextAddress(): string {
  addressSequence += 1;
  return `198.51.100.${addressSequence}`;
}

/**
 * The provider double.
 *
 * It records the correlation the provider would store, so a recovery can only
 * adopt a principal that carries the operation that reserved it.
 */
class FakeAuthAdmin implements Pick<AuthAdminService, 'findCredentialGeneration' | 'setInitialCredential' | 'signOutGlobal'> {
  readonly created: string[] = [];
  readonly lookups: string[] = [];
  readonly correlation = new Map<string, string>();
  onCreate?: (input: { principalId: string; operationId: string }) => void | Promise<void>;
  createOutcome?: (
    input: { principalId: string; email: string; operationId: string },
  ) => AuthAdminCreateOutcome | Promise<AuthAdminCreateOutcome>;
  lookupOutcome?: (principalId: string) => AuthAdminLookupOutcome | Promise<AuthAdminLookupOutcome>;

  constructor(private readonly admin: ReturnType<typeof postgres>) {}

  isConfigured(): boolean {
    return true;
  }

  async createPrincipal(input: {
    principalId: string;
    email: string;
    operationId: string;
  }): Promise<AuthAdminCreateOutcome> {
    this.created.push(input.principalId);
    if (this.onCreate) await this.onCreate(input);
    if (this.createOutcome) return this.createOutcome(input);
    await this.admin`INSERT INTO auth.users VALUES (${input.principalId})
      ON CONFLICT (id) DO NOTHING`;
    this.correlation.set(input.principalId, input.operationId);
    return {
      kind: 'created',
      principal: { id: input.principalId, email: input.email },
    };
  }

  async findPrincipalById(principalId: string): Promise<AuthAdminLookupOutcome> {
    this.lookups.push(principalId);
    if (this.lookupOutcome) return this.lookupOutcome(principalId);
    const [row] = await this.admin`SELECT id FROM auth.users WHERE id = ${principalId}`;
    if (!row) return { kind: 'absent' };
    return {
      kind: 'found',
      principal: { id: principalId, email: INPUT.email },
      operationId: this.correlation.get(principalId) ?? null,
    };
  }

  /** GYM-79: the provider sets the initial password; the test only records it. */
  readonly passwordUpdates: Array<{
    principalId: string;
    password: string;
    generation: number;
    operationId: string;
    mutationId: string;
  }> = [];
  passwordOutcome: 'updated' | 'rejected' | 'unknown' = 'updated';
  readonly generationLookups: string[] = [];
  credentialGenerationOutcome: AuthAdminCredentialGenerationOutcome = { kind: 'absent' };

  async setInitialCredential(
    principalId: string,
    password: string,
    generation: number,
    operationId: string,
    mutationId: string,
  ): Promise<AuthAdminPasswordOutcome> {
    this.passwordUpdates.push({ principalId, password, generation, operationId, mutationId });
    return { kind: this.passwordOutcome };
  }

  async findCredentialGeneration(principalId: string): Promise<AuthAdminCredentialGenerationOutcome> {
    this.generationLookups.push(principalId);
    return this.credentialGenerationOutcome;
  }

  readonly signOuts: string[] = [];
  onSignOut?: (accessToken: string) => void | Promise<void>;

  async signOutGlobal(accessToken: string) {
    this.signOuts.push(accessToken);
    if (this.onSignOut) await this.onSignOut(accessToken);
    return { kind: 'signed_out' } as const;
  }
}

/** The application mail double: it records that a message was accepted. */
class FakeCredentialMail {
  readonly sent: Array<{
    recipient: 'owner' | 'staff';
    to: string;
    gymName: string;
    temporaryPassword: string;
    authUserId: string;
    generation: number;
  }> = [];
  outcome: 'sent' | 'rejected' | 'unknown' | 'unavailable' = 'sent';

  isConfigured(): boolean {
    return true;
  }

  async sendCredential(mail: {
    recipient: 'owner' | 'staff';
    to: string;
    gymName: string;
    temporaryPassword: string;
    authUserId: string;
    generation: number;
  }) {
    this.sent.push(mail);
    return { kind: this.outcome } as const;
  }
}

describe('the approval provisioning flow against real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let demoRequests: DemoRequestsService;
  let service: AdminApprovalService;
  let provider: FakeAuthAdmin;
  let mail: FakeCredentialMail;
  let issuance: CredentialIssuanceService;
  let runtime: ReturnType<typeof postgres>;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template', observer: true, runtimeConnections: 4 });
    demoRequests = new DemoRequestsService(harness.database);
    provider = new FakeAuthAdmin(harness.admin);
    mail = new FakeCredentialMail();
    issuance = new CredentialIssuanceService(
      harness.database,
      new PlatformAdminService(),
      new AdminAuditService(),
      provider as unknown as AuthAdminService,
      mail as unknown as ResendCredentialMailService,
    );
    service = new AdminApprovalService(
      harness.database,
      new PlatformAdminService(),
      new AdminAuditService(),
      provider as unknown as AuthAdminService,
      issuance,
    );
    runtime = postgres({
      host: '127.0.0.1',
      port: harness.port,
      database: harness.databaseName,
      user: 'gymtrack_runtime',
      max: 2,
      onnotice: () => {},
    });
  });

  afterAll(async () => {
    await runtime?.end({ timeout: 5 });
    await harness?.close();
  });

  beforeEach(() => {
    provider.created.length = 0;
    provider.lookups.length = 0;
    provider.correlation.clear();
    provider.onCreate = undefined;
    provider.createOutcome = undefined;
    provider.lookupOutcome = undefined;
    provider.passwordUpdates.length = 0;
    provider.passwordOutcome = 'updated';
    provider.generationLookups.length = 0;
    provider.credentialGenerationOutcome = { kind: 'absent' };
    provider.signOuts.length = 0;
    provider.onSignOut = undefined;
    mail.sent.length = 0;
    mail.outcome = 'sent';
  });

  async function createApplication(
    overrides: Partial<typeof INPUT> = {},
  ): Promise<string> {
    const idempotencyKey = nextKey();
    await demoRequests.submit({ ...INPUT, ...overrides }, idempotencyKey, nextAddress());
    const [row] = await harness.admin`SELECT id FROM private.demo_requests
      WHERE idempotency_key_hash = ${demoRequestKeyHash(idempotencyKey)}`;
    return String(row.id);
  }

  async function operationRow(applicationId: string) {
    const [row] = await harness.admin`SELECT * FROM private.provisioning_operations
      WHERE application_id = ${applicationId}`;
    return row;
  }

  it('serializes manual provisioning and resumes only the principal reserved by the same operation', async () => {
    const organizationId = randomUUID();
    const input = { name: 'Manual Owner', email: 'manual-owner@example.invalid' };
    const actor = customerFixture.platformOnly;
    await harness.admin`INSERT INTO app.organizations (id, name, slug, status)
      VALUES (${organizationId}, 'Manual gym', ${'manual-' + organizationId}, 'provisioning')`;
    await expect(service.createFirstOwner({ id: customerFixture.atlasOwner }, organizationId, input)).rejects.toMatchObject({ status: 403 });

    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    provider.createOutcome = async ({ principalId, operationId }) => {
      entered();
      await held;
      await harness.admin`INSERT INTO auth.users VALUES (${principalId})`;
      provider.correlation.set(principalId, operationId);
      return { kind: 'unknown' };
    };
    provider.lookupOutcome = () => ({ kind: 'absent' });
    const first = service.createFirstOwner({ id: actor }, organizationId, input);
    try {
      await Promise.race([started, first]);
      const concurrent = await service.createFirstOwner({ id: actor }, organizationId, input);
      expect(concurrent.status).toBe('claimed');
      expect(provider.created).toHaveLength(1);
    } finally {
      release();
    }
    await expect(first).resolves.toMatchObject({ status: 'reconciliation_required' });
    expect(await harness.admin`SELECT id FROM app.staff_memberships WHERE organization_id = ${organizationId}`).toEqual([]);
    provider.lookupOutcome = undefined;
    await expect(service.retryFirstOwner({ id: actor }, organizationId)).resolves.toMatchObject({ status: 'finalized', deliveryStatus: 'sent' });
    expect(provider.created).toHaveLength(1);
    expect(mail.sent).toHaveLength(1);
    expect(await harness.admin`SELECT auth_user_id, role FROM app.staff_memberships WHERE organization_id = ${organizationId}`)
      .toEqual([{ auth_user_id: provider.created[0], role: 'owner' }]);
    await expect(service.createFirstOwner({ id: actor }, organizationId, { ...input, email: INPUT.email })).rejects.toMatchObject({ status: 409 });
  });

  it('provisions exactly one organization, one protected Owner and zero sites', async () => {
    const applicationId = await createApplication();

    const view = await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);

    expect(view.application).toMatchObject({
      id: applicationId,
      status: 'approved',
      decisionVersion: 1,
      decidedByAuthUserId: customerFixture.platformOnly,
    });
    expect(view.provisioning).toMatchObject({
      status: 'finalized',
      stage: 'finalized',
      attempt: 1,
      ownerCreated: true,
      siteCount: 0,
      failureCode: null,
    });

    const organizationId = provisioningOrganizationId(applicationId);
    expect(view.provisioning?.organizationId).toBe(organizationId);

    const [organization] = await harness.admin`SELECT id, name, slug, status
      FROM app.organizations WHERE id = ${organizationId}`;
    expect(organization).toMatchObject({
      id: organizationId,
      name: INPUT.gymName,
      status: 'provisioning',
    });
    // The slug is derived from the name and carries a stable discriminator.
    expect(String(organization.slug)).toMatch(/^atlas-gym-[0-9a-f]{12}$/);

    const owners = await harness.admin`SELECT organization_id, auth_user_id, role, display_name, contact_email, revoked_at
      FROM app.staff_memberships WHERE organization_id = ${organizationId}`;
    expect(owners).toHaveLength(1);
    expect(owners[0]).toMatchObject({
      organization_id: organizationId,
      auth_user_id: reservedPrincipalId(applicationId),
      role: 'owner',
      display_name: INPUT.fullName,
      contact_email: INPUT.email.toLowerCase(),
      revoked_at: null,
    });

    const [siteCount] = await harness.admin`SELECT count(*)::int AS count FROM app.sites
      WHERE organization_id = ${organizationId}`;
    expect(Number(siteCount.count)).toBe(0);

    // The operation is linked to the application and holds the reserved ids.
    const operation = await operationRow(applicationId);
    expect(operation).toMatchObject({
      id: provisioningOperationId(applicationId),
      application_id: applicationId,
      organization_id: organizationId,
      reserved_principal_id: reservedPrincipalId(applicationId),
      auth_user_id: reservedPrincipalId(applicationId),
      claimed_decision_version: 0,
      status: 'finalized',
      stage: 'finalized',
      attempt: 1,
      fence: 1,
      failure_code: null,
    });
    // The GYM-79 gate and delivery intent were written with the Owner, and the
    // initial credential was delivered exactly once by the approval flow.
    expect(operation.credential_intent_status).toBe('issued');
    expect(operation.credential_intent_at).not.toBeNull();
    const [gate] = await harness.admin`SELECT * FROM private.credential_gates
      WHERE auth_user_id = ${operation.auth_user_id}`;
    expect(gate).toMatchObject({
      generation: 1,
      state: 'change_required',
      organization_id: organizationId,
      operation_id: operation.id,
    });
    const [intent] = await harness.admin`SELECT * FROM private.credential_delivery_intents
      WHERE auth_user_id = ${operation.auth_user_id} AND generation = 1`;
    expect(intent.status).toBe('sent');
    expect(provider.passwordUpdates).toHaveLength(1);
    expect(provider.passwordUpdates[0]).toMatchObject({
      principalId: operation.auth_user_id,
      generation: 1,
      operationId: operation.id,
      mutationId: expect.any(String),
    });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.to).toBe(INPUT.email);

    // The audit trail holds the decision, the claim and the completion.
    const events = await harness.admin`SELECT event_type, resource_type FROM private.audit_events
      WHERE resource_id IN (${applicationId}, ${String(operation.id)})
      ORDER BY event_type`;
    expect(events.map((event) => event.event_type)).toEqual([
      'demo_request.approved',
      'provisioning_operation.claimed',
      'provisioning_operation.finalized',
      'provisioning_operation.principal_bound',
    ]);
    // The audit names the operation, never the Auth principal or the address.
    const [auditText] = await harness.admin`SELECT string_agg(metadata::text, ' ') AS text
      FROM private.audit_events WHERE resource_id IN (${applicationId}, ${String(operation.id)})`;
    expect(auditText.text).not.toContain(reservedPrincipalId(applicationId));
    expect(auditText.text).not.toContain(INPUT.email);
  });

  it('validates the reservation RETURNING contract on real PostgreSQL and limits runtime inserts to the provisioning columns', async () => {
    const applicationId = await createApplication();
    const operationId = provisioningOperationId(applicationId);

    const view = await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);
    expect(view.provisioning).toMatchObject({ status: 'finalized', attempt: 1, fence: 1 });
    expect(provider.created).toHaveLength(1);

    const replay = await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);
    expect(replay.provisioning?.operationId).toBe(operationId);
    const resumed = await service.retryProvisioning({ id: customerFixture.platformOnly }, applicationId);
    expect(resumed.provisioning?.operationId).toBe(operationId);
    expect(provider.created).toHaveLength(1);

    const rows = await harness.database.withIdentity(customerFixture.platformOnly, (tx) =>
      tx.execute(sql`
        SELECT
          id,
          application_id AS "applicationId",
          claimed_decision_version AS "claimedDecisionVersion",
          organization_id AS "organizationId",
          reserved_principal_id AS "reservedPrincipalId",
          auth_user_id AS "authUserId",
          membership_id AS "membershipId",
          status,
          stage,
          attempt,
          fence,
          lease_expires_at AS "leaseExpiresAt",
          held_at AS "heldAt",
          failure_code AS "failureCode",
          credential_intent_status AS "credentialIntentStatus",
          credential_intent_generation AS "credentialIntentGeneration",
          credential_intent_at AS "credentialIntentAt",
          created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM private.provisioning_operations
        WHERE id = ${operationId}
      `),
    );
    const parsed = parseProvisioningOperationReturningRow(rows);
    expect(parsed).toMatchObject({
      id: operationId,
      applicationId,
      claimedDecisionVersion: 0,
      organizationId: provisioningOrganizationId(applicationId),
      reservedPrincipalId: reservedPrincipalId(applicationId),
      authUserId: reservedPrincipalId(applicationId),
      status: 'finalized',
      stage: 'finalized',
      attempt: 1,
      fence: 1,
      leaseExpiresAt: null,
      heldAt: null,
      failureCode: null,
      credentialIntentGeneration: 1,
    });
    expect(parsed.membershipId).toEqual(expect.any(String));
    expect(parsed.createdAt).toBeInstanceOf(Date);
    expect(parsed.updatedAt).toBeInstanceOf(Date);
    expect(parsed.credentialIntentAt).toBeInstanceOf(Date);

    const insertGrants = await harness.admin`
      SELECT column_name FROM information_schema.column_privileges
      WHERE table_schema = 'private' AND table_name = 'provisioning_operations'
        AND grantee = 'gymtrack_runtime' AND privilege_type = 'INSERT'
      ORDER BY column_name`;
    expect(insertGrants.map((row) => String(row.column_name))).toEqual([
      'application_id',
      'attempt',
      'claimed_decision_version',
      'fence',
      'id',
      'lease_expires_at',
      'manual_owner_email',
      'manual_owner_name',
      'organization_id',
      'reserved_principal_id',
      'stage',
      'status',
    ]);
  });

  it.each([
    { outcome: 'rejected' as const, expectedStatus: 'failed' },
    { outcome: 'unknown' as const, expectedStatus: 'unknown' },
  ])(
    'keeps the gate closed when initial credential mail is $outcome',
    async ({ outcome, expectedStatus }) => {
      mail.outcome = outcome;
      const applicationId = await createApplication();
      await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);

      const ownerId = reservedPrincipalId(applicationId);
      const [gate] =
        await harness.admin`SELECT generation, state FROM private.credential_gates
      WHERE auth_user_id = ${ownerId}`;
      const [intent] =
        await harness.admin`SELECT status FROM private.credential_delivery_intents
      WHERE auth_user_id = ${ownerId} AND generation = 1`;
      expect(gate).toMatchObject({ generation: 1, state: 'change_required' });
      expect(intent.status).toBe(expectedStatus);
      expect(provider.passwordUpdates).toHaveLength(1);
      expect(mail.sent).toHaveLength(1);

      const decision = await new CredentialGateService(
        harness.database,
      ).evaluate({
        id: ownerId,
        issuedAt: Math.floor(Date.now() / 1000),
        credentialGeneration: 1,
      });
      expect(decision).toMatchObject({
        kind: 'deny',
        code: 'PASSWORD_CHANGE_REQUIRED',
      });
    },
  );

  it('does not retry an unknown Auth update or release its gate without a trusted receipt', async () => {
    provider.passwordOutcome = 'unknown';
    const applicationId = await createApplication();
    await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);
    const operationId = provisioningOperationId(applicationId);
    const ownerId = reservedPrincipalId(applicationId);

    const [gate] = await harness.admin`SELECT generation, state, mutation_status
      FROM private.credential_gates WHERE auth_user_id = ${ownerId}`;
    expect(gate).toMatchObject({
      generation: 1,
      state: 'change_required',
      mutation_status: 'unknown',
    });
    expect(provider.passwordUpdates).toHaveLength(1);
    expect(mail.sent).toHaveLength(0);

    await issuance.issueInitialCredential(
      customerFixture.platformOnly,
      operationId,
    );
    await expect(
      issuance.reissueCredential(customerFixture.platformOnly, operationId),
    ).rejects.toMatchObject({
      response: { code: 'CREDENTIAL_RECONCILIATION_REQUIRED' },
    });
    expect(provider.passwordUpdates).toHaveLength(1);
    expect(provider.generationLookups).toEqual([ownerId]);
    expect(mail.sent).toHaveLength(0);
  });

  it('rotates an expired credential only through explicit Admin reissue without duplicating the Owner or organization', async () => {
    const applicationId = await createApplication();
    await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);
    const operationId = provisioningOperationId(applicationId);
    const organizationId = provisioningOrganizationId(applicationId);
    const ownerId = reservedPrincipalId(applicationId);

    await issuance.issueInitialCredential(
      customerFixture.platformOnly,
      operationId,
    );

    // Seed a coherent historical issued generation. The test connection is
    // the fixture owner; runtime updates cannot rewrite the gate's immutable
    // issuance window, and the original intent has no gate FK to preserve.
    const issuedAt = new Date(Date.now() - 73 * 60 * 60 * 1000);
    const expiresAt = new Date(issuedAt.getTime() + 72 * 60 * 60 * 1000);
    await harness.admin.begin(async (tx) => {
      await tx`DELETE FROM private.credential_delivery_intents
        WHERE auth_user_id = ${ownerId}`;
      await tx`DELETE FROM private.credential_gates
        WHERE auth_user_id = ${ownerId}`;
      await tx`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, operation_id,
         issued_at, expires_at, invalid_before)
        VALUES (${ownerId}, 1, 'change_required', ${organizationId}, ${operationId},
          ${issuedAt}, ${expiresAt}, ${issuedAt})`;
      await tx`INSERT INTO private.credential_delivery_intents
        (id, auth_user_id, generation, organization_id, operation_id, status,
         attempt, fence, credentials_issued_at, sent_at, created_at, updated_at)
        VALUES (${randomUUID()}, ${ownerId}, 1, ${organizationId}, ${operationId},
          'sent', 1, 1, ${issuedAt}, ${issuedAt}, ${issuedAt}, ${issuedAt})`;
    });

    const gates = new CredentialGateService(harness.database);
    expect(await harness.admin`SELECT owner_id, subscription_id FROM private.approval_trials
      WHERE organization_id = ${organizationId} AND operation_id = ${operationId}`)
      .toEqual([{ owner_id: ownerId, subscription_id: null }]);
    const stillValidTokenDecision = await gates.evaluate({
      id: ownerId,
      issuedAt: Math.floor(Date.now() / 1000) - 60,
      credentialGeneration: 1,
    });
    expect(stillValidTokenDecision).toMatchObject({
      kind: 'deny',
      code: 'PASSWORD_CHANGE_EXPIRED',
    });

    await issuance.reissueCredential(customerFixture.platformOnly, operationId);

    const [gate] = await harness.admin`SELECT generation, state, expires_at
      FROM private.credential_gates WHERE auth_user_id = ${ownerId}`;
    expect(gate.generation).toBe(2);
    expect(gate.state).toBe('change_required');
    expect(new Date(gate.expires_at).getTime()).toBeGreaterThan(Date.now());
    const intents =
      await harness.admin`SELECT generation, status FROM private.credential_delivery_intents
      WHERE auth_user_id = ${ownerId} ORDER BY generation`;
    expect(intents).toEqual([
      expect.objectContaining({ generation: 1, status: 'superseded' }),
      expect.objectContaining({ generation: 2, status: 'sent' }),
    ]);
    expect(provider.passwordUpdates).toHaveLength(2);
    expect(
      provider.passwordUpdates.map(({ generation }) => generation),
    ).toEqual([1, 2]);
    expect(
      provider.passwordUpdates.every(
        ({ principalId }) => principalId === ownerId,
      ),
    ).toBe(true);
    expect(provider.passwordUpdates[0]?.password).not.toBe(
      provider.passwordUpdates[1]?.password,
    );
    expect(mail.sent.map(({ generation }) => generation)).toEqual([1, 2]);
    expect(mail.sent.map(({ recipient }) => recipient)).toEqual(['owner', 'owner']);

    const organizationSlug = provisioningOrganizationSlug(INPUT.gymName, operationId);
    const organizations = await harness.admin`SELECT id, slug FROM app.organizations
      WHERE slug = ${organizationSlug}`;
    const operations = await harness.admin`SELECT id, organization_id, auth_user_id
      FROM private.provisioning_operations WHERE application_id = ${applicationId}`;
    const owners =
      await harness.admin`SELECT auth_user_id, role, revoked_at FROM app.staff_memberships
      WHERE organization_id = ${organizationId}`;
    expect(organizations).toEqual([{ id: organizationId, slug: organizationSlug }]);
    expect(operations).toEqual([
      {
        id: operationId,
        organization_id: organizationId,
        auth_user_id: ownerId,
      },
    ]);
    expect(owners).toEqual([
      { auth_user_id: ownerId, role: 'owner', revoked_at: null },
    ]);
  });

  it('completes a trusted first change after atomic provider revocation and denies stale or wrong-generation JWTs', async () => {
    const applicationId = await createApplication();
    await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);
    const ownerId = reservedPrincipalId(applicationId);
    const operationId = provisioningOperationId(applicationId);
    const gates = new CredentialGateService(harness.database);
    const onboarding = new CredentialOnboardingService(
      harness.database,
      gates,
      provider as unknown as AuthAdminService,
      new AdminAuditService(),
    );
    const beforeChangeIat = Math.floor(Date.now() / 1000) - 60;
    expect(await harness.admin`SELECT subscription_id FROM private.approval_trials WHERE operation_id = ${operationId}`)
      .toEqual([{ subscription_id: null }]);
    await onboarding.changePassword(
      { id: ownerId, issuedAt: beforeChangeIat, credentialGeneration: 1 },
      'synthetic-access-token',
      { newPassword: 'New!Passphrase2026' },
    );

    expect(provider.signOuts).toEqual([]);
    expect(provider.passwordUpdates).toHaveLength(2);
    expect(provider.passwordUpdates[1]).toMatchObject({
      principalId: ownerId,
      generation: 1,
      operationId,
    });
    const [completedGate] =
      await harness.admin`SELECT generation, state, invalid_before, completed_at,
      mutation_id, mutation_status FROM private.credential_gates WHERE auth_user_id = ${ownerId}`;
    expect(completedGate).toMatchObject({
      generation: 1,
      state: 'completed',
      mutation_id: null,
      mutation_status: null,
    });
    expect(completedGate.invalid_before).toBeInstanceOf(Date);
    expect(completedGate.completed_at).toBeInstanceOf(Date);
    const trials = await harness.admin`SELECT s.starts_at, s.member_limit, s.is_trial,
      (s.ends_at AT TIME ZONE o.timezone) = (s.starts_at AT TIME ZONE o.timezone) + interval '14 days' AS deadline_ok,
      (SELECT count(*)::int FROM private.trial_alerts a WHERE a.subscription_id = s.id) AS alerts
      FROM private.approval_trials t JOIN app.gym_subscriptions s ON s.id = t.subscription_id
      JOIN app.organizations o ON o.id = t.organization_id
      WHERE t.operation_id = ${operationId}`;
    expect(trials).toEqual([{ starts_at: completedGate.completed_at, member_limit: 300, is_trial: true, deadline_ok: true, alerts: 3 }]);

    const [prepared] = await harness.admin`SELECT t.organization_id, t.subscription_id, s.ends_at,
        to_char(now() AT TIME ZONE o.timezone, 'YYYY-MM-DD') AS today
      FROM private.approval_trials t JOIN app.gym_subscriptions s ON s.id = t.subscription_id
      JOIN app.organizations o ON o.id = t.organization_id WHERE t.operation_id = ${operationId}`;
    const subscriptions = new GymSubscriptionsController(gates, new PlatformAdminService(), new AdminAuditService());
    const actor = { id: customerFixture.platformOnly };
    const paymentId = randomUUID();
    await subscriptions.recordPayment(actor, prepared.organization_id, prepared.subscription_id, {
      id: paymentId, amountMinor: 30000, paidOn: prepared.today, methodNote: 'Cash', durationMonths: 1,
    });
    expect(await harness.admin`SELECT is_trial FROM app.gym_subscriptions WHERE id = ${prepared.subscription_id}`)
      .toEqual([{ is_trial: false }]);
    expect(await harness.admin`SELECT milestone FROM private.trial_alerts WHERE subscription_id = ${prepared.subscription_id}`)
      .toHaveLength(0);
    await subscriptions.cancelPayment(actor, prepared.organization_id, paymentId, { reason: 'Correction' });
    expect(await harness.admin`SELECT is_trial, ends_at FROM app.gym_subscriptions WHERE id = ${prepared.subscription_id}`)
      .toEqual([{ is_trial: true, ends_at: prepared.ends_at }]);

    await harness.admin.begin(async (tx) => {
      const [trial] = await tx`SELECT subscription_id FROM private.approval_trials
        WHERE operation_id = ${operationId}`;
      await tx`UPDATE private.trial_alerts SET due_at = now() - interval '1 day'
        WHERE subscription_id = ${trial.subscription_id}`;
      await tx`SELECT private.deliver_trial_alerts()`;
      await tx`SELECT private.deliver_trial_alerts()`;
      const eventPattern = `trial:${trial.subscription_id}:%`;
      const ownerAlerts = await tx`SELECT n.event_key, n.message,
          to_char(s.ends_at AT TIME ZONE o.timezone, 'DD/MM/YYYY') AS deadline
        FROM app.staff_notifications n
        JOIN app.organizations o ON o.id = n.organization_id
        JOIN app.gym_subscriptions s ON s.organization_id = o.id AND s.id = ${trial.subscription_id}
        JOIN app.staff_memberships m ON m.id = n.staff_membership_id
        WHERE m.auth_user_id = ${ownerId} AND n.event_key LIKE ${eventPattern}`;
      expect(ownerAlerts).toHaveLength(3);
      for (const alert of ownerAlerts) {
        if (!alert.event_key.endsWith(':0')) expect(alert.message).toContain(alert.deadline);
      }
      const adminAlerts = await tx`SELECT event_key FROM private.platform_notifications
        WHERE auth_user_id = ${customerFixture.platformOnly} AND event_key LIKE ${eventPattern}`;
      expect(adminAlerts).toEqual([{ event_key: expect.stringMatching(/:0$/) }]);
    });

    const cutoffSeconds = Math.floor(
      completedGate.invalid_before.getTime() / 1000,
    );
    const oldJwt = await gates.evaluate({
      id: ownerId,
      issuedAt: beforeChangeIat,
      credentialGeneration: 1,
    });
    const wrongGenerationJwt = await gates.evaluate({
      id: ownerId,
      issuedAt: cutoffSeconds + 2,
      credentialGeneration: 2,
    });
    const currentJwt = await gates.evaluate({
      id: ownerId,
      issuedAt: cutoffSeconds + 2,
      credentialGeneration: 1,
    });
    expect(oldJwt).toMatchObject({ kind: 'deny', code: 'SESSION_INVALIDATED' });
    expect(wrongGenerationJwt).toMatchObject({
      kind: 'deny',
      code: 'SESSION_INVALIDATED',
    });
    expect(currentJwt).toEqual({ kind: 'deny', status: 403, code: 'ORGANIZATION_SETUP_REQUIRED' });

    await issuance.issueInitialCredential(
      customerFixture.platformOnly,
      operationId,
    );
    await expect(
      issuance.reissueCredential(customerFixture.platformOnly, operationId),
    ).rejects.toMatchObject({
      response: { code: 'CREDENTIAL_ALREADY_COMPLETED' },
    });
    expect(provider.passwordUpdates).toHaveLength(2);
    expect(mail.sent).toHaveLength(1);
    // Exercise the real approval ledger, not a separately seeded equal-version
    // fixture: approval claims version 0 and commits decision version 1.
    const [versions] = await harness.admin`SELECT p.claimed_decision_version, a.decision_version
      FROM private.provisioning_operations p JOIN private.demo_requests a ON a.id = p.application_id
      WHERE p.id = ${operationId}`;
    expect(versions).toEqual({ claimed_decision_version: 0, decision_version: 1 });
    const firstSite = new OwnerOnboardingService(harness.database, gates);
    const fresh = { id: ownerId, issuedAt: cutoffSeconds + 2, credentialGeneration: 1 };
    // Reproduce the released predicate against this real approval, then apply
    // the forward correction without rewriting the existing application/ledger.
    const historical = readFileSync(new URL('../../../supabase/migrations/20261020010000_owner_first_site.sql', import.meta.url), 'utf8');
    const oldCommand = historical.match(/CREATE FUNCTION private\.owner_first_site[\s\S]*?\$\$;/)![0]
      .replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION');
    try {
      await harness.admin.unsafe(oldCommand);
      await expect(firstSite.status(fresh)).rejects.toMatchObject({ response: { code: 'FIRST_SITE_NOT_ELIGIBLE' } });
    } finally {
      await harness.admin.unsafe(readFileSync(new URL('../../../supabase/migrations/20261029080543_owner_first_site_approval_version.sql', import.meta.url), 'utf8'));
    }
    expect(await firstSite.status(fresh)).toEqual({ state: 'ready', timezone: 'Africa/Casablanca' });
    expect(await firstSite.create(fresh, { name: 'First approved site' })).toMatchObject({ state: 'completed' });
  });

  async function pendingOwner(status: 'pending' | 'unknown' | 'auth_updated' = 'auth_updated') {
    const applicationId = await createApplication();
    await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);
    const user = { id: reservedPrincipalId(applicationId), issuedAt: Math.floor(Date.now() / 1000) - 60, credentialGeneration: 1 };
    const mutationId = randomUUID();
    // The claim and receipt transitions use the same restricted-role scopes as
    // production. Only fixture provisioning uses the harness owner connection.
    await harness.database.withIdentityWrite(user.id, async (tx) => {
      await tx.execute(sql`SELECT set_config('gymtrack.credential_change_self', ${user.id}, true)`);
      await tx.execute(sql`UPDATE private.credential_gates SET mutation_id = ${mutationId}::uuid,
        mutation_kind = 'password_change', mutation_status = 'pending', mutation_generation = 1
        WHERE auth_user_id = ${user.id}::uuid`);
      if (status !== 'pending') await tx.execute(sql`UPDATE private.credential_gates SET mutation_status = ${status}
        WHERE auth_user_id = ${user.id}::uuid`);
    });
    const operationId = provisioningOperationId(applicationId);
    provider.credentialGenerationOutcome = { kind: 'found', generation: 1, operationId, mutationId };
    return { user, operationId, mutationId, organizationId: provisioningOrganizationId(applicationId) };
  }

  function onboarding(database = harness.database, audit = new AdminAuditService()) {
    return new CredentialOnboardingService(database, new CredentialGateService(database), provider as unknown as AuthAdminService, audit);
  }

  it('executes the operator preflight read-only and resolves only the slug ledger Owner', async () => {
    const { user, organizationId, operationId, mutationId } = await pendingOwner();
    // The disposable Auth stub normally has only id. Add only the safe columns
    // used by this operator query; this is not a hosted schema operation.
    await harness.admin`ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS raw_app_meta_data jsonb,
      ADD COLUMN IF NOT EXISTS created_at timestamptz, ADD COLUMN IF NOT EXISTS updated_at timestamptz`;
    await harness.admin`UPDATE auth.users SET raw_app_meta_data = ${harness.admin.json({
      gymtrack_provisioning_operation_id: operationId, gymtrack_credential_generation: 1,
      gymtrack_credential_mutation_id: mutationId,
    })}::jsonb WHERE id = ${user.id}`;
    await harness.admin`UPDATE app.organizations SET slug = 'alpha-gym-c02a93ea8a5a' WHERE id = ${organizationId}`;
    const script = readFileSync(new URL('../../../docs/alpha-gym-password-change-readonly.sql', import.meta.url), 'utf8');
    const results = await harness.admin.unsafe(script).simple();
    const rows = results.flat().filter((row: Record<string, unknown>) => 'observed_at' in row);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      transaction_read_only: 'on', owner_identity_resolved: true,
      owner_auth_user_id: user.id, provisioning_operation_id: operationId,
      gate_operation_matches: true, gate_organization_matches: true,
      auth_operation_id: operationId, auth_generation: '1', auth_mutation_id: mutationId,
      completion_audit_count: 0,
    });
    await harness.admin`UPDATE app.organizations SET slug = ${provisioningOrganizationSlug('Atlas Gym', operationId)} WHERE id = ${organizationId}`;
  });

  for (const status of ['pending', 'unknown', 'auth_updated'] as const) {
    it(`resumes ${status} with an exact committed receipt and no second password or logout write`, async () => {
      const { user, mutationId, operationId, organizationId } = await pendingOwner(status);
      const writes = provider.passwordUpdates.length;
      expect(await onboarding().getStatus(user)).toMatchObject({ canChangePassword: false, nextStep: 'reconcile_password_change' });
      const resumed = await onboarding().resumePasswordChange(user);
      expect(provider.passwordUpdates).toHaveLength(writes);
      expect(provider.signOuts).toEqual([]);
      const [gate] = await harness.admin`SELECT state, invalid_before, completed_at, mutation_id FROM private.credential_gates WHERE auth_user_id = ${user.id}`;
      expect(resumed).toEqual({ changed: true, sessionValidAfter: Math.floor(gate.invalid_before.getTime() / 1000) });
      expect(gate).toMatchObject({ state: 'completed', mutation_id: null });
      expect(gate.invalid_before).toEqual(gate.completed_at);
      const events = await harness.admin`SELECT metadata FROM private.audit_events WHERE resource_id = ${user.id} AND event_type = 'credential.change_completed'`;
      expect(events).toEqual([{ metadata: { generation: 1, operationId, mutationId } }]);
      expect(await new CredentialGateService(harness.database).evaluate(user)).toMatchObject({ kind: 'deny', code: 'SESSION_INVALIDATED' });
      const fresh = { ...user, issuedAt: Math.floor(gate.invalid_before.getTime() / 1000) + 2 };
      expect(await onboarding().getStatus(fresh)).toMatchObject({ nextStep: 'create_first_site' });
      expect(await new OwnerOnboardingService(harness.database, new CredentialGateService(harness.database)).status(fresh))
        .toEqual({ state: 'ready', timezone: 'Africa/Casablanca' });
      await harness.database.withIdentity(user.id, async (tx) => {
        expect(await tx.execute(sql`SELECT id FROM app.organizations WHERE id = ${organizationId}::uuid`)).toHaveLength(0);
        expect(await tx.execute(sql`SELECT id FROM app.staff_memberships WHERE organization_id = ${organizationId}::uuid`)).toHaveLength(0);
      });
    });
  }

  it('rolls completion, cutoff and audit back together and then resumes the same update', async () => {
    const applicationId = await createApplication();
    await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);
    const user = { id: reservedPrincipalId(applicationId), credentialGeneration: 1 };
    const [before] = await harness.admin`SELECT invalid_before FROM private.credential_gates WHERE auth_user_id = ${user.id}`;
    const failingAudit = { record: async () => { throw new Error('synthetic audit interruption'); } } as unknown as AdminAuditService;
    await expect(onboarding(harness.database, failingAudit).changePassword(user, 'synthetic', { newPassword: 'Synthetic-Changed-48!' })).rejects.toThrow('synthetic audit interruption');
    const [blocked] = await harness.admin`SELECT state, completed_at, invalid_before, mutation_id, mutation_status FROM private.credential_gates WHERE auth_user_id = ${user.id}`;
    expect(blocked).toMatchObject({ state: 'change_required', completed_at: null, invalid_before: before.invalid_before, mutation_status: 'auth_updated' });
    expect(await harness.admin`SELECT id FROM private.audit_events WHERE resource_id = ${user.id} AND event_type = 'credential.change_completed'`).toHaveLength(0);
    const update = provider.passwordUpdates.at(-1)!;
    provider.credentialGenerationOutcome = { kind: 'found', generation: update.generation, operationId: update.operationId, mutationId: update.mutationId };
    await expect(onboarding().resumePasswordChange(user)).resolves.toEqual({ changed: true, sessionValidAfter: expect.any(Number) });
    expect(provider.passwordUpdates).toHaveLength(2);
  });

  for (const mismatch of ['absent', 'unknown', 'generation', 'operation', 'mutation'] as const) {
    it(`keeps durable ownership when the receipt is ${mismatch}`, async () => {
      const { user, mutationId, operationId } = await pendingOwner('unknown');
      provider.credentialGenerationOutcome = mismatch === 'absent' || mismatch === 'unknown' ? { kind: mismatch } : {
        kind: 'found', generation: mismatch === 'generation' ? 2 : 1,
        operationId: mismatch === 'operation' ? randomUUID() : operationId,
        mutationId: mismatch === 'mutation' ? randomUUID() : mutationId,
      };
      await expect(onboarding().resumePasswordChange(user)).rejects.toMatchObject({ response: { code: 'CREDENTIAL_RECONCILIATION_REQUIRED' } });
      const [gate] = await harness.admin`SELECT mutation_id, mutation_status, state FROM private.credential_gates WHERE auth_user_id = ${user.id}`;
      expect(gate).toEqual({ mutation_id: mutationId, mutation_status: 'unknown', state: 'change_required' });
      expect(provider.passwordUpdates).toHaveLength(1);
    });
  }

  it('rechecks the exact live generation after a provider receipt read races Admin reissue', async () => {
    const { user, operationId, mutationId } = await pendingOwner();
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const reader = { findCredentialGeneration: async () => {
      entered(); await held; return { kind: 'found', generation: 1, operationId, mutationId };
    } } as unknown as AuthAdminService;
    const delayed = new CredentialOnboardingService(harness.runtimeDatabases[1], new CredentialGateService(harness.runtimeDatabases[1]), reader, new AdminAuditService());
    const recovery = delayed.resumePasswordChange(user);
    const outcome = recovery.catch((error: unknown) => error);
    await started;
    try { await issuance.reissueCredential(customerFixture.platformOnly, operationId); } finally { release(); }
    expect(await outcome).toMatchObject({ response: { code: 'CREDENTIAL_SUPERSEDED' } });
    const [gate] = await harness.admin`SELECT generation, state FROM private.credential_gates WHERE auth_user_id = ${user.id}`;
    expect(gate).toEqual({ generation: 2, state: 'change_required' });
    expect(await harness.admin`SELECT id FROM private.audit_events WHERE resource_id = ${user.id} AND event_type = 'credential.change_completed'`).toHaveLength(0);
  });

  it('serializes recovery, change and reissue on independent runtime connections', async () => {
    const { user, operationId } = await pendingOwner();
    let release!: () => void;
    let started!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const audit = new AdminAuditService();
    const pausedAudit = { record: async (...args: Parameters<AdminAuditService['record']>) => { started(); await held; await audit.record(...args); } } as AdminAuditService;
    const recovery = onboarding(harness.runtimeDatabases[0], pausedAudit).resumePasswordChange(user);
    await entered;
    // These start on separate pools while the first completion owns its row lock.
    const competing = onboarding(harness.runtimeDatabases[1]).resumePasswordChange(user);
    const change = onboarding(harness.runtimeDatabases[2]).changePassword(user, 'synthetic', { newPassword: 'Must-not-overwrite-48!' });
    const concurrentIssuance = new CredentialIssuanceService(harness.runtimeDatabases[3], new PlatformAdminService(), new AdminAuditService(), provider as unknown as AuthAdminService, mail as unknown as ResendCredentialMailService);
    const reissue = concurrentIssuance.reissueCredential(customerFixture.platformOnly, operationId);
    const outcomes = Promise.allSettled([recovery, competing, change, reissue]);
    // An observer proves the database is actually waiting, rather than relying
    // on Promise.all through one pooled connection or a timing sleep.
    let waits = 0;
    try {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && waits < 3) {
        const [row] = await harness.observer!`SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE datname = current_database() AND usename = 'gymtrack_runtime' AND wait_event_type = 'Lock'`;
        waits = Number(row.count);
      }
      expect(waits).toBeGreaterThanOrEqual(3);
    } finally { release(); }
    const results = await outcomes;
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'rejected', 'rejected']);
    await expect(issuance.reissueCredential(customerFixture.platformOnly, operationId)).rejects.toMatchObject({ response: { code: 'CREDENTIAL_ALREADY_COMPLETED' } });
    expect(provider.passwordUpdates).toHaveLength(1);
    expect(await harness.admin`SELECT id FROM private.audit_events WHERE resource_id = ${user.id} AND event_type = 'credential.change_completed'`).toHaveLength(1);
  });

  it('answers a replayed approval with the recorded outcome and never provisions twice', async () => {
    const applicationId = await createApplication();
    const first = await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);
    const replay = await service.approve({ id: customerFixture.platformOnly }, applicationId, 1);

    expect(replay.provisioning).toMatchObject({
      operationId: first.provisioning?.operationId,
      status: 'finalized',
    });
    expect(provider.created).toHaveLength(1);

    const [organizationCount] = await harness.admin`SELECT count(*)::int AS count
      FROM app.organizations WHERE id = ${provisioningOrganizationId(applicationId)}`;
    expect(Number(organizationCount.count)).toBe(1);
    const [ownerCount] = await harness.admin`SELECT count(*)::int AS count
      FROM app.staff_memberships WHERE organization_id = ${provisioningOrganizationId(applicationId)}`;
    expect(Number(ownerCount.count)).toBe(1);
  });

  it('refuses a stale decision version with the sanitized conflict code', async () => {
    const applicationId = await createApplication();
    await expect(
      service.approve({ id: customerFixture.platformOnly }, applicationId, 3),
    ).rejects.toMatchObject({ response: { code: 'APPLICATION_DECISION_STALE' } });
    const [row] = await harness.admin`SELECT status FROM private.demo_requests WHERE id = ${applicationId}`;
    expect(row.status).toBe('pending');
  });

  it('denies a caller without current Platform Admin eligibility', async () => {
    const applicationId = await createApplication();
    await expect(
      service.approve({ id: customerFixture.atlasOwner }, applicationId, 0),
    ).rejects.toMatchObject({ status: 403 });
    expect(provider.created).toHaveLength(0);
  });

  it('gives exactly one winner when two Admins approve the same application', async () => {
    const applicationId = await createApplication();
    const second = '00000000-0000-4000-8000-00000000bEEF';
    await harness.admin`INSERT INTO auth.users VALUES (${second})`;
    await harness.admin`INSERT INTO private.platform_admins(auth_user_id) VALUES (${second})`;

    const secondDatabase = new DatabaseService(
      new ConfigService({
        DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${harness.port}/${harness.databaseName}?max=1`,
      }),
    );
    const secondService = new AdminApprovalService(
      secondDatabase,
      new PlatformAdminService(),
      new AdminAuditService(),
      provider as unknown as AuthAdminService,
      new CredentialIssuanceService(
        secondDatabase,
        new PlatformAdminService(),
        new AdminAuditService(),
        provider as unknown as AuthAdminService,
        mail as unknown as ResendCredentialMailService,
      ),
    );
    try {
      const results = await Promise.allSettled([
        service.approve({ id: customerFixture.platformOnly }, applicationId, 0),
        secondService.approve({ id: second }, applicationId, 0),
      ]);
      // The loser is told the truth: the recorded outcome of the same
      // operation, never a second decision and never an error.
      expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
      // The provider is called once for the whole operation.
      expect(provider.created).toHaveLength(1);

      const [row] = await harness.admin`SELECT status, decision_version FROM private.demo_requests
        WHERE id = ${applicationId}`;
      expect(row.status).toBe('approved');
      expect(row.decision_version).toBe(1);

      const [organizationCount] = await harness.admin`SELECT count(*)::int AS count
        FROM app.organizations WHERE id = ${provisioningOrganizationId(applicationId)}`;
      expect(Number(organizationCount.count)).toBe(1);
      const [ownerCount] = await harness.admin`SELECT count(*)::int AS count
        FROM app.staff_memberships WHERE organization_id = ${provisioningOrganizationId(applicationId)}`;
      expect(Number(ownerCount.count)).toBe(1);
      const [operationCount] = await harness.admin`SELECT count(*)::int AS count
        FROM private.provisioning_operations WHERE application_id = ${applicationId}`;
      expect(Number(operationCount.count)).toBe(1);
    } finally {
      await secondDatabase.onModuleDestroy();
    }
  });

  it('fails closed when the submitted address already has a principal', async () => {
    const applicationId = await createApplication();
    provider.createOutcome = () => ({ kind: 'email_exists' });

    const view = await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);

    expect(view.provisioning).toMatchObject({
      status: 'failed',
      failureCode: 'AUTH_EMAIL_EXISTS',
      ownerCreated: false,
    });
    const [organizationCount] = await harness.admin`SELECT count(*)::int AS count
      FROM app.organizations WHERE id = ${provisioningOrganizationId(applicationId)}`;
    expect(Number(organizationCount.count)).toBe(0);
    const [ownerCount] = await harness.admin`SELECT count(*)::int AS count
      FROM app.staff_memberships WHERE organization_id = ${provisioningOrganizationId(applicationId)}`;
    expect(Number(ownerCount.count)).toBe(0);
    expect(provider.created).toHaveLength(1);
    // The attempt is terminal: a retry reports it and never calls the
    // provider again.
    const retry = await service.retryProvisioning({ id: customerFixture.platformOnly }, applicationId);
    expect(retry.provisioning).toMatchObject({ status: 'failed', failureCode: 'AUTH_EMAIL_EXISTS' });
    expect(provider.created).toHaveLength(1);
  });

  it('fails closed when the reserved organization id already belongs to an organization', async () => {
    const applicationId = await createApplication();
    const organizationId = provisioningOrganizationId(applicationId);
    await harness.admin`INSERT INTO app.organizations (id, name, slug, status)
      VALUES (${organizationId}, 'Foreign gym', 'foreign-reserved-id', 'provisioning')`;

    const view = await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);

    expect(view.provisioning).toMatchObject({
      status: 'failed',
      failureCode: 'ORGANIZATION_ID_CONFLICT',
      ownerCreated: false,
    });
    // The foreign organization is never adopted or renamed.
    const [foreign] = await harness.admin`SELECT name FROM app.organizations WHERE id = ${organizationId}`;
    expect(foreign.name).toBe('Foreign gym');
    const [ownerCount] = await harness.admin`SELECT count(*)::int AS count
      FROM app.staff_memberships WHERE organization_id = ${organizationId}`;
    expect(Number(ownerCount.count)).toBe(0);
  });

  it('fails closed when the deterministic slug is already taken', async () => {
    const applicationId = await createApplication();
    const slug = provisioningOrganizationSlug(INPUT.gymName, provisioningOperationId(applicationId));
    await harness.admin`INSERT INTO app.organizations (name, slug, status)
      VALUES ('Foreign gym', ${slug}, 'provisioning')`;

    const view = await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);

    expect(view.provisioning).toMatchObject({
      status: 'failed',
      failureCode: 'ORGANIZATION_SLUG_CONFLICT',
      ownerCreated: false,
    });
    const [reservedCount] = await harness.admin`SELECT count(*)::int AS count
      FROM app.organizations WHERE id = ${provisioningOrganizationId(applicationId)}`;
    expect(Number(reservedCount.count)).toBe(0);
    const [foreignCount] = await harness.admin`SELECT count(*)::int AS count
      FROM app.organizations WHERE slug = ${slug}`;
    expect(Number(foreignCount.count)).toBe(1);
  });

  it('never adopts a principal that the reserved id does not prove', async () => {
    const applicationId = await createApplication();
    provider.createOutcome = () => ({ kind: 'unknown' });
    // A principal that exists but carries no correlation from this operation.
    await harness.admin`INSERT INTO auth.users VALUES (${reservedPrincipalId(applicationId)})`;

    const view = await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);

    expect(view.provisioning).toMatchObject({
      status: 'reconciliation_required',
      failureCode: 'AUTH_OUTCOME_UNKNOWN',
    });
    const [ownerCount] = await harness.admin`SELECT count(*)::int AS count
      FROM app.staff_memberships WHERE organization_id = ${provisioningOrganizationId(applicationId)}`;
    expect(Number(ownerCount.count)).toBe(0);

    // A reconciliation-required operation is never resumed automatically.
    await expect(
      service.retryProvisioning({ id: customerFixture.platformOnly }, applicationId),
    ).rejects.toMatchObject({
      response: { code: 'APPROVAL_RECONCILIATION_REQUIRED' },
    });
    expect(provider.created).toHaveLength(1);
  });

  it('recovers the principal it created when the provider outcome was unknown', async () => {
    const applicationId = await createApplication();
    provider.createOutcome = () => ({ kind: 'unknown' });
    // The provider did create the principal with the reserved id and the
    // operation correlation; only the answer was lost.
    provider.onCreate = async (input) => {
      await harness.admin`INSERT INTO auth.users VALUES (${input.principalId})
        ON CONFLICT (id) DO NOTHING`;
      provider.correlation.set(input.principalId, input.operationId);
    };

    const view = await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);

    expect(view.provisioning).toMatchObject({
      status: 'finalized',
      ownerCreated: true,
    });
    expect(provider.lookups).toEqual([reservedPrincipalId(applicationId)]);
    const [ownerCount] = await harness.admin`SELECT count(*)::int AS count
      FROM app.staff_memberships WHERE organization_id = ${provisioningOrganizationId(applicationId)}`;
    expect(Number(ownerCount.count)).toBe(1);
  });

  it('never calls the provider twice for one operation', async () => {
    const applicationId = await createApplication();
    await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);
    await service.retryProvisioning({ id: customerFixture.platformOnly }, applicationId);
    await service.retryProvisioning({ id: customerFixture.platformOnly }, applicationId);
    expect(provider.created).toHaveLength(1);
  });

  it('refuses to act while another worker holds a live lease', async () => {
    const applicationId = await createApplication();
    await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);
    await harness.admin`UPDATE private.provisioning_operations
      SET status = 'claimed', stage = 'claimed', attempt = 1,
          lease_expires_at = now() + interval '10 minutes'
      WHERE application_id = ${applicationId}`;

    await expect(
      service.retryProvisioning({ id: customerFixture.platformOnly }, applicationId),
    ).rejects.toMatchObject({ response: { code: 'APPROVAL_IN_PROGRESS' } });
    expect(provider.created).toHaveLength(1);
  });

  it('never finalizes a held operation', async () => {
    const applicationId = await createApplication();
    provider.onCreate = async (input) => {
      await harness.admin`UPDATE private.provisioning_operations
        SET status = 'held', held_at = now() WHERE id = ${input.operationId}`;
    };

    const view = await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);

    expect(view.provisioning).toMatchObject({ status: 'held' });
    const [organizationCount] = await harness.admin`SELECT count(*)::int AS count
      FROM app.organizations WHERE id = ${provisioningOrganizationId(applicationId)}`;
    expect(Number(organizationCount.count)).toBe(0);
    await expect(
      service.retryProvisioning({ id: customerFixture.platformOnly }, applicationId),
    ).rejects.toMatchObject({ response: { code: 'APPROVAL_HELD' } });
  });

  it('fails closed when the approving Admin is revoked between the claim and the finalize', async () => {
    const applicationId = await createApplication();
    provider.onCreate = async () => {
      await harness.admin`UPDATE private.platform_admins SET revoked_at = now()
        WHERE auth_user_id = ${customerFixture.platformOnly}`;
    };

    await expect(
      service.approve({ id: customerFixture.platformOnly }, applicationId, 0),
    ).rejects.toMatchObject({ status: 403 });

    // The provider already ran, but the principal was never recorded, so the
    // operation stays unproven.
    const operation = await operationRow(applicationId);
    expect(operation.status).toBe('claimed');
    expect(operation.attempt).toBe(1);
    const [organizationCount] = await harness.admin`SELECT count(*)::int AS count
      FROM app.organizations WHERE id = ${provisioningOrganizationId(applicationId)}`;
    expect(Number(organizationCount.count)).toBe(0);

    // Another eligible Admin resumes the same operation. The reserved id
    // proves which principal this operation created, so no second provider
    // call is made. The lease of the interrupted attempt is still live, so it
    // is expired first: that is exactly what the lease expiry means.
    await harness.admin`UPDATE private.provisioning_operations
      SET lease_expires_at = now() - interval '1 minute'
      WHERE application_id = ${applicationId}`;
    await harness.admin`UPDATE private.platform_admins SET revoked_at = NULL
      WHERE auth_user_id = ${customerFixture.platformOnly}`;
    const view = await service.retryProvisioning({ id: customerFixture.platformOnly }, applicationId);
    expect(view.provisioning).toMatchObject({ status: 'finalized' });
    expect(provider.created).toHaveLength(1);
    expect(provider.lookups).toEqual([reservedPrincipalId(applicationId)]);
  });

  it('refuses a mismatched first principal binding from the restricted runtime', async () => {
    const applicationId = await createApplication();
    const operationId = provisioningOperationId(applicationId);
    const reserved = reservedPrincipalId(applicationId);
    const unrelated = customerFixture.atlasOwner;
    await harness.admin`INSERT INTO auth.users VALUES (${unrelated})
      ON CONFLICT (id) DO NOTHING`;
    // The fixture identity already owns the Atlas organization. Record that
    // baseline so the regression can prove this flow leaves it untouched,
    // rather than assuming a global count of zero.
    const unrelatedBaseline = await harness.admin`SELECT id, organization_id, role,
        revoked_at::text AS revoked_at
      FROM app.staff_memberships WHERE auth_user_id = ${unrelated}
      ORDER BY id`;
    expect(unrelatedBaseline.length).toBeGreaterThan(0);

    // The claim and the lease are legitimate, the provider ran, and the
    // Admin was revoked before the principal was recorded. The operation is
    // therefore a real claimed operation with auth_user_id still NULL.
    provider.onCreate = async () => {
      await harness.admin`UPDATE private.platform_admins SET revoked_at = now()
        WHERE auth_user_id = ${customerFixture.platformOnly}`;
    };
    await expect(
      service.approve({ id: customerFixture.platformOnly }, applicationId, 0),
    ).rejects.toMatchObject({ status: 403 });

    const claimed = await operationRow(applicationId);
    expect(claimed).toMatchObject({
      status: 'claimed',
      stage: 'claimed',
      auth_user_id: null,
      attempt: 1,
    });
    expect(claimed.lease_expires_at).not.toBeNull();

    // Re-enable the Admin so the row is visible to the restricted runtime,
    // then attempt the FIRST binding with an unrelated existing principal.
    await harness.admin`UPDATE private.platform_admins SET revoked_at = NULL
      WHERE auth_user_id = ${customerFixture.platformOnly}`;
    await expect(
      runtime.begin(async (tx) => {
        await tx`SELECT set_config('gymtrack.auth_user_id', ${customerFixture.platformOnly}, true)`;
        return tx`UPDATE private.provisioning_operations
          SET auth_user_id = ${unrelated},
              status = 'auth_pending',
              stage = 'principal_created',
              lease_expires_at = NULL
          WHERE id = ${operationId}`;
      }),
    ).rejects.toMatchObject({ code: '23514' });

    // The failed statement changed nothing: the operation is still unbound
    // and still owns its lease.
    const untouched = await operationRow(applicationId);
    expect(untouched).toMatchObject({
      status: 'claimed',
      stage: 'claimed',
      auth_user_id: null,
      attempt: 1,
    });
    expect(untouched.lease_expires_at).not.toBeNull();

    // A later retry may bind only the reserved principal, never the unrelated
    // identity the runtime tried to write.
    await harness.admin`UPDATE private.provisioning_operations
      SET lease_expires_at = now() - interval '1 minute'
      WHERE application_id = ${applicationId}`;
    const view = await service.retryProvisioning({ id: customerFixture.platformOnly }, applicationId);
    expect(view.provisioning).toMatchObject({ status: 'finalized', ownerCreated: true });

    const owners = await harness.admin`SELECT auth_user_id FROM app.staff_memberships
      WHERE organization_id = ${provisioningOrganizationId(applicationId)}`;
    expect(owners).toHaveLength(1);
    expect(owners[0].auth_user_id).toBe(reserved);
    expect(owners[0].auth_user_id).not.toBe(unrelated);

    // The unrelated fixture identity keeps exactly its baseline membership
    // rows, and none of them is in the organization this approval provisioned.
    const unrelatedAfter = await harness.admin`SELECT id, organization_id, role,
        revoked_at::text AS revoked_at
      FROM app.staff_memberships WHERE auth_user_id = ${unrelated}
      ORDER BY id`;
    expect(unrelatedAfter).toEqual(unrelatedBaseline);
    const [provisionedOrgUnrelatedCount] = await harness.admin`SELECT count(*)::int AS count
      FROM app.staff_memberships
      WHERE organization_id = ${provisioningOrganizationId(applicationId)}
        AND auth_user_id = ${unrelated}`;
    expect(Number(provisionedOrgUnrelatedCount.count)).toBe(0);
  });

  it('rolls the whole decision back when the audit event cannot be written', async () => {
    const applicationId = await createApplication();
    await harness.admin`REVOKE INSERT ON private.audit_events FROM gymtrack_runtime`;
    try {
      await expect(
        service.approve({ id: customerFixture.platformOnly }, applicationId, 0),
      ).rejects.toThrow();
      const [row] = await harness.admin`SELECT status, decision_version FROM private.demo_requests
        WHERE id = ${applicationId}`;
      expect(row.status).toBe('pending');
      expect(row.decision_version).toBe(0);
      const [operationCount] = await harness.admin`SELECT count(*)::int AS count
        FROM private.provisioning_operations WHERE application_id = ${applicationId}`;
      expect(Number(operationCount.count)).toBe(0);
      const [organizationCount] = await harness.admin`SELECT count(*)::int AS count
        FROM app.organizations WHERE id = ${provisioningOrganizationId(applicationId)}`;
      expect(Number(organizationCount.count)).toBe(0);
      expect(provider.created).toHaveLength(0);
    } finally {
      await harness.admin`GRANT INSERT ON private.audit_events TO gymtrack_runtime`;
    }
  });

  it('rolls the finalize back when its audit event cannot be written', async () => {
    const applicationId = await createApplication();
    await harness.admin`CREATE FUNCTION private.reject_finalized_audit()
      RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
      BEGIN
        IF NEW.event_type = 'provisioning_operation.finalized' THEN
          RAISE EXCEPTION 'audit unavailable' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
      END; $$`;
    await harness.admin`CREATE TRIGGER reject_finalized_audit
      BEFORE INSERT ON private.audit_events
      FOR EACH ROW EXECUTE FUNCTION private.reject_finalized_audit()`;
    const reports: UnexpectedErrorInput[] = [];
    setActiveTelemetryRuntime({
      reportUnexpectedError: (input) => {
        reports.push(input);
      },
      traceDatabaseOperation: async (_operation, work) => work(() => undefined),
    });
    try {
      await expect(
        service.approve({ id: customerFixture.platformOnly }, applicationId, 0),
      ).rejects.toThrow();
      expect(reports).toHaveLength(0);
      const [organizationCount] = await harness.admin`SELECT count(*)::int AS count
        FROM app.organizations WHERE id = ${provisioningOrganizationId(applicationId)}`;
      expect(Number(organizationCount.count)).toBe(0);
      const [ownerCount] = await harness.admin`SELECT count(*)::int AS count
        FROM app.staff_memberships WHERE organization_id = ${provisioningOrganizationId(applicationId)}`;
      expect(Number(ownerCount.count)).toBe(0);
      // The principal is kept and the operation stays resumable: the failure
      // is recorded at a known stage and the recorded principal is reused.
      const operation = await operationRow(applicationId);
      expect(operation.status).toBe('failed');
      expect(operation.failure_code).toBe('PROVISIONING_INTERNAL_ERROR');
      expect(operation.auth_user_id).toBe(reservedPrincipalId(applicationId));
      expect(reports).toHaveLength(0);
    } finally {
      setActiveTelemetryRuntime(undefined);
      await harness.admin`DROP TRIGGER reject_finalized_audit ON private.audit_events`;
      await harness.admin`DROP FUNCTION private.reject_finalized_audit()`;
    }

    // The retry resumes the same operation without a second provider call.
    const view = await service.retryProvisioning({ id: customerFixture.platformOnly }, applicationId);
    expect(view.provisioning).toMatchObject({ status: 'finalized' });
    expect(provider.created).toHaveLength(1);
  });

  it('emits one sanitized signal when recording a provisioning failure also fails', async () => {
    const applicationId = await createApplication();
    const operationId = provisioningOperationId(applicationId);
    await harness.admin`CREATE FUNCTION private.reject_failure_audits()
      RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
      BEGIN
        IF NEW.event_type IN ('provisioning_operation.finalized', 'provisioning_operation.failed') THEN
          RAISE EXCEPTION 'audit unavailable canary@example.ma' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
      END; $$`;
    await harness.admin`CREATE TRIGGER reject_failure_audits
      BEFORE INSERT ON private.audit_events
      FOR EACH ROW EXECUTE FUNCTION private.reject_failure_audits()`;
    const reports: UnexpectedErrorInput[] = [];
    setActiveTelemetryRuntime({
      reportUnexpectedError: (input) => {
        reports.push(input);
      },
      traceDatabaseOperation: async (_operation, work) => work(() => undefined),
    });
    try {
      await expect(
        service.approve({ id: customerFixture.platformOnly }, applicationId, 0),
      ).rejects.toThrow();
      expect(reports).toEqual([
        {
          route: 'unmatched',
          method: 'OTHER',
          status: 500,
          errorCategory: 'admin_provisioning_failure_persistence_failed',
          failureCode: 'PROVISIONING_INTERNAL_ERROR',
          operationId,
          fence: 1,
          errorName: 'PostgresError',
          pgCode: '42501',
        },
      ]);
      const serialized = JSON.stringify(reports);
      expect(serialized).not.toContain('audit unavailable');
      expect(serialized).not.toContain('canary@example.ma');
      expect(serialized).not.toContain(INPUT.email);
      const operation = await operationRow(applicationId);
      expect(operation.status).toBe('auth_pending');
      expect(operation.failure_code).toBeNull();
      const [organizationCount] = await harness.admin`SELECT count(*)::int AS count
        FROM app.organizations WHERE id = ${provisioningOrganizationId(applicationId)}`;
      expect(Number(organizationCount.count)).toBe(0);
      expect(provider.created).toHaveLength(1);
    } finally {
      await harness.admin`DROP TRIGGER reject_failure_audits ON private.audit_events`;
      await harness.admin`DROP FUNCTION private.reject_failure_audits()`;
    }

    try {
      await harness.admin`UPDATE private.provisioning_operations
        SET lease_expires_at = now() - interval '1 second' WHERE id = ${operationId}`;
      const view = await service.retryProvisioning({ id: customerFixture.platformOnly }, applicationId);
      expect(view.provisioning).toMatchObject({ status: 'finalized' });
      expect(provider.created).toHaveLength(1);
      expect(reports).toHaveLength(1);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it('lets the runtime role forge neither an Owner nor a second organization', async () => {
    const applicationId = await createApplication();
    const principalId = reservedPrincipalId(applicationId);
    await harness.admin`INSERT INTO auth.users VALUES (${principalId})`;
    const organizationId = provisioningOrganizationId(applicationId);

    // An Owner without an operation row is refused.
    await harness.admin`INSERT INTO app.organizations(id,name,slug,status)
      VALUES (${organizationId},'Forged','forged-slug','provisioning')`;
    await expect(
      runtime`INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
        VALUES (${organizationId}, ${principalId}, 'owner')`,
    ).rejects.toMatchObject({ code: '42501' });

    // A second unrevoked Owner is refused by the partial unique index.
    await harness.admin`INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
      VALUES (${organizationId}, ${customerFixture.atlasOwner}, 'owner')`;
    await expect(
      harness.admin`INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
        VALUES (${organizationId}, ${customerFixture.atlasManager}, 'owner')`,
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('binds the principal once and keeps the anchor out of reach', async () => {
    const applicationId = await createApplication();
    await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);
    const operationId = provisioningOperationId(applicationId);

    // A second principal binding is refused by the trigger.
    await expect(
      runtime.begin(async (tx) => {
        await tx`SELECT set_config('gymtrack.auth_user_id', ${customerFixture.platformOnly}, true)`;
        return tx`UPDATE private.provisioning_operations SET auth_user_id = ${customerFixture.atlasOwner}
          WHERE id = ${operationId}`;
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // The anchor columns are not writable at all.
    await expect(
      runtime.begin(async (tx) => {
        await tx`SELECT set_config('gymtrack.auth_user_id', ${customerFixture.platformOnly}, true)`;
        return tx`UPDATE private.provisioning_operations SET organization_id = ${customerFixture.atlas}
          WHERE id = ${operationId}`;
      }),
    ).rejects.toThrow();
    await expect(
      runtime.begin(async (tx) => {
        await tx`SELECT set_config('gymtrack.auth_user_id', ${customerFixture.platformOnly}, true)`;
        return tx`UPDATE private.provisioning_operations SET application_id = ${customerFixture.atlas}
          WHERE id = ${operationId}`;
      }),
    ).rejects.toThrow();

    // The ledger cannot be deleted: the recorded principal is what a recovery
    // depends on.
    await expect(
      runtime`DELETE FROM private.provisioning_operations WHERE id = ${operationId}`,
    ).rejects.toThrow();
  });

  it('never exposes the operation ledger to a non-Admin runtime transaction', async () => {
    const applicationId = await createApplication();
    await service.approve({ id: customerFixture.platformOnly }, applicationId, 0);
    const rows = await runtime.begin(async (tx) => {
      await tx`SELECT set_config('gymtrack.auth_user_id', ${customerFixture.atlasOwner}, true)`;
      return tx`SELECT id FROM private.provisioning_operations`;
    });
    expect(rows).toEqual([]);
  });
});
