import { ConflictException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';

import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { AuthAdminService } from '../auth-admin/auth-admin.service.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { credentialDeliveryIntents } from '../database/schema/credential-delivery-intents.schema.js';
import { credentialGates } from '../database/schema/credential-gates.schema.js';
import { demoRequests } from '../database/schema/demo-requests.schema.js';
import { organizations } from '../database/schema/organizations.schema.js';
import { provisioningOperations } from '../database/schema/provisioning-operations.schema.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import { ResendCredentialMailService } from '../mail/resend-credential-mail.service.js';
import { PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import { generateTemporaryPassword } from './temporary-password.js';

/**
 * The durable credential issuance saga (GYM-79).
 *
 * The flow is deliberately a saga with the transaction boundary outside every
 * remote call:
 *
 *   1. claim — one DB transaction takes the intent lease and advances the
 *      fence, after re-checking live Admin eligibility, the finalized
 *      operation, the active Owner membership and the organization lifecycle;
 *   2. provider — the Auth password update, outside every transaction;
 *   3. mail — the application-owned send, outside every transaction;
 *   4. record — one DB transaction writes the outcome, conditioned on the same
 *      generation and fence.
 *
 * A stale worker cannot finalize a newer credential: every write names the
 * generation and fence it claimed, and a reissue advances the generation and
 * supersedes the prior intent. The password itself never enters the database,
 * an audit row, a log line or an HTTP response.
 */

const LEASE_DURATION_MS = 60_000;

export type CredentialDeliveryStatus =
  | 'pending'
  | 'sent'
  | 'failed'
  | 'unknown'
  | 'superseded';

export type CredentialReissueClaim = {
  readonly intentId: string;
  readonly authUserId: string;
  readonly generation: number;
  readonly fence: number;
  readonly organizationId: string;
  readonly operationId: string;
  readonly mutationId: string;
  readonly email: string;
  readonly gymName: string;
};

export type CredentialConflictCode =
  | 'CREDENTIAL_DELIVERY_IN_PROGRESS'
  | 'CREDENTIAL_ALREADY_COMPLETED'
  | 'CREDENTIAL_NOT_AVAILABLE'
  | 'CREDENTIAL_RECONCILIATION_REQUIRED';

const CONFLICT_MESSAGES: Record<CredentialConflictCode, string> = {
  CREDENTIAL_DELIVERY_IN_PROGRESS:
    'A credential delivery attempt is already in progress for this Owner',
  CREDENTIAL_ALREADY_COMPLETED:
    'The Owner has already completed the required password change',
  CREDENTIAL_NOT_AVAILABLE:
    'No credential can be reissued for this application',
  CREDENTIAL_RECONCILIATION_REQUIRED:
    'Credential state could not be confirmed; the existing gate remains in place',
};

export function credentialConflict(code: CredentialConflictCode): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code,
    message: CONFLICT_MESSAGES[code],
  });
}

type OperationContext = {
  readonly operationId: string;
  readonly authUserId: string;
  readonly organizationId: string;
  readonly organizationStatus: string;
  readonly organizationName: string;
  readonly email: string;
};

@Injectable()
export class CredentialIssuanceService {
  constructor(
    private readonly database: DatabaseService,
    private readonly platformAdmins: PlatformAdminService,
    private readonly audit: AdminAuditService,
    private readonly authAdmin: AuthAdminService,
    private readonly mail: ResendCredentialMailService,
  ) {}

  /**
   * Deliver the initial credential for an operation that the approval flow has
   * just finalized.
   *
   * It never retries on its own: it runs once, immediately after the finalize
   * that created the delivery intent. A later failure is recovered only by the
   * explicit Admin reissue command.
   */
  async issueInitialCredential(
    adminAuthUserId: string,
    operationId: string,
  ): Promise<void> {
    const claim = await this.database.withIdentityWrite(adminAuthUserId, (tx) =>
      this.claimInitial(tx, adminAuthUserId, operationId),
    );
    if (!claim) return;
    await this.deliver(adminAuthUserId, claim);
  }

