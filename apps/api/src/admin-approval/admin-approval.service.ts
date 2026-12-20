import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { credentialDeliveryIntents } from '../database/schema/credential-delivery-intents.schema.js';
import { credentialGates } from '../database/schema/credential-gates.schema.js';
import { demoRequests } from '../database/schema/demo-requests.schema.js';
import { organizations } from '../database/schema/organizations.schema.js';
import { provisioningOperations } from '../database/schema/provisioning-operations.schema.js';
import { sites } from '../database/schema/sites.schema.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { acquireOrganizationMutex } from '../admin-provisioning/organization-write-lock.js';
import { PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import { AuthAdminService } from '../auth-admin/auth-admin.service.js';
import {
  CredentialIssuanceService,
  credentialConflict,
} from '../credentials/credential-issuance.service.js';
import { approvalConflict } from './admin-approval.errors.js';
import { adminApplicationId, adminApproveBody } from './admin-approval.validation.js';
import {
  decideProvisioningAction,
  type ProvisioningFailureCode,
  type ProvisioningStage,
  type ProvisioningStatus,
} from './provisioning-decision.js';
import {
  provisioningOperationId,
  provisioningOrganizationId,
  provisioningOrganizationSlug,
  reservedPrincipalId,
} from './provisioning-identifiers.js';
import {
  parseProvisioningOperationReturningRow,
  type ProvisioningOperationRow,
} from './provisioning-operation-row.js';
import { classifyUnexpectedException } from '../telemetry/telemetry.errors.js';
import { getActiveTelemetryRuntime } from '../telemetry/telemetry.runtime.js';

/**
 * The lease of one provisioning attempt.
 *
 * The lease is taken before the provider call and it outlives the provider
 * timeout, so a worker that holds it is never displaced while it is inside
 * the call. A worker that finds a live lease refuses to act.
 */
const LEASE_DURATION_MS = 60_000;

/**
 * The explicit projection of an application.
 *
 * It is written out here instead of imported, so the approval package keeps
 * its own boundary and the receipt columns of private.demo_requests can never
 * reach an Admin answer by accident.
 */
const applicationProjection = {
  id: demoRequests.id,
  fullName: demoRequests.fullName,
  email: demoRequests.email,
  phone: demoRequests.phone,
  gymName: demoRequests.gymName,
  status: demoRequests.status,
  decisionVersion: demoRequests.decisionVersion,
  submittedAt: demoRequests.submittedAt,
  updatedAt: demoRequests.updatedAt,
  decidedAt: demoRequests.decidedAt,
  decidedByAuthUserId: demoRequests.decidedByAuthUserId,
};

type ManualOwnerInput = { name: string; email: string };

function manualOwnerInput(body: unknown): ManualOwnerInput {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== 2 || !('name' in body) || !('email' in body) ||
      typeof body.name !== 'string' || typeof body.email !== 'string') {
    throw new BadRequestException('Enter a name and an email address');
  }
  const name = body.name.trim();
  const email = body.email.trim().toLowerCase();
  if (!name || name.length > 120 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new BadRequestException('Enter a name and a valid email address');
  }
  return { name, email };
}

const operationProjection = {
  id: provisioningOperations.id,
  applicationId: provisioningOperations.applicationId,
  claimedDecisionVersion: provisioningOperations.claimedDecisionVersion,
  organizationId: provisioningOperations.organizationId,
  reservedPrincipalId: provisioningOperations.reservedPrincipalId,
  authUserId: provisioningOperations.authUserId,
  membershipId: provisioningOperations.membershipId,
  status: provisioningOperations.status,
  stage: provisioningOperations.stage,
  attempt: provisioningOperations.attempt,
  fence: provisioningOperations.fence,
  leaseExpiresAt: provisioningOperations.leaseExpiresAt,
  heldAt: provisioningOperations.heldAt,
  failureCode: provisioningOperations.failureCode,
  credentialIntentStatus: provisioningOperations.credentialIntentStatus,
  credentialIntentGeneration: provisioningOperations.credentialIntentGeneration,
  credentialIntentAt: provisioningOperations.credentialIntentAt,
  createdAt: provisioningOperations.createdAt,
  updatedAt: provisioningOperations.updatedAt,
};

type OperationRow = ProvisioningOperationRow;

export interface AdminApplicationView {
  readonly id: string;
  readonly fullName: string;
  readonly email: string;
  readonly phone: string;
  readonly gymName: string;
  readonly status: string;
  readonly decisionVersion: number;
  readonly submittedAt: Date;
  readonly updatedAt: Date;
  readonly decidedAt: Date | null;
  readonly decidedByAuthUserId: string | null;
}

/**
 * The provisioning state an Admin may read.
 *
 * It never carries the Auth principal id, the membership id, the reserved
 * principal id, a credential or an operation digest. The Admin needs to know
 * whether the Owner exists, not the row ids: those belong in the audit trail.
 */
export interface AdminCredentialDeliveryView {
  readonly status:
    | 'not_started'
    | 'pending'
    | 'sent'
    | 'failed'
    | 'unknown'
    | 'superseded';
  readonly generation: number;
  readonly failureCode: string | null;
  /** The live 72-hour window of the current generation. */
  readonly expiresAt: Date;
  /**
   * Whether the server would accept an explicit reissue right now.
   *
   * A UX hint only: the API re-checks live Admin eligibility, the finalized
   * operation, the active Owner membership, the organization lifecycle and the
   * delivery lease on the command itself.
   */
  readonly canReissue: boolean;
}

export interface AdminProvisioningView {
  readonly operationId: string;
  readonly status: ProvisioningStatus;
  readonly stage: ProvisioningStage;
  readonly attempt: number;
  readonly fence: number;
  readonly leaseExpiresAt: Date | null;
  readonly organizationId: string;
  readonly ownerCreated: boolean;
  readonly siteCount: number;
  readonly failureCode: string | null;
  /**
   * Whether an explicit Admin retry would do anything.
   *
   * The decision is the server's: the browser never re-derives the lease,
   * attempt and fence rules, it only reads the answer. It is a UX hint, and
   * the API re-checks it on every request.
   */
  readonly retryable: boolean;
  /** Null until the credential gate exists (the operation was never finalized). */
  readonly onboardingDelivery: AdminCredentialDeliveryView | null;
  readonly updatedAt: Date;
}

export interface AdminApprovalView {
  readonly application: AdminApplicationView;
  readonly provisioning: AdminProvisioningView | null;
}

