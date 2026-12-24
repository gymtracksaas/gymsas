import {
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { DatabaseService } from '../database/database.service.js';
import { credentialDeliveryIntents } from '../database/schema/credential-delivery-intents.schema.js';
import { credentialGates } from '../database/schema/credential-gates.schema.js';
import { organizations } from '../database/schema/organizations.schema.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import { staffProvisioningOperations } from '../database/schema/staff-provisioning-operations.schema.js';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { lockOrganizationForAdminWrite } from '../admin-provisioning/organization-write-lock.js';
import { AuthAdminService } from '../auth-admin/auth-admin.service.js';
import { uuid } from '../customer-domain/index.js';
import { ResendCredentialMailService } from '../mail/resend-credential-mail.service.js';
import { PlatformAdminDenied, PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import { generateTemporaryPassword } from './temporary-password.js';

const LEASE_DURATION_MS = 60_000;

@Injectable()
export class StaffCredentialReissueService {
  constructor(
    private readonly database: DatabaseService,
    private readonly platformAdmins: PlatformAdminService,
    private readonly authAdmin: AuthAdminService,
    private readonly mail: ResendCredentialMailService,
    private readonly audit: AdminAuditService,
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database),
  ) {}

  async reissue(
    admin: AuthenticatedUser,
    rawOperationId: unknown,
  ): Promise<{ status: 'sent' | 'reconciliation_required' }> {
    const prior = await this.credentialGate.withAllowedIdentityRead(admin, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, admin.id)))
        throw new PlatformAdminDenied();
      const operationId = uuid(rawOperationId);
      if (!this.authAdmin.isConfigured())
        throw new ConflictException('Credential provider is unavailable');
      const [operation] = await tx
        .select()
        .from(staffProvisioningOperations)
        .where(eq(staffProvisioningOperations.id, operationId))
        .limit(1);
      if (
        !operation ||
        operation.status !== 'finalized' ||
        operation.authUserId === null
      )
        throw new ConflictException('Credential operation is unavailable');
      const [organization] = await tx
        .select()
        .from(organizations)
        .where(eq(organizations.id, operation.organizationId))
        .limit(1);
      if (!organization || organization.status !== 'active')
        throw new ConflictException('Organization is not active');
      await tx.execute(
        sql`SELECT set_config('gymtrack.admin_readiness_organization_id', ${operation.organizationId}, true)`,
      );
      const [membership] = await tx
        .select({ id: staffMemberships.id })
        .from(staffMemberships)
        .where(
          and(
            eq(staffMemberships.organizationId, operation.organizationId),
            eq(staffMemberships.authUserId, operation.authUserId),
            isNull(staffMemberships.revokedAt),
          ),
        )
        .limit(1);
      if (!membership)
        throw new ConflictException('Staff membership is no longer active');
      const [gate] = await tx
        .select()
        .from(credentialGates)
        .where(eq(credentialGates.authUserId, operation.authUserId))
        .limit(1);
      const [intent] = await tx
        .select()
        .from(credentialDeliveryIntents)
        .where(eq(credentialDeliveryIntents.authUserId, operation.authUserId))
        .orderBy(desc(credentialDeliveryIntents.generation))
        .limit(1);
      if (
        !gate ||
        gate.staffOperationId !== operationId ||
        !intent ||
        intent.staffOperationId !== operationId
      )
        throw new ConflictException('Credential state is unavailable');
      return { operationId, operation, authUserId: operation.authUserId, organization, gate, intent };
    });
    const operationId = prior.operationId;

    if (prior.gate.state === 'completed')
      throw new ConflictException('Credential onboarding is already complete');
    if (
      prior.gate.mutationStatus === 'pending' ||
      prior.gate.mutationStatus === 'unknown' ||
      prior.intent.status === 'pending' ||
      prior.intent.status === 'unknown'
    ) {
      const receipt = await this.authAdmin.findCredentialGeneration(prior.authUserId);
      if (
        receipt.kind !== 'found' ||
        receipt.operationId !== operationId ||
        receipt.generation !== prior.gate.generation ||
        (prior.gate.mutationId !== null &&
          receipt.mutationId !== prior.gate.mutationId)
      ) {
        return { status: 'reconciliation_required' };
      }
    }

    const claim = await this.database.withIdentityWrite(
      admin.id,
      async (tx) => {
        if (!(await this.platformAdmins.isEligible(tx, admin.id)))
          throw new PlatformAdminDenied();
        await lockOrganizationForAdminWrite(tx, prior.operation.organizationId);
        const [organization] = await tx
          .select()
          .from(organizations)
          .where(eq(organizations.id, prior.operation.organizationId))
          .limit(1);
        if (!organization || organization.status !== 'active')
          throw new ConflictException('Organization is not active');
        await tx.execute(
          sql`SELECT set_config('gymtrack.admin_readiness_organization_id', ${prior.operation.organizationId}, true)`,
        );
        const [membership] = await tx
          .select({ id: staffMemberships.id })
          .from(staffMemberships)
          .where(
            and(
              eq(
                staffMemberships.organizationId,
                prior.operation.organizationId,
              ),
              eq(staffMemberships.authUserId, prior.authUserId),
              isNull(staffMemberships.revokedAt),
            ),
          )
          .limit(1);
        if (!membership)
          throw new ConflictException('Staff membership is no longer active');
        const [gate] = await tx
          .select()
          .from(credentialGates)
          .where(eq(credentialGates.authUserId, prior.authUserId))
          .for('update');
        if (
          !gate ||
          gate.generation !== prior.gate.generation ||
          gate.state !== 'change_required'
        )
          throw new ConflictException('Credential state changed');
        const [latestIntent] = await tx
          .select({
            status: credentialDeliveryIntents.status,
            leaseExpiresAt: credentialDeliveryIntents.leaseExpiresAt,
          })
          .from(credentialDeliveryIntents)
          .where(eq(credentialDeliveryIntents.authUserId, prior.authUserId))
          .orderBy(desc(credentialDeliveryIntents.generation))
          .limit(1);
        if (
          latestIntent?.status === 'pending' &&
          latestIntent.leaseExpiresAt !== null &&
          latestIntent.leaseExpiresAt.getTime() > Date.now()
        ) {
          throw new ConflictException('Credential delivery is already in progress');
        }
        if (
          gate.mutationStatus === 'pending' ||
          gate.mutationStatus === 'unknown' ||
          gate.mutationStatus === 'auth_updated'
        ) {
          const mutationId = gate.mutationId;
          if (
            !mutationId ||
            prior.gate.mutationId === null ||
            mutationId !== prior.gate.mutationId ||
            gate.mutationGeneration !== gate.generation
          )
            throw new ConflictException(
              'Credential reconciliation is required',
            );
          await tx.execute(
            sql`SELECT set_config('gymtrack.credential_mutation_id', ${mutationId}, true)`,
          );
          if (gate.mutationStatus !== 'auth_updated') {
            await tx
              .update(credentialGates)
              .set({ mutationStatus: 'auth_updated', updatedAt: new Date() })
              .where(
                and(
                  eq(credentialGates.authUserId, gate.authUserId),
                  eq(credentialGates.mutationId, mutationId),
                ),
              );
          }
          await tx
            .update(credentialGates)
            .set({
              mutationId: null,
              mutationKind: null,
              mutationStatus: null,
              mutationGeneration: null,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(credentialGates.authUserId, gate.authUserId),
                eq(credentialGates.mutationId, mutationId),
              ),
            );
        }
        const now = new Date();
        const generation = gate.generation + 1;
        const mutationId = randomUUID();
        const [rotated] = await tx
          .update(credentialGates)
          .set({
            generation,
            state: 'change_required',
            issuedAt: now,
            expiresAt: new Date(now.getTime() + 72 * 60 * 60 * 1000),
            invalidBefore: now,
            completedAt: null,
            revokedAt: null,
            mutationId,
            mutationKind: 'credential_issue',
            mutationStatus: 'pending',
            mutationGeneration: generation,
            updatedAt: now,
          })
          .where(
            and(
              eq(credentialGates.authUserId, gate.authUserId),
              eq(credentialGates.generation, gate.generation),
            ),
          )
          .returning();
        if (!rotated) throw new ConflictException('Credential state changed');
        await tx
          .update(credentialDeliveryIntents)
          .set({
            status: 'superseded',
            failureCode: null,
            leaseExpiresAt: null,
            updatedAt: now,
          })
          .where(
            and(
              eq(credentialDeliveryIntents.authUserId, gate.authUserId),
              sql`${credentialDeliveryIntents.generation} < ${generation}`,
              sql`${credentialDeliveryIntents.status} <> 'superseded'`,
            ),
          );
        const intentId = randomUUID();
        const leaseExpiresAt = new Date(now.getTime() + LEASE_DURATION_MS);
        await tx.execute(sql`
          INSERT INTO private.credential_delivery_intents
            (id, auth_user_id, generation, organization_id, staff_operation_id,
             status, attempt, fence, lease_expires_at)
          VALUES (${intentId}, ${gate.authUserId}, ${generation}, ${gate.organizationId},
            ${operationId}, 'pending', 1, 1, ${leaseExpiresAt.toISOString()}::timestamptz)
        `);
        await tx
          .update(staffProvisioningOperations)
          .set({ credentialGeneration: generation, updatedAt: now })
          .where(eq(staffProvisioningOperations.id, operationId));
        await this.audit.record(tx, {
          actorAuthUserId: admin.id,
          eventType: 'credential.staff_reissued',
          organizationId: gate.organizationId,
          resourceType: 'credential_delivery',
          resourceId: intentId,
          metadata: { operationId, generation },
        });
        return {
          authUserId: gate.authUserId,
          email: prior.operation.contactEmail,
          gymName: organization.name,
          generation,
          mutationId,
          intentId,
          organizationId: gate.organizationId,
        };
      },
    );

    const password = generateTemporaryPassword();
    const authOutcome = await this.authAdmin.setInitialCredential(
      claim.authUserId,
      password,
      claim.generation,
      operationId,
      claim.mutationId,
    );
    if (authOutcome.kind === 'unknown') {
      await this.record(
        admin.id,
        claim,
        'unknown',
        'AUTH_UPDATE_UNKNOWN',
        false,
      );
      return { status: 'reconciliation_required' };
    }
    if (authOutcome.kind === 'rejected') {
      await this.record(
        admin.id,
        claim,
        'failed',
        'AUTH_UPDATE_REJECTED',
        false,
      );
      return { status: 'reconciliation_required' };
    }
    await this.markAuthUpdated(admin.id, claim);
    const mail = await this.mail.sendCredential({
      recipient: 'staff',
      to: claim.email,
      gymName: claim.gymName,
      temporaryPassword: password,
      authUserId: claim.authUserId,
      generation: claim.generation,
    });
    if (mail.kind === 'sent') {
      const applied = await this.record(admin.id, claim, 'sent', null, true);
      return { status: applied ? 'sent' : 'reconciliation_required' };
    }
    await this.record(
      admin.id,
      claim,
      mail.kind === 'unknown' ? 'unknown' : 'failed',
      mail.kind === 'unknown'
        ? 'MAIL_OUTCOME_UNKNOWN'
        : mail.kind === 'unavailable'
          ? 'MAIL_UNAVAILABLE'
          : 'MAIL_REJECTED',
      true,
    );
    return { status: 'reconciliation_required' };
  }

  private async markAuthUpdated(
    adminId: string,
    claim: { authUserId: string; mutationId: string; intentId: string },
  ): Promise<void> {
    await this.database.withIdentityWrite(adminId, async (tx) => {
      const [gate] = await tx
        .select({
          mutationId: credentialGates.mutationId,
          mutationStatus: credentialGates.mutationStatus,
        })
        .from(credentialGates)
        .where(eq(credentialGates.authUserId, claim.authUserId))
        .for('update');
      if (gate?.mutationId === claim.mutationId && gate.mutationStatus === 'pending') {
        await tx.execute(
          sql`SELECT set_config('gymtrack.credential_mutation_id', ${claim.mutationId}, true)`,
        );
        const now = new Date();
        await tx
          .update(credentialGates)
          .set({ mutationStatus: 'auth_updated', updatedAt: now })
          .where(
            and(
              eq(credentialGates.authUserId, claim.authUserId),
              eq(credentialGates.mutationId, claim.mutationId),
            ),
          );
        await tx
          .update(credentialDeliveryIntents)
          .set({ credentialsIssuedAt: now, updatedAt: now })
          .where(
            and(
              eq(credentialDeliveryIntents.id, claim.intentId),
              eq(credentialDeliveryIntents.status, 'pending'),
            ),
          );
      }
    });
  }

  private async record(
    adminId: string,
    claim: {
      authUserId: string;
      generation: number;
      mutationId: string;
      intentId: string;
      organizationId: string;
    },
    status: 'sent' | 'failed' | 'unknown',
    failureCode: string | null,
    credentialsIssued: boolean,
  ): Promise<boolean> {
    return this.database.withIdentityWrite(adminId, async (tx) => {
      const [gate] = await tx
        .select({
          mutationId: credentialGates.mutationId,
          mutationStatus: credentialGates.mutationStatus,
        })
        .from(credentialGates)
        .where(eq(credentialGates.authUserId, claim.authUserId))
        .for('update');
      if (
        gate?.mutationId === claim.mutationId &&
        (gate.mutationStatus === 'pending' || gate.mutationStatus === 'auth_updated')
      ) {
        if (credentialsIssued) {
          await tx.execute(
            sql`SELECT set_config('gymtrack.credential_mutation_id', ${claim.mutationId}, true)`,
          );
          if (gate.mutationStatus === 'pending') {
            await tx
              .update(credentialGates)
              .set({ mutationStatus: 'auth_updated', updatedAt: new Date() })
              .where(eq(credentialGates.authUserId, claim.authUserId));
          }
          await tx
            .update(credentialGates)
            .set({
              mutationId: null,
              mutationKind: null,
              mutationStatus: null,
              mutationGeneration: null,
              updatedAt: new Date(),
            })
            .where(eq(credentialGates.authUserId, claim.authUserId));
        } else {
          await tx
            .update(credentialGates)
            .set({
              mutationStatus: status === 'unknown' ? 'unknown' : 'rejected',
              updatedAt: new Date(),
            })
            .where(eq(credentialGates.authUserId, claim.authUserId));
        }
      }
      const now = new Date();
      const [updated] = await tx
        .update(credentialDeliveryIntents)
        .set({
          status,
          failureCode,
          leaseExpiresAt: null,
          credentialsIssuedAt: credentialsIssued ? now : null,
          sentAt: status === 'sent' ? now : null,
          updatedAt: now,
        })
        .where(
          and(
            eq(credentialDeliveryIntents.id, claim.intentId),
            eq(credentialDeliveryIntents.generation, claim.generation),
            eq(credentialDeliveryIntents.status, 'pending'),
          ),
        )
        .returning({ id: credentialDeliveryIntents.id });
      if (updated) {
        await this.audit.record(tx, {
          actorAuthUserId: adminId,
          eventType: 'credential.delivery_recorded',
          organizationId: claim.organizationId,
          resourceType: 'credential_delivery',
          resourceId: claim.intentId,
          metadata: {
            generation: claim.generation,
            status,
            ...(failureCode ? { failureCode } : {}),
          },
        });
      }
      return updated !== undefined;
    });
  }
}