  /**
   * Rotate the initial credential (Admin-only, explicit).
   *
   * Every call advances the generation, starts a fresh 72-hour window and
   * supersedes every earlier intent. It is the only recovery for a lost
   * credential before the first change and for an expired gate.
   */
  async reissueCredential(
    adminAuthUserId: string,
    operationId: string,
  ): Promise<void> {
    const prior = await this.database.withIdentity(adminAuthUserId, async (tx) => {
      const context = await this.readOperationContext(tx, adminAuthUserId, operationId);
      if (!context) return null;
      const [gate] = await tx
        .select({
          generation: credentialGates.generation,
          operationId: credentialGates.operationId,
          mutationId: credentialGates.mutationId,
          mutationKind: credentialGates.mutationKind,
          mutationStatus: credentialGates.mutationStatus,
          mutationGeneration: credentialGates.mutationGeneration,
        })
        .from(credentialGates)
        .where(eq(credentialGates.authUserId, context.authUserId))
        .limit(1);
      return gate ? { authUserId: context.authUserId, ...gate } : null;
    });
    if (!prior) throw credentialConflict('CREDENTIAL_NOT_AVAILABLE');
    if (prior.operationId !== operationId) throw credentialConflict('CREDENTIAL_RECONCILIATION_REQUIRED');

    // An expired lease is never evidence that the request stopped. A pending or
    // unknown provider mutation can be released only by its atomic Auth marker;
    // an `auth_updated` state records either a known provider success or that
    // exact receipt. Old HTTP/mail outcomes are not authority to rotate.
    let confirmedMutationId: string | null = null;
    if (prior.mutationId !== null && ['pending', 'unknown', 'auth_updated'].includes(prior.mutationStatus ?? '')) {
      if (prior.mutationGeneration !== prior.generation || prior.mutationKind === null) {
        throw credentialConflict('CREDENTIAL_RECONCILIATION_REQUIRED');
      }
      confirmedMutationId = prior.mutationId;
    }
    if (prior.mutationStatus === 'pending' || prior.mutationStatus === 'unknown') {
      const receipt = await this.authAdmin.findCredentialGeneration(prior.authUserId);
      if (
        receipt.kind !== 'found' ||
        receipt.generation !== prior.generation ||
        receipt.operationId !== operationId ||
        receipt.mutationId !== prior.mutationId
      ) {
        throw credentialConflict('CREDENTIAL_RECONCILIATION_REQUIRED');
      }
    }

    const claim = await this.database.withIdentityWrite(adminAuthUserId, (tx) =>
      this.claimReissue(tx, adminAuthUserId, operationId, prior.generation, confirmedMutationId),
    );
    await this.deliver(adminAuthUserId, claim);
  }

  // ---------------------------------------------------------------------
  // Claims
  // ---------------------------------------------------------------------