type ClaimOutcome =
  | { readonly kind: 'claimed'; readonly operation: OperationRow }
  | { readonly kind: 'replay'; readonly operation: OperationRow };

type PlanOutcome =
  | { readonly kind: 'report'; readonly operation: OperationRow }
  | {
      readonly kind: 'proceed';
      readonly operation: OperationRow;
      readonly action: 'create_principal' | 'reconcile_principal' | 'finalize';
    };

type FinalizeOutcome =
  | { readonly kind: 'finalized'; readonly operation: OperationRow }
  | { readonly kind: 'stale' }
  | { readonly kind: 'held' }
  | { readonly kind: 'not_approved' }
  | { readonly kind: 'owner_exists' };

function pgCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    return String(error.code);
  }
  if (error && typeof error === 'object' && 'cause' in error) {
    return pgCode(error.cause);
  }
  return undefined;
}

function isUniqueViolation(error: unknown): boolean {
  return pgCode(error) === '23505';
}

function pgConstraint(error: unknown): string | undefined {
  if (error && typeof error === 'object') {
    // postgres.js maps the protocol's constraint field to `constraint_name`;
    // a standard Error may carry `constraint`. Accept both, never the message.
    if ('constraint_name' in error && typeof error.constraint_name === 'string') {
      return error.constraint_name;
    }
    if ('constraint' in error && typeof error.constraint === 'string') {
      return error.constraint;
    }
  }
  if (error && typeof error === 'object' && 'cause' in error) {
    return pgConstraint(error.cause);
  }
  return undefined;
}

export function reportMarkFailedPersistenceFailure(input: {
  persistenceError: unknown;
  failureCode: ProvisioningFailureCode;
  operationId: string;
  fence: number;
}): void {
  try {
    const runtime = getActiveTelemetryRuntime();
    if (!runtime) return;
    const classified = classifyUnexpectedException(input.persistenceError);
    runtime.reportUnexpectedError({
      route: 'unmatched',
      method: 'OTHER',
      status: 500,
      errorCategory: 'admin_provisioning_failure_persistence_failed',
      failureCode: input.failureCode,
      operationId: input.operationId,
      fence: input.fence,
      errorName: classified.errorName,
      ...(classified.pgCode ? { pgCode: classified.pgCode } : {}),
    });
  } catch {}
}

/**
 * The provider cannot be reached, so no attempt is started.
 *
 * The answer is a 503 with a fixed code, mirroring the account verification
 * adapter. It is not a conflict and not a denial.
 */
function authUnavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    statusCode: 503,
    code: 'AUTH_UNAVAILABLE',
    message: 'Auth administration is unavailable',
  });
}

function toProvisioningStatus(value: string): ProvisioningStatus {
  if (
    value === 'claimed' ||
    value === 'auth_pending' ||
    value === 'finalized' ||
    value === 'failed' ||
    value === 'reconciliation_required' ||
    value === 'held'
  ) {
    return value;
  }
  throw new Error(`Unexpected provisioning status: ${value}`);
}

function toProvisioningStage(value: string): ProvisioningStage {
  if (
    value === 'claimed' ||
    value === 'principal_created' ||
    value === 'finalized' ||
    value === 'organization_created' ||
    value === 'owner_created'
  ) {
    return value;
  }
  throw new Error(`Unexpected provisioning stage: ${value}`);
}