  private async claimInitial(
    tx: DatabaseTransaction,
    adminAuthUserId: string,
    operationId: string,
  ): Promise<CredentialReissueClaim | null> {
    const context = await this.readOperationContext(tx, adminAuthUserId, operationId);
    if (!context) return null;

    const [gate] = await tx
      .select()
      .from(credentialGates)
      .where(eq(credentialGates.authUserId, context.authUserId))
      .for('update');
    if (!gate || gate.state !== 'change_required') return null;
    if (gate.mutationStatus === 'pending' || gate.mutationStatus === 'unknown' || gate.mutationStatus === 'auth_updated') return null;

    const [intent] = await tx
      .select()
      .from(credentialDeliveryIntents)
      .where(eq(credentialDeliveryIntents.authUserId, context.authUserId))
      .orderBy(desc(credentialDeliveryIntents.generation))
      .limit(1)
      .for('update');

    // The finalize created exactly one pending intent. If it was already
    // claimed, superseded or finished, the initial issuance is not repeated.
    if (
      !intent ||
      intent.status !== 'pending' ||
      intent.generation !== gate.generation ||
      intent.attempt !== 0
    ) {
      return null;
    }
    if (
      intent.leaseExpiresAt !== null &&
      intent.leaseExpiresAt.getTime() > Date.now()
    ) {
      return null;
    }

    const now = new Date();
    const mutationId = randomUUID();
    const [claimed] = await tx
      .update(credentialDeliveryIntents)
      .set({
        attempt: intent.attempt + 1,
        fence: intent.fence + 1,
        leaseExpiresAt: new Date(now.getTime() + LEASE_DURATION_MS),
        updatedAt: now,
      })
      .where(
        and(
          eq(credentialDeliveryIntents.id, intent.id),
          eq(credentialDeliveryIntents.status, 'pending'),
          eq(credentialDeliveryIntents.fence, intent.fence),
          eq(credentialDeliveryIntents.generation, gate.generation),
        ),
      )
      .returning();
    if (!claimed) return null;

    await tx
      .update(credentialGates)
      .set({
        mutationId,
        mutationKind: 'credential_issue',
        mutationStatus: 'pending',
        mutationGeneration: gate.generation,
        updatedAt: now,
      })
      .where(eq(credentialGates.authUserId, context.authUserId));

    await this.audit.record(tx, {
      actorAuthUserId: adminAuthUserId,
      eventType: 'credential.initial_issuance_claimed',
      organizationId: context.organizationId,
      resourceType: 'credential_delivery',
      resourceId: claimed.id,
      metadata: {
        operationId,
        generation: claimed.generation,
        attempt: claimed.attempt,
      },
    });

    return {
      intentId: claimed.id,
      authUserId: context.authUserId,
      generation: claimed.generation,
      fence: claimed.fence,
      organizationId: context.organizationId,
      operationId,
      mutationId,
      email: context.email,
      gymName: context.organizationName,
    };
  }

  private async claimReissue(
    tx: DatabaseTransaction,
    adminAuthUserId: string,
    operationId: string,
    expectedGeneration: number,
    confirmedMutationId: string | null,
  ): Promise<CredentialReissueClaim> {
    const context = await this.readOperationContext(tx, adminAuthUserId, operationId);
    if (!context) throw credentialConflict('CREDENTIAL_NOT_AVAILABLE');

    const [gate] = await tx
      .select()
      .from(credentialGates)
      .where(eq(credentialGates.authUserId, context.authUserId))
      .for('update');
    if (!gate || gate.generation !== expectedGeneration) {
      throw credentialConflict('CREDENTIAL_DELIVERY_IN_PROGRESS');
    }
    if (gate.state === 'completed') {
      throw credentialConflict('CREDENTIAL_ALREADY_COMPLETED');
    }
    if (gate.mutationStatus === 'pending' || gate.mutationStatus === 'unknown' || gate.mutationStatus === 'auth_updated') {
      if (
        confirmedMutationId === null ||
        gate.mutationId !== confirmedMutationId ||
        gate.mutationGeneration !== gate.generation
      ) throw credentialConflict('CREDENTIAL_RECONCILIATION_REQUIRED');
      await tx.execute(sql`SELECT set_config('gymtrack.credential_mutation_id', ${confirmedMutationId}, true)`);
      if (gate.mutationStatus !== 'auth_updated') {
        await tx.update(credentialGates).set({ mutationStatus: 'auth_updated', updatedAt: new Date() })
          .where(and(
            eq(credentialGates.authUserId, context.authUserId),
            eq(credentialGates.mutationId, confirmedMutationId),
            sql`${credentialGates.mutationStatus} IN ('pending', 'unknown')`,
          ));
      }
      await tx.update(credentialGates).set({
        mutationId: null, mutationKind: null, mutationStatus: null, mutationGeneration: null, updatedAt: new Date(),
      }).where(and(
        eq(credentialGates.authUserId, context.authUserId),
        eq(credentialGates.mutationId, confirmedMutationId),
        eq(credentialGates.mutationStatus, 'auth_updated'),
      ));
    }

    const [intent] = await tx
      .select()
      .from(credentialDeliveryIntents)
      .where(eq(credentialDeliveryIntents.authUserId, context.authUserId))
      .orderBy(desc(credentialDeliveryIntents.generation))
      .limit(1)
      .for('update');
    if (
      intent &&
      intent.status === 'pending' &&
      intent.leaseExpiresAt !== null &&
      intent.leaseExpiresAt.getTime() > Date.now()
    ) {
      throw credentialConflict('CREDENTIAL_DELIVERY_IN_PROGRESS');
    }

    const now = new Date();
    const nextGeneration = gate.generation + 1;
    const expiresAt = new Date(now.getTime() + 72 * 60 * 60 * 1000);
    const mutationId = randomUUID();

    const [rotated] = await tx
      .update(credentialGates)
      .set({
        generation: nextGeneration,
        state: 'change_required',
        issuedAt: now,
        expiresAt,
        invalidBefore: now,
        completedAt: null,
        revokedAt: null,
        mutationId,
        mutationKind: 'credential_issue',
        mutationStatus: 'pending',
        mutationGeneration: nextGeneration,
        updatedAt: now,
      })
      .where(
        and(
          eq(credentialGates.authUserId, context.authUserId),
          eq(credentialGates.generation, gate.generation),
        ),
      )
      .returning();
    if (!rotated) {
      // Another Admin rotated first; the loser writes nothing.
      throw credentialConflict('CREDENTIAL_DELIVERY_IN_PROGRESS');
    }

    // Supersede the prior attempt before recording the new one, so a stale
    // worker's write can no longer match a claimable intent.
    await tx
      .update(credentialDeliveryIntents)
      .set({ status: 'superseded', failureCode: null, leaseExpiresAt: null, updatedAt: now })
      .where(
        and(
          eq(credentialDeliveryIntents.authUserId, context.authUserId),
          sql`${credentialDeliveryIntents.generation} < ${nextGeneration}`,
          sql`${credentialDeliveryIntents.status} <> 'superseded'`,
        ),
      );

    // Keep the insert projection inside the runtime's column-level grant.
    // Drizzle emits DEFAULT for omitted table columns, which PostgreSQL still
    // checks against INSERT privileges.
    const leaseExpiresAt = new Date(now.getTime() + LEASE_DURATION_MS);
    const [created] = (await tx.execute(sql`
      INSERT INTO private.credential_delivery_intents
        (id, auth_user_id, generation, organization_id, operation_id,
         status, attempt, fence, lease_expires_at)
      VALUES (${randomUUID()}, ${context.authUserId}, ${nextGeneration},
        ${context.organizationId}, ${operationId}, 'pending', 1, 1,
        ${leaseExpiresAt.toISOString()}::timestamptz)
      RETURNING id, fence
    `)) as unknown as Array<{ id: string; fence: number }>;

    await tx
      .update(provisioningOperations)
      .set({
        credentialIntentStatus: 'pending',
        credentialIntentGeneration: nextGeneration,
        credentialIntentAt: now,
        updatedAt: now,
      })
      .where(eq(provisioningOperations.id, operationId));

    await this.audit.record(tx, {
      actorAuthUserId: adminAuthUserId,
      eventType: 'credential.reissued',
      organizationId: context.organizationId,
      resourceType: 'credential_delivery',
      resourceId: created.id,
      metadata: {
        operationId,
        generation: nextGeneration,
        previousGeneration: gate.generation,
        previousState: gate.state,
      },
    });

    return {
      intentId: created.id,
      authUserId: context.authUserId,
      generation: nextGeneration,
      fence: created.fence,
      organizationId: context.organizationId,
      operationId,
      mutationId,
      email: context.email,
      gymName: context.organizationName,
    };
  }