@Injectable()
export class AdminApprovalService {
  constructor(
    private readonly database: DatabaseService,
    private readonly platformAdmins: PlatformAdminService,
    private readonly audit: AdminAuditService,
    private readonly authAdmin: AuthAdminService,
    private readonly credentials: CredentialIssuanceService,
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database),
  ) {}

  async getFirstOwner(user: AuthenticatedUser, rawOrganizationId: string) {
    return this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new ForbiddenException('Platform Admin access required');
      }
      const organizationId = adminApplicationId(rawOrganizationId);
      return this.readFirstOwnerInTx(tx, organizationId);
    });
  }

  private async readFirstOwnerInTx(tx: DatabaseTransaction, organizationId: string) {
    const operation = await this.manualOperation(tx, organizationId);
    if (!operation) return { status: 'not_started', failureCode: null, deliveryStatus: null };
    const [delivery] = operation.authUserId && operation.status === 'finalized'
      ? await tx.select({ status: credentialDeliveryIntents.status })
        .from(credentialDeliveryIntents)
        .where(eq(credentialDeliveryIntents.operationId, operation.id))
        .orderBy(desc(credentialDeliveryIntents.generation)).limit(1)
      : [];
    return { status: operation.status, failureCode: operation.failureCode, deliveryStatus: delivery?.status ?? null };
  }

  private async readFirstOwner(authUserId: string, organizationId: string) {
    return this.database.withIdentity(authUserId, (tx) =>
      this.readFirstOwnerInTx(tx, organizationId),
    );
  }

  async createFirstOwner(user: AuthenticatedUser, rawOrganizationId: string, body: unknown) {
    const authUserId = user.id;

    const { organizationId, input, id, plan } = await this.credentialGate.withAllowedIdentityWrite(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, authUserId))) throw new ForbiddenException();
      const validatedOrganizationId = adminApplicationId(rawOrganizationId);
      const validatedInput = manualOwnerInput(body);
      if (!this.authAdmin.isConfigured()) throw authUnavailable();
      await acquireOrganizationMutex(tx, validatedOrganizationId);
      const prior = await this.manualOperation(tx, validatedOrganizationId);
      let operationId: string;
      if (prior && prior.failureCode !== 'AUTH_EMAIL_EXISTS') {
        if (prior.manualOwnerEmail !== validatedInput.email || prior.manualOwnerName !== validatedInput.name) {
          throw new ConflictException('Use the original name and email to resume provisioning');
        }
        if (prior.status !== 'finalized' && !(await this.canCreateFirstOwner(tx, validatedOrganizationId))) {
          throw new ConflictException('The organization must be in setup without an active Owner');
        }
        operationId = prior.id;
      } else if (prior?.manualOwnerEmail === validatedInput.email) {
        operationId = prior.id;
      } else {
        if (!(await this.canCreateFirstOwner(tx, validatedOrganizationId))) {
          throw new ConflictException('The organization must be in setup without an active Owner');
        }
        operationId = randomUUID();
        await tx.execute(sql`
          INSERT INTO private.provisioning_operations
            (id, claimed_decision_version, organization_id, reserved_principal_id,
             status, stage, manual_owner_name, manual_owner_email)
          VALUES (${operationId}, 0, ${validatedOrganizationId}, ${randomUUID()}, 'claimed', 'claimed',
            ${validatedInput.name}, ${validatedInput.email})
        `);
        await this.audit.record(tx, {
          actorAuthUserId: authUserId,
          eventType: 'provisioning_operation.manual_owner_claimed',
          organizationId: validatedOrganizationId,
          resourceType: 'provisioning_operation',
          resourceId: operationId,
        });
      }
      const nextPlan = await this.plan(tx, authUserId, operationId, 'approve', true, true);
      return { organizationId: validatedOrganizationId, input: validatedInput, id: operationId, plan: nextPlan };
    });
    if (plan.kind === 'report') {
      if (plan.operation.status === 'finalized') await this.credentials.issueInitialCredential(authUserId, id);
      return this.readFirstOwner(authUserId, organizationId);
    }

    let operation: OperationRow | null = plan.operation;
    if (plan.action !== 'finalize') {
      if (plan.action === 'create_principal') {
        const result = await this.authAdmin.createPrincipal({
          principalId: operation.reservedPrincipalId, email: input.email, operationId: id,
        });
        if (result.kind === 'email_exists' || result.kind === 'rejected') {
          await this.markFailed(authUserId, id, operation.fence,
            result.kind === 'email_exists' ? 'AUTH_EMAIL_EXISTS' : 'AUTH_REQUEST_REJECTED');
          return this.readFirstOwner(authUserId, organizationId);
        }
        if (result.kind === 'created') {
          operation = await this.bindPrincipal(authUserId, id, operation.fence, result.principal.id);
        }
      }
      if (operation && !operation.authUserId) {
        const recovered = await this.authAdmin.findPrincipalById(operation.reservedPrincipalId);
        if (recovered.kind === 'found' && recovered.operationId === id) {
          operation = await this.bindPrincipal(authUserId, id, operation.fence, recovered.principal.id);
        } else {
          await this.markReconciliationRequired(authUserId, id, operation.fence);
          return this.readFirstOwner(authUserId, organizationId);
        }
      }
    }
    if (operation) {
      const bound = operation;
      const result = await this.database.withIdentityWrite(authUserId, (tx) =>
        this.finalizeTransaction(tx, authUserId, null, bound, input),
      );
      if (result.kind === 'finalized') await this.credentials.issueInitialCredential(authUserId, id);
      if (result.kind === 'owner_exists' || result.kind === 'not_approved') {
        await this.markFailed(authUserId, id, bound.fence, 'OWNER_ALREADY_EXISTS');
      }
    }
    return this.readFirstOwner(authUserId, organizationId);
  }

  async retryFirstOwner(user: AuthenticatedUser, rawOrganizationId: string) {
    const { organizationId, operation } = await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new ForbiddenException('Platform Admin access required');
      }
      const validatedOrganizationId = adminApplicationId(rawOrganizationId);
      return {
        organizationId: validatedOrganizationId,
        operation: await this.manualOperation(tx, validatedOrganizationId),
      };
    });
    if (!operation?.manualOwnerName || !operation.manualOwnerEmail ||
        operation.failureCode === 'AUTH_EMAIL_EXISTS') throw new NotFoundException();
    return this.createFirstOwner(user, organizationId, {
      name: operation.manualOwnerName, email: operation.manualOwnerEmail,
    });
  }

  async reissueFirstOwner(user: AuthenticatedUser, rawOrganizationId: string) {
    const { organizationId, operation } = await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new ForbiddenException('Platform Admin access required');
      }
      const validatedOrganizationId = adminApplicationId(rawOrganizationId);
      return {
        organizationId: validatedOrganizationId,
        operation: await this.manualOperation(tx, validatedOrganizationId),
      };
    });
    if (!operation || operation.status !== 'finalized') throw new NotFoundException();
    await this.credentials.reissueCredential(user.id, operation.id);
    return this.readFirstOwner(user.id, organizationId);
  }

  private async manualOperation(tx: DatabaseTransaction, organizationId: string) {
    const [operation] = await tx.select({
      ...operationProjection,
      manualOwnerName: provisioningOperations.manualOwnerName,
      manualOwnerEmail: provisioningOperations.manualOwnerEmail,
    }).from(provisioningOperations)
      .where(and(eq(provisioningOperations.organizationId, organizationId), isNull(provisioningOperations.applicationId)))
      .orderBy(sql`(${provisioningOperations.failureCode} IS DISTINCT FROM 'AUTH_EMAIL_EXISTS') DESC`, desc(provisioningOperations.createdAt))
      .limit(1);
    return operation;
  }

  private async canCreateFirstOwner(tx: DatabaseTransaction, organizationId: string) {
    const [organization] = await tx.select({ status: organizations.status }).from(organizations)
      .where(eq(organizations.id, organizationId)).limit(1);
    if (organization?.status !== 'provisioning') return false;
    await tx.execute(sql`SELECT set_config('gymtrack.admin_readiness_organization_id', ${organizationId}, true)`);
    const [owner] = await tx.select({ id: staffMemberships.id }).from(staffMemberships)
      .where(and(eq(staffMemberships.organizationId, organizationId), eq(staffMemberships.role, 'owner'),
        isNull(staffMemberships.revokedAt))).limit(1);
    return !owner;
  }

  /**
   * Approve one pending application and provision its gym.
   *
   * The approval is a four-step flow that never crosses a transaction
   * boundary with an open remote call:
   *
   *   1. claim — the decision, the operation row and the intent audit are one
   *      transaction, so a failed audit rolls the decision back;
   *   2. lease — a short transaction that takes the lease and proves the
   *      worker still owns it;
   *   3. provider — the Auth call, outside every transaction;
   *   4. finalize — the organization, the protected Owner, the operation and
   *      the completion audit are one transaction.
   *
   * A replayed command is answered with the recorded outcome: the operation
   * row's existence is the discriminator, never the submitted version.
   */
  async approve(
    user: AuthenticatedUser,
    rawApplicationId: string,
    bodyOrVersion: unknown,
  ): Promise<AdminApprovalView> {
    const authUserId = user.id;
    const step = await this.credentialGate.withAllowedIdentityWrite(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, authUserId))) {
        throw new ForbiddenException('Platform Admin access required');
      }
      const applicationId = adminApplicationId(rawApplicationId);
      const expectedDecisionVersion =
        typeof bodyOrVersion === 'number'
          ? bodyOrVersion
          : adminApproveBody(bodyOrVersion).decisionVersion;
      if (!this.authAdmin.isConfigured()) {
        throw authUnavailable();
      }
      const claim = await this.claim(tx, authUserId, applicationId, expectedDecisionVersion);
      if (claim.kind === 'replay') {
        return { kind: 'replay' as const, applicationId, operationId: claim.operation.id };
      }
      const plan = await this.plan(tx, authUserId, claim.operation.id, 'approve', false, true);
      return { kind: 'planned' as const, applicationId, operationId: claim.operation.id, plan };
    });
    if (step.kind === 'replay') {
      return this.buildView(authUserId, step.applicationId, step.operationId);
    }
    return this.continue(authUserId, step.applicationId, step.operationId, 'approve', step.plan);
  }

  async getProvisioning(
    user: AuthenticatedUser,
    rawApplicationId: string,
  ): Promise<AdminApprovalView> {
    return this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new ForbiddenException('Platform Admin access required');
      }
      const applicationId = adminApplicationId(rawApplicationId);
      const [application] = await tx
        .select(applicationProjection)
        .from(demoRequests)
        .where(eq(demoRequests.id, applicationId))
        .limit(1);
      if (!application) {
        throw new NotFoundException('Application not found');
      }
      const [operation] = await tx
        .select({ id: provisioningOperations.id })
        .from(provisioningOperations)
        .where(eq(provisioningOperations.applicationId, applicationId))
        .limit(1);
      return this.assemble(tx, application, operation?.id ?? null);
    });
  }

  async retryProvisioning(
    user: AuthenticatedUser,
    rawApplicationId: string,
  ): Promise<AdminApprovalView> {
    const authUserId = user.id;
    const { applicationId, operationId, plan } = await this.credentialGate.withAllowedIdentityWrite(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, authUserId))) {
        throw new ForbiddenException('Platform Admin access required');
      }
      const validatedApplicationId = adminApplicationId(rawApplicationId);
      if (!this.authAdmin.isConfigured()) {
        throw authUnavailable();
      }
      const [application] = await tx
        .select({ id: demoRequests.id })
        .from(demoRequests)
        .where(eq(demoRequests.id, validatedApplicationId))
        .limit(1);
      if (!application) throw new NotFoundException('Application not found');
      const [operation] = await tx
        .select({ id: provisioningOperations.id })
        .from(provisioningOperations)
        .where(eq(provisioningOperations.applicationId, validatedApplicationId))
        .limit(1);
      if (!operation) {
        throw approvalConflict('APPLICATION_ALREADY_DECIDED');
      }
      const nextPlan = await this.plan(tx, authUserId, operation.id, 'retry', false, true);
      return { applicationId: validatedApplicationId, operationId: operation.id, plan: nextPlan };
    });
    return this.continue(authUserId, applicationId, operationId, 'retry', plan);
  }

  async reissueCredential(
    user: AuthenticatedUser,
    rawApplicationId: string,
  ): Promise<AdminApprovalView> {
    const authUserId = user.id;
    const { applicationId, operationId } = await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, authUserId))) {
        throw new ForbiddenException('Platform Admin access required');
      }
      const validatedApplicationId = adminApplicationId(rawApplicationId);
      if (!this.authAdmin.isConfigured()) {
        throw authUnavailable();
      }
      const [application] = await tx
        .select({ id: demoRequests.id })
        .from(demoRequests)
        .where(eq(demoRequests.id, validatedApplicationId))
        .limit(1);
      if (!application) throw new NotFoundException('Application not found');
      const [operation] = await tx
        .select({ id: provisioningOperations.id })
        .from(provisioningOperations)
        .where(eq(provisioningOperations.applicationId, validatedApplicationId))
        .limit(1);
      if (!operation) {
        throw credentialConflict('CREDENTIAL_NOT_AVAILABLE');
      }
      return { applicationId: validatedApplicationId, operationId: operation.id };
    });
    await this.credentials.reissueCredential(authUserId, operationId);
    return this.buildView(authUserId, applicationId, operationId);
  }

  // ---------------------------------------------------------------------
  // Step 1: the claim
  // ---------------------------------------------------------------------

  private async claim(
    tx: DatabaseTransaction,
    authUserId: string,
    applicationId: string,
    expectedDecisionVersion: number,
  ): Promise<ClaimOutcome> {
    // Eligibility is re-read inside the write transaction: a revoked Admin
    // must not decide anything even with an unchanged token.
    if (!(await this.platformAdmins.isEligible(tx, authUserId))) {
      throw new ForbiddenException('Platform Admin access required');
    }

    const [existing] = await tx
      .select(operationProjection)
      .from(provisioningOperations)
      .where(eq(provisioningOperations.applicationId, applicationId))
      .limit(1);
    if (existing) {
      // The decision was already committed by this operation. The request is a
      // replay, whatever version it carries.
      return { kind: 'replay', operation: existing };
    }

    const now = new Date();
    const [updated] = await tx
      .update(demoRequests)
      .set({
        status: 'approved',
        decisionVersion: expectedDecisionVersion + 1,
        decidedAt: now,
        decidedByAuthUserId: authUserId,
        updatedAt: now,
      })
      .where(
        and(
          eq(demoRequests.id, applicationId),
          eq(demoRequests.status, 'pending'),
          eq(demoRequests.decisionVersion, expectedDecisionVersion),
        ),
      )
      .returning(applicationProjection);

    if (!updated) {
      const [current] = await tx
        .select(applicationProjection)
        .from(demoRequests)
        .where(eq(demoRequests.id, applicationId))
        .limit(1);
      if (!current) throw new NotFoundException('Application not found');
      const [operation] = await tx
        .select(operationProjection)
        .from(provisioningOperations)
        .where(eq(provisioningOperations.applicationId, applicationId))
        .limit(1);
      if (operation) {
        // The winner's transaction committed while this request was blocked
        // on the application row. The loser is told the truth.
        return { kind: 'replay', operation };
      }
      throw approvalConflict(
        current.status === 'pending'
          ? 'APPLICATION_DECISION_STALE'
          : 'APPLICATION_ALREADY_DECIDED',
      );
    }

    const operationId = provisioningOperationId(applicationId);
    // The ledger grants the runtime only the columns it owns at creation
    // time, so the insert is written out: the query builder would name every
    // column of the table, and a column that is not granted would make the
    // whole statement fail.
    const reservedRows = await tx.execute(sql`
      INSERT INTO private.provisioning_operations
        (id, application_id, claimed_decision_version, organization_id, reserved_principal_id,
         status, stage, attempt, fence, lease_expires_at)
      VALUES (
        ${operationId}, ${applicationId}, ${expectedDecisionVersion},
        ${provisioningOrganizationId(applicationId)}, ${reservedPrincipalId(applicationId)},
        'claimed', 'claimed', 0, 0, NULL
      )
      RETURNING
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
    `);
    const operation = parseProvisioningOperationReturningRow(reservedRows);

    await this.audit.record(tx, {
      actorAuthUserId: authUserId,
      eventType: 'demo_request.approved',
      organizationId: null,
      resourceType: 'demo_request',
      resourceId: applicationId,
      metadata: {
        previousDecisionVersion: expectedDecisionVersion,
        decisionVersion: updated.decisionVersion,
        operationId,
      },
    });
    await this.audit.record(tx, {
      actorAuthUserId: authUserId,
      eventType: 'provisioning_operation.claimed',
      organizationId: null,
      resourceType: 'provisioning_operation',
      resourceId: operationId,
      metadata: {
        applicationId,
        claimedDecisionVersion: expectedDecisionVersion,
        stage: 'claimed',
      },
    });

    return { kind: 'claimed', operation };
  }

  // ---------------------------------------------------------------------
  // Step 2: the lease
  // ---------------------------------------------------------------------

  private async plan(
    tx: DatabaseTransaction,
    authUserId: string,
    operationId: string,
    mode: 'approve' | 'retry',
    recoverManual = false,
    eligibilityVerified = false,
  ): Promise<PlanOutcome> {
    if (!eligibilityVerified && !(await this.platformAdmins.isEligible(tx, authUserId))) {
      throw new ForbiddenException('Platform Admin access required');
    }
    const [current] = await tx
      .select(operationProjection)
      .from(provisioningOperations)
      .where(eq(provisioningOperations.id, operationId))
      .for('update');
    if (!current) throw new NotFoundException('Provisioning operation not found');

    const decision = recoverManual && current.applicationId === null &&
      current.status === 'reconciliation_required' && current.leaseExpiresAt === null
      ? { kind: 'proceed', action: 'reconcile_principal' } as const
      : decideProvisioningAction(
      {
        status: toProvisioningStatus(current.status),
        stage: toProvisioningStage(current.stage),
        attempt: current.attempt,
        fence: current.fence,
        leaseExpiresAt: current.leaseExpiresAt,
        heldAt: current.heldAt,
        authUserId: current.authUserId,
        failureCode: current.failureCode,
      },
      new Date(),
    );

    if (decision.kind === 'report') {
      return { kind: 'report', operation: current };
    }
    if (decision.kind === 'conflict') {
      if (mode === 'retry') {
        throw approvalConflict(decision.code);
      }
      // The approve route reports the operation state instead of a conflict:
      // the operation row already exists, so the request is a replay.
      return { kind: 'report', operation: current };
    }

    const now = new Date();
    const [leased] = await tx
      .update(provisioningOperations)
      .set({
        fence: current.fence + 1,
        attempt: current.attempt + 1,
        leaseExpiresAt: new Date(now.getTime() + LEASE_DURATION_MS),
        updatedAt: now,
      })
      .where(
        and(
          eq(provisioningOperations.id, operationId),
          eq(provisioningOperations.fence, current.fence),
          eq(provisioningOperations.status, current.status),
          eq(provisioningOperations.attempt, current.attempt),
        ),
      )
      .returning(operationProjection);
    if (!leased) {
      // Another worker took the lease first. Nothing is written.
      throw approvalConflict('APPROVAL_IN_PROGRESS');
    }
    return { kind: 'proceed', operation: leased, action: decision.action };
  }

  // ---------------------------------------------------------------------
  // Steps 2 to 4: the continuation
  // ---------------------------------------------------------------------

  private async continue(
    authUserId: string,
    applicationId: string,
    operationId: string,
    mode: 'approve' | 'retry' = 'approve',
    initialPlan?: PlanOutcome,
  ): Promise<AdminApprovalView> {
    const plan = initialPlan ?? await this.database.withIdentityWrite(authUserId, (tx) =>
      this.plan(tx, authUserId, operationId, mode),
    );
    if (plan.kind === 'report') {
      return this.buildView(authUserId, applicationId, operationId);
    }

    const application = await this.readApplication(authUserId, applicationId);
    const operation = plan.operation;

    if (plan.action === 'finalize') {
      const result = await this.finalize(authUserId, application, operation, mode);
      if (result.finalized) {
        return this.deliverInitialCredential(authUserId, applicationId, operation.id);
      }
      return result.view ?? this.buildView(authUserId, applicationId, operation.id);
    }

    if (plan.action === 'reconcile_principal') {
      const recovery = await this.authAdmin.findPrincipalById(
        operation.reservedPrincipalId,
      );
      if (recovery.kind === 'found' && recovery.operationId === operation.id) {
        const bound = await this.bindPrincipal(
          authUserId,
          operation.id,
          plan.operation.fence,
          recovery.principal.id,
        );
        if (bound) {
          const result = await this.finalize(authUserId, application, bound, mode);
          if (result.finalized) {
            return this.deliverInitialCredential(authUserId, applicationId, bound.id);
          }
          return result.view ?? this.buildView(authUserId, applicationId, bound.id);
        }
        return this.buildView(authUserId, applicationId, operation.id);
      }
      await this.markReconciliationRequired(
        authUserId,
        operation.id,
        plan.operation.fence,
      );
      return this.buildView(authUserId, applicationId, operation.id);
    }

    const outcome = await this.authAdmin.createPrincipal({
      principalId: operation.reservedPrincipalId,
      email: application.email,
      operationId: operation.id,
    });

    if (outcome.kind === 'created') {
      const bound = await this.bindPrincipal(
        authUserId,
        operation.id,
        operation.fence,
        outcome.principal.id,
      );
      if (bound) {
        const result = await this.finalize(authUserId, application, bound, mode);
        if (result.finalized) {
          return this.deliverInitialCredential(authUserId, applicationId, bound.id);
        }
        return result.view ?? this.buildView(authUserId, applicationId, bound.id);
      }
      return this.buildView(authUserId, applicationId, operation.id);
    }

    if (outcome.kind === 'email_exists') {
      await this.markFailed(
        authUserId,
        operation.id,
        operation.fence,
        'AUTH_EMAIL_EXISTS',
      );
      return this.buildView(authUserId, applicationId, operation.id);
    }

    if (outcome.kind === 'rejected') {
      await this.markFailed(
        authUserId,
        operation.id,
        operation.fence,
        'AUTH_REQUEST_REJECTED',
      );
      return this.buildView(authUserId, applicationId, operation.id);
    }

    const recovery = await this.authAdmin.findPrincipalById(
      operation.reservedPrincipalId,
    );
    if (recovery.kind === 'found' && recovery.operationId === operation.id) {
      const bound = await this.bindPrincipal(
        authUserId,
        operation.id,
        operation.fence,
        recovery.principal.id,
      );
      if (bound) {
        const result = await this.finalize(authUserId, application, bound, mode);
        if (result.finalized) {
          return this.deliverInitialCredential(authUserId, applicationId, bound.id);
        }
        return result.view ?? this.buildView(authUserId, applicationId, bound.id);
      }
      return this.buildView(authUserId, applicationId, operation.id);
    }
    await this.markReconciliationRequired(
      authUserId,
      operation.id,
      operation.fence,
    );
    return this.buildView(authUserId, applicationId, operation.id);
  }

  // ---------------------------------------------------------------------
  // Step 3: the principal binding
  // ---------------------------------------------------------------------

  private async bindPrincipal(
    authUserId: string,
    operationId: string,
    fence: number,
    principalId: string,
  ): Promise<OperationRow | null> {
    return this.database.withIdentityWrite(authUserId, async (tx) => {
      const now = new Date();
      const [updated] = await tx
        .update(provisioningOperations)
        .set({
          authUserId: principalId,
          status: 'auth_pending',
          stage: 'principal_created',
          failureCode: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(provisioningOperations.id, operationId),
            eq(provisioningOperations.fence, fence),
            isNull(provisioningOperations.authUserId),
            isNull(provisioningOperations.heldAt),
          ),
        )
        .returning(operationProjection);
      if (!updated) {
        // A stale worker writes nothing.
        return null;
      }
      await this.audit.record(tx, {
        actorAuthUserId: authUserId,
        eventType: 'provisioning_operation.principal_bound',
        organizationId: null,
        resourceType: 'provisioning_operation',
        resourceId: operationId,
        // The principal id is deliberately absent: the audit names the
        // operation, never the Auth identity.
        metadata: { stage: 'principal_created' },
      });
      return updated;
    });
  }

  // ---------------------------------------------------------------------
  // Step 4: the finalize
  // ---------------------------------------------------------------------

  private async finalize(
    authUserId: string,
    application: AdminApplicationView,
    operation: OperationRow,
    mode: 'approve' | 'retry',
  ): Promise<{ readonly view?: AdminApprovalView; readonly finalized: boolean }> {
    let outcome: FinalizeOutcome;
    try {
      outcome = await this.database.withIdentityWrite(authUserId, (tx) =>
        this.finalizeTransaction(tx, authUserId, application, operation),
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        await this.markUniqueConflict(
          authUserId,
          operation.id,
          operation.fence,
          pgConstraint(error),
        );
        return {
          view: await this.buildView(authUserId, application.id, operation.id),
          finalized: false,
        };
      }
      await this.markFailedQuietly(
        authUserId,
        operation.id,
        operation.fence,
        'PROVISIONING_INTERNAL_ERROR',
      );
      throw error;
    }

    if (outcome.kind === 'finalized') {
      return { finalized: true };
    }
    if (outcome.kind === 'stale') {
      return {
        view: await this.buildView(authUserId, application.id, operation.id),
        finalized: false,
      };
    }
    if (outcome.kind === 'held') {
      // The hold is the security stop: nothing is written while it stands.
      if (mode === 'retry') {
        throw approvalConflict('APPROVAL_HELD');
      }
      return {
        view: await this.buildView(authUserId, application.id, operation.id),
        finalized: false,
      };
    }
    if (outcome.kind === 'not_approved') {
      await this.markFailed(
        authUserId,
        operation.id,
        operation.fence,
        'APPLICATION_NOT_APPROVED',
      );
      return {
        view: await this.buildView(authUserId, application.id, operation.id),
        finalized: false,
      };
    }
    await this.markFailed(
      authUserId,
      operation.id,
      operation.fence,
      'OWNER_ALREADY_EXISTS',
    );
    return {
      view: await this.buildView(authUserId, application.id, operation.id),
      finalized: false,
    };
  }

  /**
   * Run the initial credential delivery after a finalize that really wrote.
   *
   * The approval already committed; a delivery failure is recorded on the
   * intent and shown to the Admin, never hidden and never retried
   * automatically. The explicit reissue command is the recovery.
   */
  private async deliverInitialCredential(
    authUserId: string,
    applicationId: string,
    operationId: string,
  ): Promise<AdminApprovalView> {
    try {
      await this.credentials.issueInitialCredential(authUserId, operationId);
    } catch {
      // The durable intent remains; an eligible Admin sees the delivery state
      // and recovers with an explicit rotation.
    }
    return this.buildView(authUserId, applicationId, operationId);
  }

  private async finalizeTransaction(
    tx: DatabaseTransaction,
    authUserId: string,
    application: AdminApplicationView | null,
    operation: OperationRow,
    manual?: ManualOwnerInput,
  ): Promise<FinalizeOutcome> {
    if (!(await this.platformAdmins.isEligible(tx, authUserId))) {
      throw new ForbiddenException('Platform Admin access required');
    }

    const [current] = await tx
      .select(operationProjection)
      .from(provisioningOperations)
      .where(eq(provisioningOperations.id, operation.id))
      .for('update');
    if (!current || current.fence !== operation.fence) {
      return { kind: 'stale' };
    }
    if (current.heldAt !== null || current.status === 'held') {
      return { kind: 'held' };
    }
    if (current.authUserId === null) {
      return { kind: 'stale' };
    }

    if (current.applicationId !== null) {
      const [approved] = await tx.select({ status: demoRequests.status }).from(demoRequests)
        .where(eq(demoRequests.id, current.applicationId)).limit(1);
      if (!application || !approved || approved.status !== 'approved') return { kind: 'not_approved' };
    } else if (!manual) {
      return { kind: 'not_approved' };
    }

    // The organization mutex is taken before the Owner-set read and before the
    // Owner write, so a concurrent invitation acceptance cannot interleave.
    await acquireOrganizationMutex(tx, current.organizationId);

    // The active Owner set is read through the scoped Admin readiness read.
    // Any other scope is empty under RLS, which would turn the check into a
    // no-op that only the partial unique index could catch.
    await tx.execute(
      sql`SELECT set_config('gymtrack.admin_readiness_organization_id', ${current.organizationId}, true)`,
    );
    const [activeOwner] = await tx
      .select({ id: staffMemberships.id })
      .from(staffMemberships)
      .where(
        and(
          eq(staffMemberships.organizationId, current.organizationId),
          eq(staffMemberships.role, 'owner'),
          isNull(staffMemberships.revokedAt),
        ),
      )
      .limit(1);
    if (activeOwner) {
      return { kind: 'owner_exists' };
    }

    const organizationId = current.organizationId;
    if (application) {
      await tx.insert(organizations).values({
        id: organizationId,
        name: application.gymName,
        slug: provisioningOrganizationSlug(application.gymName, current.id),
        status: 'provisioning',
      });
    } else {
      const [organization] = await tx
        .select({ status: organizations.status })
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .limit(1);
      if (organization?.status !== 'provisioning') {
        return { kind: 'owner_exists' };
      }
    }

    const membershipRows = manual
      ? await tx.execute(sql`
          INSERT INTO app.staff_memberships
            (organization_id, auth_user_id, role, display_name, contact_email)
          VALUES (${organizationId}, ${current.authUserId}, 'owner', ${manual.name}, ${manual.email})
          RETURNING id
        `)
      : await tx.execute(sql`
          INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
          VALUES (${organizationId}, ${current.authUserId}, 'owner')
          RETURNING id
        `);
    const membershipId = membershipRows[0]?.id;
    if (typeof membershipId !== 'string') throw new Error('Missing Owner membership');

    const now = new Date();

    // The GYM-79 gate and its initial delivery intent are written in THIS
    // transaction, together with the Owner. A partial state in which the Owner
    // exists but no gate protects the initial credential is therefore
    // impossible.
    const expiresAt = new Date(now.getTime() + 72 * 60 * 60 * 1000);
    // These tables grant INSERT on only the columns the provisioning path
    // owns. Drizzle emits DEFAULT for every omitted column, which PostgreSQL
    // still checks against column-level grants; keep the projection explicit.
    await tx.execute(sql`
      INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, operation_id,
         issued_at, expires_at, invalid_before)
      VALUES (${current.authUserId}, 1, 'change_required', ${organizationId},
        ${current.id}, ${now.toISOString()}::timestamptz,
        ${expiresAt.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz)
    `);
    await tx.execute(sql`
      INSERT INTO private.credential_delivery_intents
        (id, auth_user_id, generation, organization_id, operation_id,
         status, attempt, fence, lease_expires_at)
      VALUES (${randomUUID()}, ${current.authUserId}, 1, ${organizationId},
        ${current.id}, 'pending', 0, 0, NULL)
    `);

    const [finalized] = await tx
      .update(provisioningOperations)
      .set({
        status: 'finalized',
        stage: 'finalized',
        membershipId,
        failureCode: null,
        credentialIntentStatus: 'pending',
        credentialIntentAt: now,
        leaseExpiresAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(provisioningOperations.id, current.id),
          eq(provisioningOperations.fence, operation.fence),
        ),
      )
      .returning(operationProjection);
    if (!finalized) {
      return { kind: 'stale' };
    }

    await this.audit.record(tx, {
      actorAuthUserId: authUserId,
      eventType: 'provisioning_operation.finalized',
      organizationId,
      resourceType: 'provisioning_operation',
      resourceId: current.id,
      metadata: {
        applicationId: current.applicationId,
        organizationId,
        membershipId,
        stage: 'finalized',
      },
    });

    return { kind: 'finalized', operation: finalized };
  }

  // ---------------------------------------------------------------------
  // The failure paths
  // ---------------------------------------------------------------------

  private async markFailed(
    authUserId: string,
    operationId: string,
    fence: number,
    failureCode: ProvisioningFailureCode,
  ): Promise<void> {
    await this.database.withIdentityWrite(authUserId, async (tx) => {
      const now = new Date();
      const [updated] = await tx
        .update(provisioningOperations)
        .set({
          status: 'failed',
          failureCode,
          leaseExpiresAt: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(provisioningOperations.id, operationId),
            eq(provisioningOperations.fence, fence),
          ),
        )
        .returning({ id: provisioningOperations.id });
      if (!updated) return;
      await this.audit.record(tx, {
        actorAuthUserId: authUserId,
        eventType: 'provisioning_operation.failed',
        organizationId: null,
        resourceType: 'provisioning_operation',
        resourceId: operationId,
        metadata: { failureCode },
      });
    });
  }

  private async markFailedQuietly(
    authUserId: string,
    operationId: string,
    fence: number,
    failureCode: ProvisioningFailureCode,
  ): Promise<void> {
    try {
      await this.markFailed(authUserId, operationId, fence, failureCode);
    } catch (persistenceError) {
      reportMarkFailedPersistenceFailure({
        persistenceError,
        failureCode,
        operationId,
        fence,
      });
    }
  }

  /**
   * Record a unique-conflict outcome by the constraint that produced it.
   *
   * The transaction that hit the conflict was rolled back, so the failure code
   * is chosen from the constraint name the database reported: the Owner index,
   * the organization slug key or the organization primary key. An unknown
   * constraint is an internal inconsistency, not a guess about the outcome.
   */
  private async markUniqueConflict(
    authUserId: string,
    operationId: string,
    fence: number,
    constraint: string | undefined,
  ): Promise<void> {
    const failureCode: ProvisioningFailureCode =
      constraint === 'staff_memberships_single_active_owner_uidx'
        ? 'OWNER_ALREADY_EXISTS'
        : constraint === 'organizations_slug_key'
          ? 'ORGANIZATION_SLUG_CONFLICT'
          : constraint === 'organizations_pkey'
            ? 'ORGANIZATION_ID_CONFLICT'
            : 'PROVISIONING_INTERNAL_ERROR';
    await this.markFailed(authUserId, operationId, fence, failureCode);
  }

  private async markReconciliationRequired(
    authUserId: string,
    operationId: string,
    fence: number,
  ): Promise<void> {
    await this.database.withIdentityWrite(authUserId, async (tx) => {
      const now = new Date();
      const [updated] = await tx
        .update(provisioningOperations)
        .set({
          status: 'reconciliation_required',
          failureCode: 'AUTH_OUTCOME_UNKNOWN',
          leaseExpiresAt: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(provisioningOperations.id, operationId),
            eq(provisioningOperations.fence, fence),
          ),
        )
        .returning({ id: provisioningOperations.id });
      if (!updated) return;
      await this.audit.record(tx, {
        actorAuthUserId: authUserId,
        eventType: 'provisioning_operation.reconciliation_required',
        organizationId: null,
        resourceType: 'provisioning_operation',
        resourceId: operationId,
        metadata: { failureCode: 'AUTH_OUTCOME_UNKNOWN' },
      });
    });
  }

  // ---------------------------------------------------------------------
  // The answers
  // ---------------------------------------------------------------------

  private async readApplication(
    authUserId: string,
    applicationId: string,
  ): Promise<AdminApplicationView> {
    return this.database.withIdentity(authUserId, async (tx) => {
      const [application] = await tx
        .select(applicationProjection)
        .from(demoRequests)
        .where(eq(demoRequests.id, applicationId))
        .limit(1);
      if (!application) {
        if (!(await this.platformAdmins.isEligible(tx, authUserId))) {
          throw new ForbiddenException('Platform Admin access required');
        }
        throw new NotFoundException('Application not found');
      }
      return application;
    });
  }

  private async buildView(
    authUserId: string,
    applicationId: string,
    operationId: string,
  ): Promise<AdminApprovalView> {
    return this.database.withIdentity(authUserId, async (tx) => {
      const [application] = await tx
        .select(applicationProjection)
        .from(demoRequests)
        .where(eq(demoRequests.id, applicationId))
        .limit(1);
      if (!application) {
        // An application the caller may no longer read is a denial, not an
        // absence: the eligibility is re-read before the answer is chosen.
        if (!(await this.platformAdmins.isEligible(tx, authUserId))) {
          throw new ForbiddenException('Platform Admin access required');
        }
        throw new NotFoundException('Application not found');
      }
      return this.assemble(tx, application, operationId);
    });
  }

  private async assemble(
    tx: DatabaseTransaction,
    application: AdminApplicationView,
    operationId: string | null,
  ): Promise<AdminApprovalView> {
    if (!operationId) {
      return { application, provisioning: null };
    }
    const [operation] = await tx
      .select(operationProjection)
      .from(provisioningOperations)
      .where(eq(provisioningOperations.id, operationId))
      .limit(1);
    if (!operation) {
      return { application, provisioning: null };
    }
    const [siteCount] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(sites)
      .where(eq(sites.organizationId, operation.organizationId));
    const onboardingDelivery = await this.readCredentialDelivery(tx, operation);
    const decision = decideProvisioningAction(
      {
        status: toProvisioningStatus(operation.status),
        stage: toProvisioningStage(operation.stage),
        attempt: operation.attempt,
        fence: operation.fence,
        leaseExpiresAt: operation.leaseExpiresAt,
        heldAt: operation.heldAt,
        authUserId: operation.authUserId,
        failureCode: operation.failureCode,
      },
      new Date(),
    );
    return {
      application,
      provisioning: {
        operationId: operation.id,
        status: toProvisioningStatus(operation.status),
        stage: toProvisioningStage(operation.stage),
        attempt: operation.attempt,
        fence: operation.fence,
        leaseExpiresAt: operation.leaseExpiresAt,
        organizationId: operation.organizationId,
        ownerCreated: operation.membershipId !== null,
        siteCount: Number(siteCount?.count ?? 0),
        failureCode: operation.failureCode,
        retryable: decision.kind === 'proceed',
        onboardingDelivery,
        updatedAt: operation.updatedAt,
      },
    };
  }

  /**
   * The Admin-visible credential delivery state.
   *
   * It is projected from the gate and the latest intent: status, generation,
   * the 72-hour window and a safe failure code. It carries no password, email,
   * token or provider response. `canReissue` mirrors the live preconditions the
   * reissue command re-checks; it is a hint, never an authorization.
   */
  private async readCredentialDelivery(
    tx: DatabaseTransaction,
    operation: OperationRow,
  ): Promise<AdminCredentialDeliveryView | null> {
    if (operation.authUserId === null) return null;

    const [gate] = await tx
      .select()
      .from(credentialGates)
      .where(eq(credentialGates.authUserId, operation.authUserId))
      .limit(1);
    if (!gate) return null;

    const [intent] = await tx
      .select()
      .from(credentialDeliveryIntents)
      .where(eq(credentialDeliveryIntents.authUserId, operation.authUserId))
      .orderBy(desc(credentialDeliveryIntents.generation))
      .limit(1);

    const [organization] = await tx
      .select({ status: organizations.status })
      .from(organizations)
      .where(eq(organizations.id, operation.organizationId))
      .limit(1);

    let ownerActive = false;
    if (operation.membershipId !== null) {
      await tx.execute(
        sql`SELECT set_config('gymtrack.admin_readiness_organization_id', ${operation.organizationId}, true)`,
      );
      const [owner] = await tx
        .select({ id: staffMemberships.id })
        .from(staffMemberships)
        .where(
          and(
            eq(staffMemberships.id, operation.membershipId),
            eq(staffMemberships.organizationId, operation.organizationId),
            eq(staffMemberships.authUserId, operation.authUserId),
            eq(staffMemberships.role, 'owner'),
            isNull(staffMemberships.revokedAt),
          ),
        )
        .limit(1);
      ownerActive = Boolean(owner);
    }

    const leaseLive =
      intent?.status === 'pending' &&
      intent.leaseExpiresAt !== null &&
      intent.leaseExpiresAt.getTime() > Date.now();

    return {
      status: (intent?.status ?? 'not_started') as AdminCredentialDeliveryView['status'],
      generation: gate.generation,
      failureCode: intent?.failureCode ?? null,
      expiresAt: gate.expiresAt,
      canReissue:
        operation.status === 'finalized' &&
        operation.heldAt === null &&
        gate.state !== 'completed' &&
        organization?.status !== 'suspended' &&
        ownerActive &&
        !leaseLive,
    };
  }
}