  /**
   * Re-read the operation and prove every live precondition for a privileged
   * credential write.
   *
   * This runs inside the write transaction so a revoked Admin, a revoked
   * Owner, a suspended organization or a held operation stops the attempt
   * before any provider or mail call.
   */
  private async readOperationContext(
    tx: DatabaseTransaction,
    adminAuthUserId: string,
    operationId: string,
  ): Promise<OperationContext | null> {
    if (!(await this.platformAdmins.isEligible(tx, adminAuthUserId))) return null;

    const [operation] = await tx
      .select({
        id: provisioningOperations.id,
        applicationId: provisioningOperations.applicationId,
        manualOwnerEmail: provisioningOperations.manualOwnerEmail,
        authUserId: provisioningOperations.authUserId,
        organizationId: provisioningOperations.organizationId,
        membershipId: provisioningOperations.membershipId,
        status: provisioningOperations.status,
        heldAt: provisioningOperations.heldAt,
      })
      .from(provisioningOperations)
      .where(eq(provisioningOperations.id, operationId))
      .limit(1);
    if (
      !operation ||
      operation.status !== 'finalized' ||
      operation.authUserId === null ||
      operation.membershipId === null ||
      operation.heldAt !== null
    ) {
      return null;
    }

    const [organization] = await tx
      .select({
        name: organizations.name,
        status: organizations.status,
      })
      .from(organizations)
      .where(eq(organizations.id, operation.organizationId))
      .limit(1);
    if (!organization || organization.status === 'suspended') return null;

    // The Owner read uses the reviewed Admin readiness scope, exactly like the
    // finalize: an unrelated scope is empty under RLS and would be a no-op.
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
    if (!owner) return null;

    const [application] = operation.applicationId === null ? [] : await tx
      .select({ email: demoRequests.email })
      .from(demoRequests)
      .where(eq(demoRequests.id, operation.applicationId))
      .limit(1);
    const email = operation.manualOwnerEmail ?? application?.email;
    if (!email) return null;

    return {
      operationId: operation.id,
      authUserId: operation.authUserId,
      organizationId: operation.organizationId,
      organizationStatus: organization.status,
      organizationName: organization.name,
      email,
    };
  }

  // ---------------------------------------------------------------------
  // Delivery
  // ---------------------------------------------------------------------

  private async deliver(
    adminAuthUserId: string,
    claim: CredentialReissueClaim,
  ): Promise<void> {
    // The plaintext exists only for the two calls below.
    const temporaryPassword = generateTemporaryPassword();

    const passwordOutcome = await this.authAdmin.setInitialCredential(
      claim.authUserId,
      temporaryPassword,
      claim.generation,
      claim.operationId,
      claim.mutationId,
    );
    if (passwordOutcome.kind === 'unknown') {
      await this.recordMutationOutcome(adminAuthUserId, claim, 'unknown');
      await this.record(adminAuthUserId, claim, {
        status: 'unknown',
        failureCode: 'AUTH_UPDATE_UNKNOWN',
        credentialsIssued: false,
      });
      return;
    }
    if (passwordOutcome.kind === 'rejected') {
      await this.recordMutationOutcome(adminAuthUserId, claim, 'rejected');
      await this.record(adminAuthUserId, claim, {
        status: 'failed',
        failureCode: 'AUTH_UPDATE_REJECTED',
        credentialsIssued: false,
      });
      return;
    }

    // A known response proves this provider request has completed. Persist that
    // fact and release identity ownership before attempting mail delivery.
    // A crash before this transaction commits leaves a permanent pending lock.
    await this.recordMutationOutcome(adminAuthUserId, claim, 'auth_updated');

    const mailOutcome = await this.mail.sendCredential({
      to: claim.email,
      gymName: claim.gymName,
      temporaryPassword,
      authUserId: claim.authUserId,
      generation: claim.generation,
    });

    if (mailOutcome.kind === 'sent') {
      await this.record(adminAuthUserId, claim, {
        status: 'sent',
        failureCode: null,
        credentialsIssued: true,
      });
      return;
    }
    if (mailOutcome.kind === 'rejected') {
      await this.record(adminAuthUserId, claim, {
        status: 'failed',
        failureCode: 'MAIL_REJECTED',
        credentialsIssued: true,
      });
      return;
    }
    if (mailOutcome.kind === 'unavailable') {
      // The provider password changed but nothing was delivered. The gate stays
      // set and only an explicit rotation can recover.
      await this.record(adminAuthUserId, claim, {
        status: 'failed',
        failureCode: 'MAIL_UNAVAILABLE',
        credentialsIssued: true,
      });
      return;
    }
    await this.record(adminAuthUserId, claim, {
      status: 'unknown',
      failureCode: 'MAIL_OUTCOME_UNKNOWN',
      credentialsIssued: true,
    });
  }

  private async recordMutationOutcome(
    adminAuthUserId: string,
    claim: CredentialReissueClaim,
    status: 'unknown' | 'rejected' | 'auth_updated',
  ): Promise<void> {
    await this.database.withIdentityWrite(adminAuthUserId, async (tx) => {
      const [gate] = await tx
        .select({ mutationId: credentialGates.mutationId, mutationStatus: credentialGates.mutationStatus })
        .from(credentialGates)
        .where(eq(credentialGates.authUserId, claim.authUserId))
        .for('update');
      if (gate?.mutationId !== claim.mutationId || gate.mutationStatus !== 'pending') return;
      if (status === 'auth_updated') {
        await tx.execute(sql`SELECT set_config('gymtrack.credential_mutation_id', ${claim.mutationId}, true)`);
        await tx.update(credentialGates).set({ mutationStatus: status }).where(eq(credentialGates.authUserId, claim.authUserId));
        await tx.update(credentialGates).set({
          mutationId: null, mutationKind: null, mutationStatus: null, mutationGeneration: null, updatedAt: new Date(),
        }).where(eq(credentialGates.authUserId, claim.authUserId));
      } else {
        await tx.update(credentialGates).set({ mutationStatus: status, updatedAt: new Date() })
          .where(eq(credentialGates.authUserId, claim.authUserId));
      }
    });
  }

  private async record(
    adminAuthUserId: string,
    claim: CredentialReissueClaim,
    outcome: {
      readonly status: CredentialDeliveryStatus;
      readonly failureCode: string | null;
      readonly credentialsIssued: boolean;
    },
  ): Promise<void> {
    await this.database.withIdentityWrite(adminAuthUserId, async (tx) => {
      const now = new Date();
      const [updated] = await tx
        .update(credentialDeliveryIntents)
        .set({
          status: outcome.status,
          failureCode: outcome.failureCode,
          leaseExpiresAt: null,
          ...(outcome.credentialsIssued ? { credentialsIssuedAt: now } : {}),
          ...(outcome.status === 'sent' ? { sentAt: now } : {}),
          updatedAt: now,
        })
        .where(
          and(
            eq(credentialDeliveryIntents.id, claim.intentId),
            eq(credentialDeliveryIntents.generation, claim.generation),
            eq(credentialDeliveryIntents.fence, claim.fence),
            sql`${credentialDeliveryIntents.status} IN ('pending', 'unknown')`,
          ),
        )
        .returning({ id: credentialDeliveryIntents.id });
      if (!updated) {
        // A newer generation exists: this worker finalizes nothing.
        return;
      }

      if (outcome.status === 'sent') {
        await tx
          .update(provisioningOperations)
          .set({ credentialIntentStatus: 'issued', updatedAt: now })
          .where(
            and(
              eq(provisioningOperations.id, claim.operationId),
              eq(provisioningOperations.credentialIntentGeneration, claim.generation),
            ),
          );
      }

      await this.audit.record(tx, {
        actorAuthUserId: adminAuthUserId,
        eventType: 'credential.delivery_recorded',
        organizationId: claim.organizationId,
        resourceType: 'credential_delivery',
        resourceId: claim.intentId,
        metadata: {
          operationId: claim.operationId,
          generation: claim.generation,
          status: outcome.status,
          failureCode: outcome.failureCode,
        },
      });
    });
  }
}
