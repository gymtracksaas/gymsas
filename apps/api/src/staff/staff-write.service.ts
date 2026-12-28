import {
  ConflictException,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import { staffProvisioningOperations } from '../database/schema/staff-provisioning-operations.schema.js';
import { staffRolePermissions, staffRoles } from '../database/schema/staff-roles.schema.js';
import { sites } from '../database/schema/sites.schema.js';
import { siteAssignments } from '../database/schema/site-assignments.schema.js';
import { staffAssignmentEditIntents } from '../database/schema/staff-assignment-edit-intents.schema.js';

import { credentialGates } from '../database/schema/credential-gates.schema.js';
import { credentialDeliveryIntents } from '../database/schema/credential-delivery-intents.schema.js';
import { AuthAdminService } from '../auth-admin/auth-admin.service.js';
import { AdminAuditService, recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import { ResendCredentialMailService } from '../mail/resend-credential-mail.service.js';
import { generateTemporaryPassword } from '../credentials/temporary-password.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { deferredInput, withCustomerWrite } from '../customer-domain/scope/customer-scope.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import {
  isPermissionKey,
  permissionCatalog,
} from '../authorization/permission-catalog.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import type {
  DeactivateStaffOutcome,
  StaffAssignmentPreview,
  StaffAssignmentRole,
  StaffMember,
  UpdateStaffAssignmentOutcome,
} from './staff.contracts.js';
import { loadActiveSiteIds, toStaffMember } from './staff-membership.js';
import { bindStaffAdminScope } from './staff-scope.js';
import { confirmStaffAssignment, staffAssignmentRolePairFingerprint, updateStaffAssignment } from './staff-assignment.validation.js';
import { createStaffMember } from './staff-create.validation.js';
import { isImplementedAction } from '../authorization/implemented-actions.js';
import { cashierRolePreset, matchesCashierRole } from '../staff-roles/cashier-role-preset.js';
import { insertStaffRole } from '../staff-roles/staff-roles-write.service.js';

type StaffMembershipRow = typeof staffMemberships.$inferSelect;

@Injectable()
export class StaffWriteService {
  constructor(
    private readonly database: DatabaseService,
    @Optional() private readonly authAdmin?: AuthAdminService,
    @Optional() private readonly audit?: AdminAuditService,
    @Optional() private readonly mail?: ResendCredentialMailService,
    @Optional() private readonly rollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  /** Owner-created staff use a distinct durable operation and never enter the
   * Platform Admin approval ledger. Provider and mail calls stay outside tx. */
  async create(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    body: unknown,
    rawIdempotencyKey: unknown,
  ) {
    const deferred = deferredInput(() => {
      if (
        typeof rawIdempotencyKey !== 'string' ||
        rawIdempotencyKey.length < 16 ||
        rawIdempotencyKey.length > 200
      )
        invalidRequest();
      const input = createStaffMember(body);
      const audit = this.audit;
      if (
        !this.authAdmin ||
        !audit ||
        !this.mail ||
        !this.authAdmin.isConfigured()
      )
        throw new ServiceUnavailableException();
      return {
        audit,
        input,
        idempotencyKey: rawIdempotencyKey,
      };
    });
    const reserved = randomUUID();
    const operationId = randomUUID();
    const operation = await withCustomerWrite(
      this.database,
      user,
      { organizationHeader, resource: 'staff' },
      async (tx, scope) => {
        const { audit, input, idempotencyKey } = deferred.value();
        const idempotencyKeyHash = createHash('sha256')
          .update(idempotencyKey)
          .digest('hex');
        const requestFingerprint = createHash('sha256')
          .update(JSON.stringify(input))
          .digest('hex');
        await bindStaffAdminScope(tx, scope);
        const [prior] = await tx
          .select()
          .from(staffProvisioningOperations)
          .where(
            and(
              eq(
                staffProvisioningOperations.organizationId,
                scope.organizationId,
              ),
              eq(staffProvisioningOperations.actorAuthUserId, user.id),
              eq(
                staffProvisioningOperations.idempotencyKeyHash,
                idempotencyKeyHash,
              ),
            ),
          )
          .limit(1);
        if (prior) {
          if (prior.requestFingerprint !== requestFingerprint)
            throw new ConflictException(
              'Idempotency key reused with different request',
            );
          const [delivery] = await tx
            .select({ status: credentialDeliveryIntents.status })
            .from(credentialDeliveryIntents)
            .where(eq(credentialDeliveryIntents.staffOperationId, prior.id))
            .orderBy(desc(credentialDeliveryIntents.generation))
            .limit(1);
          return {
            row: prior,
            created: false,
            organizationName: '',
            credentialsDelivered: delivery?.status === 'sent',
          };
        }
        const [org] = (await tx.execute(
          sql`SELECT name FROM app.organizations WHERE id = ${scope.organizationId}`,
        )) as unknown as Array<{ name: string }>;
        await this.assertAssignmentSites(tx, scope.organizationId, input.siteIds);
        const roleId = input.customRoleId;
        if (roleId) await this.staffRoleName(tx, scope.organizationId, roleId);
        const [priorEmail] = (await tx.execute(
          sql`SELECT private.staff_email_has_membership(${input.email}) AS present`,
        )) as unknown as Array<{ present: boolean }>;
        if (priorEmail?.present)
          throw new CustomerDomainError('BUSINESS_CONFLICT');
        const customRoleId = roleId ?? await this.resolveCashierRole(
          tx, audit, user.id, scope.organizationId, input.siteIds,
        );
        const [row] = await tx
          .insert(staffProvisioningOperations)
          .values({
            id: operationId,
            organizationId: scope.organizationId,
            actorAuthUserId: user.id,
            reservedPrincipalId: reserved,
            idempotencyKeyHash,
            requestFingerprint,
            displayName: input.displayName,
            contactEmail: input.email,
            customRoleId,
            siteIds: input.siteIds,
            status: 'reserved',
          })
          .returning();
        if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
        await audit.record(tx, {
          actorAuthUserId: user.id,
          eventType: 'staff.provisioning_started',
          organizationId: scope.organizationId,
          resourceType: 'staff_provisioning_operation',
          resourceId: operationId,
          metadata: {
            siteCount: input.siteIds.length,
            customRoleId,
          },
        });
        return {
          row,
          created: true,
          organizationName: org?.name ?? '',
          credentialsDelivered: false,
        };
      },
      deferred.validate,
    );
    /**
     * Move a non-terminal operation to a late-outcome state. The predicate is
     * the concurrency guard: a request that lost the race must never overwrite
     * a finalized operation with failed/provider_unknown.
     */
    const transitionOperationStatus = async (
      status: 'provider_unknown' | 'failed',
      failureCode: string,
    ) =>
      withCustomerWrite(
        this.database,
        user,
        { organizationHeader: record.organizationId, resource: 'staff' },
        async (tx, scope) => {
          await bindStaffAdminScope(tx, scope);
          const [updated] = await tx
            .update(staffProvisioningOperations)
            .set({ status, failureCode, updatedAt: new Date() })
            .where(
              and(
                eq(staffProvisioningOperations.id, record.id),
                eq(
                  staffProvisioningOperations.organizationId,
                  scope.organizationId,
                ),
                eq(staffProvisioningOperations.actorAuthUserId, user.id),
                inArray(staffProvisioningOperations.status, [
                  'reserved',
                  'principal_created',
                  'provider_unknown',
                ]),
              ),
            )
            .returning();
          return updated ?? null;
        },
      );

    /**
     * Read under the org mutex. Late failures may return reconciliation only
     * for a finalized operation; delivery alone cannot prove creation succeeded.
     */
    const authoritativeOperationResult = async (
      { requireFinalized = false }: { requireFinalized?: boolean } = {},
    ): Promise<{
      operationId: string;
      status: 'provisioned' | 'reconciliation_required';
    }> =>
      withCustomerWrite(
        this.database,
        user,
        { organizationHeader: record.organizationId, resource: 'staff' },
        async (tx, scope) => {
          await bindStaffAdminScope(tx, scope);
          const [current] = await tx
            .select()
            .from(staffProvisioningOperations)
            .where(
              and(
                eq(staffProvisioningOperations.id, record.id),
                eq(
                  staffProvisioningOperations.organizationId,
                  scope.organizationId,
                ),
                eq(staffProvisioningOperations.actorAuthUserId, user.id),
              ),
            )
            .limit(1);
          if (!current) throw new CustomerDomainError('NOT_FOUND');
          if (current.status !== 'finalized') {
            if (requireFinalized)
              throw new CustomerDomainError('BUSINESS_CONFLICT');
            return {
              operationId: current.id,
              status: 'reconciliation_required' as const,
            };
          }
          const [delivery] = await tx
            .select({ status: credentialDeliveryIntents.status })
            .from(credentialDeliveryIntents)
            .where(
              eq(credentialDeliveryIntents.staffOperationId, current.id),
            )
            .orderBy(desc(credentialDeliveryIntents.generation))
            .limit(1);
          return {
            operationId: current.id,
            status:
              delivery?.status === 'sent'
                ? ('provisioned' as const)
                : ('reconciliation_required' as const),
          };
        },
      );

    const { audit, input } = deferred.value();
    const authAdmin = this.authAdmin;
    const mail = this.mail;
    if (!authAdmin || !mail) throw new ServiceUnavailableException();
    const record = operation.row;
    if (!record) throw new CustomerDomainError('INTERNAL_ERROR');
    const organizationId = record.organizationId;

    if (!operation.created) {
      if (record.status === 'finalized')
        return {
          operationId: record.id,
          status: operation.credentialsDelivered
            ? ('provisioned' as const)
            : ('reconciliation_required' as const),
        };
      const lookup = await authAdmin.findPrincipalById(
        record.reservedPrincipalId,
      );
      if (lookup.kind === 'found') {
        if (
          lookup.operationId !== record.id ||
          lookup.principal.email.toLowerCase() !== record.contactEmail
        ) {
          return {
            operationId: record.id,
            status: 'reconciliation_required' as const,
          };
        }
      } else if (
        lookup.kind === 'absent' &&
        record.status !== 'failed'
      ) {
        // A retry uses the exact reserved identity and operation marker. The
        // provider's unique identity/email constraints make concurrent POSTs
        // converge; an email collision is adopted only after a correlated GET.
        const retried = await authAdmin.createPrincipal({
          principalId: record.reservedPrincipalId,
          email: record.contactEmail,
          operationId: record.id,
        });
        let confirmed =
          retried.kind === 'created' &&
          retried.principal.id === record.reservedPrincipalId &&
          retried.principal.email.toLowerCase() === record.contactEmail;
        if (retried.kind === 'email_exists') {
          const concurrent = await authAdmin.findPrincipalById(
            record.reservedPrincipalId,
          );
          confirmed =
            concurrent.kind === 'found' &&
            concurrent.operationId === record.id &&
            concurrent.principal.email.toLowerCase() ===
              record.contactEmail;
        }
        if (!confirmed) {
          if (retried.kind === 'unknown' || retried.kind === 'rejected') {
            await transitionOperationStatus(
              retried.kind === 'unknown' ? 'provider_unknown' : 'failed',
              retried.kind === 'unknown'
                ? 'AUTH_OUTCOME_UNKNOWN'
                : 'AUTH_REJECTED',
            );
          }
          // Re-read: a concurrent request may already have finalized.
          return authoritativeOperationResult();
        }
      } else {
        return {
          operationId: record.id,
          status: 'reconciliation_required' as const,
        };
      }
    } else {
      const created = await authAdmin.createPrincipal({
        principalId: reserved,
        email: input.email,
        operationId,
      });
      if (created.kind === 'email_exists') {
        // A concurrent request may have created the exact reserved identity.
        // Only that correlated principal may be adopted; an unrelated email
        // collision stays fail-closed.
        const correlated = await authAdmin.findPrincipalById(reserved);
        const ours =
          correlated.kind === 'found' &&
          correlated.operationId === operationId &&
          correlated.principal.email.toLowerCase() === input.email;
        if (!ours) {
          await transitionOperationStatus('failed', 'EMAIL_EXISTS');
          return authoritativeOperationResult({ requireFinalized: true });
        }
        // Correlated to this operation: fall through to finalization. If the
        // other request already finalized, finalization returns that outcome.
      } else if (created.kind === 'rejected') {
        await transitionOperationStatus('failed', 'AUTH_REJECTED');
        return authoritativeOperationResult({ requireFinalized: true });
      } else if (created.kind === 'unknown') {
        await transitionOperationStatus(
          'provider_unknown',
          'AUTH_OUTCOME_UNKNOWN',
        );
        return authoritativeOperationResult();
      } else if (
        created.principal.id !== reserved ||
        created.principal.email.toLowerCase() !== input.email
      ) {
        return authoritativeOperationResult();
      }
    }

    const mutationId = randomUUID();
    const finalized = await withCustomerWrite(
      this.database,
      user,
      { organizationHeader: organizationId, resource: 'staff' },
      async (tx, scope) => {
        await bindStaffAdminScope(tx, scope);
        const [current] = await tx
          .select()
          .from(staffProvisioningOperations)
          .where(eq(staffProvisioningOperations.id, record.id))
          .for('update');
        if (
          !current ||
          current.organizationId !== scope.organizationId ||
          current.actorAuthUserId !== user.id
        )
          throw new CustomerDomainError('FORBIDDEN');
        if (current.status === 'finalized') {
          const [delivery] = await tx
            .select({ status: credentialDeliveryIntents.status })
            .from(credentialDeliveryIntents)
            .where(eq(credentialDeliveryIntents.staffOperationId, current.id))
            .orderBy(desc(credentialDeliveryIntents.generation))
            .limit(1);
          return {
            membershipId: null,
            organizationName: '',
            credentialsDelivered: delivery?.status === 'sent',
            deliveryIntentId: null,
          };
        }
        let toRoleName: string | null;
        if (input.rolePreset === 'cashier') {
          const role = await this.loadAssignmentRole(tx, scope.organizationId, current.customRoleId);
          if (!role || !matchesCashierRole(role.storedKeys) ||
            !matchesCashierRole(role.effectivePermissions))
            throw new CustomerDomainError('BUSINESS_CONFLICT');
          toRoleName = role.name;
        } else {
          toRoleName = await this.staffRoleName(tx, scope.organizationId, current.customRoleId);
        }
        const [org] = (await tx.execute(
          sql`SELECT name FROM app.organizations WHERE id = ${scope.organizationId} AND status = 'active'`,
        )) as unknown as Array<{ name: string }>;
        if (!org) throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
        await this.assertAssignmentSites(tx, scope.organizationId, current.siteIds);
        await tx.execute(
          sql`UPDATE private.staff_provisioning_operations SET status = 'principal_created', auth_user_id = ${current.reservedPrincipalId} WHERE id = ${current.id}`,
        );
        // These tables grant INSERT on only the columns this path owns.
        // Drizzle emits DEFAULT for every omitted column, which PostgreSQL
        // still checks against column-level grants, so write the projection out.
        const [membership] = (await tx.execute(sql`
          INSERT INTO app.staff_memberships
            (organization_id, auth_user_id, role, custom_role_id, display_name, contact_email)
          VALUES (${scope.organizationId}, ${current.reservedPrincipalId}, NULL,
            ${current.customRoleId}, ${current.displayName}, ${current.contactEmail})
          RETURNING id
        `)) as unknown as Array<{ id: string }>;
        if (!membership) throw new CustomerDomainError('INTERNAL_ERROR');
        await this.insertSiteAssignments(
          tx,
          scope.organizationId,
          membership.id,
          current.siteIds,
        );
        const now = new Date();
        await tx.execute(sql`
          INSERT INTO private.credential_gates
            (auth_user_id, generation, state, organization_id, staff_operation_id,
             issued_at, expires_at, invalid_before, mutation_id, mutation_kind,
             mutation_status, mutation_generation)
          VALUES (${current.reservedPrincipalId}, 1, 'change_required',
            ${scope.organizationId}, ${current.id}, ${now.toISOString()}::timestamptz,
            ${new Date(now.getTime() + 72 * 60 * 60 * 1000).toISOString()}::timestamptz,
            ${now.toISOString()}::timestamptz, ${mutationId}, 'credential_issue',
            'pending', 1)
        `);
        const deliveryIntentId = randomUUID();
        const leaseExpiresAt = new Date(now.getTime() + 60_000);
        await tx.execute(sql`
          INSERT INTO private.credential_delivery_intents
            (id, auth_user_id, generation, organization_id, staff_operation_id,
             status, attempt, fence, lease_expires_at)
          VALUES (${deliveryIntentId}, ${current.reservedPrincipalId}, 1,
            ${scope.organizationId}, ${current.id}, 'pending', 0, 0,
            ${leaseExpiresAt.toISOString()}::timestamptz)
        `);
        await tx
          .update(staffProvisioningOperations)
          .set({ status: 'finalized', failureCode: null, updatedAt: now })
          .where(eq(staffProvisioningOperations.id, current.id));
        await audit.record(tx, {
          actorAuthUserId: user.id,
          eventType: 'staff.created',
          organizationId: scope.organizationId,
          resourceType: 'staff_membership',
          resourceId: membership.id,
          metadata: {
            operationId: current.id,
            siteCount: current.siteIds.length,
            toRoleName,
            addedSiteIds: current.siteIds,
          },
          history: { category: 'staff' },
        });
        return {
          membershipId: membership.id,
          organizationName: org.name,
          credentialsDelivered: false,
          deliveryIntentId,
        };
      },
    );
    if (finalized.membershipId === null)
      return {
        operationId: record.id,
        status: finalized.credentialsDelivered
          ? ('provisioned' as const)
          : ('reconciliation_required' as const),
      };

    const password = generateTemporaryPassword();
    const authOutcome = await authAdmin.setInitialCredential(
      record.reservedPrincipalId,
      password,
      1,
      record.id,
      mutationId,
    );
    if (authOutcome.kind === 'updated') {
      await withCustomerWrite(
        this.database,
        user,
        { organizationHeader: organizationId, resource: 'staff' },
        async (tx, scope) => {
          await bindStaffAdminScope(tx, scope);
          await tx.execute(
            sql`SELECT set_config('gymtrack.credential_mutation_id', ${mutationId}, true)`,
          );
          const now = new Date();
          await tx
            .update(credentialGates)
            .set({ mutationStatus: 'auth_updated', updatedAt: now })
            .where(
              and(
                eq(credentialGates.authUserId, record.reservedPrincipalId),
                eq(credentialGates.mutationId, mutationId),
                eq(credentialGates.mutationStatus, 'pending'),
              ),
            );
          await tx
            .update(credentialDeliveryIntents)
            .set({ credentialsIssuedAt: now, updatedAt: now })
            .where(
              and(
                eq(credentialDeliveryIntents.id, finalized.deliveryIntentId),
                eq(credentialDeliveryIntents.generation, 1),
                eq(credentialDeliveryIntents.status, 'pending'),
              ),
            );
        },
      );
    }
    const outcome =
      authOutcome.kind === 'updated'
        ? await mail.sendCredential({
            recipient: 'staff',
            to: input.email,
            gymName: finalized.organizationName,
            temporaryPassword: password,
            authUserId: record.reservedPrincipalId,
            generation: 1,
          })
        : null;
    return withCustomerWrite(
      this.database,
      user,
      { organizationHeader: organizationId, resource: 'staff' },
      async (tx, scope) => {
        await bindStaffAdminScope(tx, scope);
        const sent = outcome?.kind === 'sent';
        const credentialsIssued = authOutcome.kind === 'updated';
        const failureCode = sent
          ? null
          : authOutcome.kind === 'unknown'
            ? 'AUTH_UPDATE_UNKNOWN'
            : authOutcome.kind === 'rejected'
              ? 'AUTH_UPDATE_REJECTED'
              : outcome?.kind === 'unknown'
                ? 'MAIL_OUTCOME_UNKNOWN'
                : outcome?.kind === 'unavailable'
                  ? 'MAIL_UNAVAILABLE'
                  : 'MAIL_REJECTED';
        const deliveryStatus = sent
          ? 'sent'
          : failureCode === 'AUTH_UPDATE_UNKNOWN' ||
              failureCode === 'MAIL_OUTCOME_UNKNOWN'
            ? 'unknown'
            : 'failed';
        const now = new Date();
        if (credentialsIssued) {
          await tx.execute(
            sql`SELECT set_config('gymtrack.credential_mutation_id', ${mutationId}, true)`,
          );
          await tx
            .update(credentialGates)
            .set({
              mutationId: null,
              mutationKind: null,
              mutationStatus: null,
              mutationGeneration: null,
              updatedAt: now,
            })
            .where(
              and(
                eq(credentialGates.authUserId, record.reservedPrincipalId),
                eq(credentialGates.mutationId, mutationId),
                eq(credentialGates.mutationStatus, 'auth_updated'),
              ),
            );
        } else {
          await tx
            .update(credentialGates)
            .set({
              mutationStatus:
                authOutcome.kind === 'unknown' ? 'unknown' : 'rejected',
              updatedAt: now,
            })
            .where(
              and(
                eq(credentialGates.authUserId, record.reservedPrincipalId),
                eq(credentialGates.mutationId, mutationId),
              ),
            );
        }
        const [updatedIntent] = await tx
          .update(credentialDeliveryIntents)
          .set({
            status: deliveryStatus,
            failureCode,
            leaseExpiresAt: null,
            credentialsIssuedAt: credentialsIssued ? now : null,
            sentAt: sent ? now : null,
            updatedAt: now,
          })
          .where(
            and(
              eq(credentialDeliveryIntents.id, finalized.deliveryIntentId),
              eq(credentialDeliveryIntents.generation, 1),
              eq(credentialDeliveryIntents.status, 'pending'),
            ),
          )
          .returning({ id: credentialDeliveryIntents.id });
        if (updatedIntent) {
          await audit.record(tx, {
            actorAuthUserId: user.id,
            eventType: 'credential.delivery_recorded',
            organizationId: scope.organizationId,
            resourceType: 'credential_delivery',
            resourceId: finalized.deliveryIntentId,
            metadata: {
              generation: 1,
              status: deliveryStatus,
              ...(failureCode ? { failureCode } : {}),
            },
          });
        }
        const [current] = await tx
          .select({ id: staffProvisioningOperations.id, status: staffProvisioningOperations.status })
          .from(staffProvisioningOperations)
          .where(
            and(
              eq(staffProvisioningOperations.id, record.id),
              eq(staffProvisioningOperations.organizationId, scope.organizationId),
              eq(staffProvisioningOperations.actorAuthUserId, user.id),
            ),
          )
          .limit(1);
        if (!current) throw new CustomerDomainError('NOT_FOUND');
        if (current.status !== 'finalized') {
          return { operationId: current.id, status: 'reconciliation_required' as const };
        }
        if (updatedIntent) {
          return {
            operationId: current.id,
            status: sent ? ('provisioned' as const) : ('reconciliation_required' as const),
          };
        }
        const [latestDelivery] = await tx
          .select({ status: credentialDeliveryIntents.status })
          .from(credentialDeliveryIntents)
          .where(eq(credentialDeliveryIntents.staffOperationId, current.id))
          .orderBy(desc(credentialDeliveryIntents.generation))
          .limit(1);
        return {
          operationId: current.id,
          status: latestDelivery?.status === 'sent'
            ? ('provisioned' as const)
            : ('reconciliation_required' as const),
        };
      },
    );
  }

  async resetCashPin(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    rawStaffMembershipId: unknown,
  ): Promise<{ reset: boolean }> {
    const deferred = deferredInput(() => ({ staffMembershipId: uuid(rawStaffMembershipId) }));
    return withCustomerWrite(
      this.database,
      user,
      { organizationHeader, resource: 'staff' },
      async (tx, scope) => {
        const { staffMembershipId } = deferred.value();
        await bindStaffAdminScope(tx, scope);
        const [member] = await tx
          .select({ authUserId: staffMemberships.authUserId })
          .from(staffMemberships)
          .where(
            and(
              eq(staffMemberships.organizationId, scope.organizationId),
              eq(staffMemberships.id, staffMembershipId),
              isNull(staffMemberships.revokedAt),
            ),
          );
        if (!member) throw new CustomerDomainError('NOT_FOUND');
        const removed = await tx.execute(
          sql`DELETE FROM private.staff_cash_pins
            WHERE organization_id = ${scope.organizationId}
              AND auth_user_id = ${member.authUserId}
            RETURNING auth_user_id`,
        );
        if (removed.length > 0) {
          await recordAuditEvent(tx, {
            actorAuthUserId: user.id,
            eventType: 'staff.cash_pin_reset',
            organizationId: scope.organizationId,
            resourceType: 'staff_membership',
            resourceId: staffMembershipId,
            history: { category: 'staff' },
          });
        }
        return { reset: true };
      },
      deferred.validate,
    );
  }

  /**
   * Deactivate a Manager staff account in the caller's own organization.
   *
   * Access is stopped by setting `revoked_at`, the signal `resolveScope`, the
   * me-context read and every staff-scoped RLS policy already honor, so a
   * still-valid JWT is denied on its next protected request. The write and its
   * audit event share one transaction and one organization mutex.
   */
  async deactivate(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    rawStaffMembershipId: unknown,
  ): Promise<DeactivateStaffOutcome> {
    const deferred = deferredInput(() => ({ staffMembershipId: uuid(rawStaffMembershipId) }));
    return withCustomerWrite(
      this.database,
      user,
      { organizationHeader, resource: 'staff' },
      async (tx, scope) => {
        const { staffMembershipId } = deferred.value();
        await bindStaffAdminScope(tx, scope);
        const [existing] = await tx
          .select()
          .from(staffMemberships)
          .where(
            and(
              eq(staffMemberships.organizationId, scope.organizationId),
              eq(staffMemberships.id, staffMembershipId),
            ),
          );
        if (!existing) throw new CustomerDomainError('NOT_FOUND');

        // Self / sole protected Owner: an organization has at most one active
        // Owner, so an Owner row in the caller's own organization is the
        // caller. It is refused here and again by the RLS policy's
        // `role IS DISTINCT FROM 'owner'` condition. Round 1 Q12/Q13: no
        // transfer.
        if (existing.role === 'owner')
          throw new CustomerDomainError('FORBIDDEN');

        // Already deactivated: a safe no-op with the same observable outcome.
        if (existing.revokedAt !== null) {
          return {
            staff: await this.materialize(tx, scope.organizationId, existing),
            changed: false,
          };
        }

        // Deactivation targets every non-Owner staff row (legacy Manager and
        // custom-role alike). The predicate is NULL-safe: custom-role staff
        // carry `role IS NULL`, and `role <> 'owner'` would evaluate to NULL for
        // them, silently matching zero rows and reporting a misleading
        // `changed: false`. The RLS policy uses the same `IS DISTINCT FROM`
        // predicate, so the application and database agree.
        const [updated] = await tx
          .update(staffMemberships)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(staffMemberships.organizationId, scope.organizationId),
              eq(staffMemberships.id, staffMembershipId),
              sql`${staffMemberships.role} IS DISTINCT FROM 'owner'`,
              isNull(staffMemberships.revokedAt),
            ),
          )
          .returning();

        if (!updated) {
          // A concurrent deactivation won the row. Re-read and report the same
          // terminal state instead of failing or re-enabling access.
          const [current] = await tx
            .select()
            .from(staffMemberships)
            .where(
              and(
                eq(staffMemberships.organizationId, scope.organizationId),
                eq(staffMemberships.id, staffMembershipId),
              ),
            );
          if (!current) throw new CustomerDomainError('NOT_FOUND');
          return {
            staff: await this.materialize(tx, scope.organizationId, current),
            changed: false,
          };
        }

        await recordAuditEvent(tx, {
          actorAuthUserId: user.id,
          eventType: 'staff_membership.deactivated',
          organizationId: scope.organizationId,
          resourceType: 'staff_membership',
          resourceId: updated.id,
          metadata: { role: updated.role },
          history: { category: 'staff' },
        });

        return {
          staff: await this.materialize(tx, scope.organizationId, updated),
          changed: true,
        };
      },
      deferred.validate,
    );
  }

  /**
   * Read-only preview of one exact reassignment. The intent binds the actor,
   * gym, target membership revision, proposed role, desired sites and the
   * role's stored permission digest for a short window. Nothing about the
   * membership changes here.
   */
  async previewAssignment(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    rawStaffMembershipId: unknown,
    body: unknown,
  ): Promise<StaffAssignmentPreview> {
    const deferred = deferredInput(() => ({
      staffMembershipId: uuid(rawStaffMembershipId),
      input: updateStaffAssignment(body),
    }));
    return withCustomerWrite(
      this.database,
      user,
      { organizationHeader, resource: 'staff' },
      async (tx, scope) => {
        const { staffMembershipId, input } = deferred.value();
        await bindStaffAdminScope(tx, scope);
        const [membership] = await tx
          .select()
          .from(staffMemberships)
          .where(
            and(
              eq(staffMemberships.organizationId, scope.organizationId),
              eq(staffMemberships.id, staffMembershipId),
            ),
          )
          .limit(1);
        if (!membership) throw new CustomerDomainError('NOT_FOUND');
        this.assertReassignable(membership);
        const proposed = await this.loadAssignmentRole(
          tx,
          scope.organizationId,
          input.customRoleId,
        );
        if (!proposed) throw new CustomerDomainError('NOT_FOUND');
        await this.assertAssignmentSites(
          tx,
          scope.organizationId,
          input.siteIds,
        );
        const currentSiteIds = (
          await loadActiveSiteIds(tx, scope.organizationId, [membership.id])
        ).get(membership.id) ?? [];
        const current = await this.loadAssignmentRole(
          tx,
          scope.organizationId,
          membership.customRoleId as string,
        );
        if (!current) throw new CustomerDomainError('NOT_FOUND');
        const addedSiteIds = input.siteIds.filter(
          (siteId) => !currentSiteIds.includes(siteId),
        );
        const removedSiteIds = currentSiteIds.filter(
          (siteId) => !input.siteIds.includes(siteId),
        );
        const effectiveAdded = proposed.effectivePermissions.filter(
          (key) => !current.effectivePermissions.includes(key),
        );
        const effectiveRemoved = current.effectivePermissions.filter(
          (key) => !proposed.effectivePermissions.includes(key),
        );
        const intent = randomUUID();
        const [saved] = (await tx.execute(sql`
          INSERT INTO private.staff_assignment_edit_intents
            (id, organization_id, staff_membership_id, actor_auth_user_id,
             source_revision, custom_role_id, site_ids, role_permission_fingerprint)
          VALUES (${intent}, ${scope.organizationId}, ${membership.id}, ${user.id},
            ${membership.assignmentRevision}, ${proposed.id},
            ${sql`ARRAY[${sql.join(input.siteIds.map((siteId) => sql`${siteId}::uuid`), sql`, `)}]::uuid[]`},
            ${staffAssignmentRolePairFingerprint(current.storedKeys, proposed.storedKeys)})
          RETURNING to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at
        `)) as unknown as Array<{ expires_at: string }>;
        if (typeof saved?.expires_at !== 'string')
          throw new CustomerDomainError('INTERNAL_ERROR');
        return {
          staffMembershipId: membership.id,
          organizationId: scope.organizationId,
          sourceRevision: membership.assignmentRevision,
          currentRole: this.assignmentRoleView(current),
          proposedRole: this.assignmentRoleView(proposed),
          currentSiteIds,
          proposedSiteIds: input.siteIds,
          addedSiteIds,
          removedSiteIds,
          effectiveAdded,
          effectiveRemoved,
          intent,
          expiresAt: saved.expires_at,
        };
      },
      deferred.validate,
    );
  }

  /**
   * Apply the exact reviewed proposal. A stale revision, a changed role
   * permission set, an expired/consumed intent, a revoked target or a
   * protected Owner cannot mutate anything.
   */
  async confirmAssignment(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    rawStaffMembershipId: unknown,
    body: unknown,
  ): Promise<UpdateStaffAssignmentOutcome> {
    const deferred = deferredInput(() => ({
      staffMembershipId: uuid(rawStaffMembershipId),
      intent: confirmStaffAssignment(body).intent,
    }));
    return withCustomerWrite(
      this.database,
      user,
      { organizationHeader, resource: 'staff' },
      async (tx, scope) => {
        const { staffMembershipId, intent } = deferred.value();
        await bindStaffAdminScope(tx, scope);
        const [reviewed] = (await tx.execute(sql`
          SELECT id, source_revision, custom_role_id, to_jsonb(site_ids) AS site_ids, role_permission_fingerprint
          FROM private.staff_assignment_edit_intents
          WHERE id = ${intent} AND organization_id = ${scope.organizationId}
            AND staff_membership_id = ${staffMembershipId}
            AND actor_auth_user_id = ${user.id}
            AND consumed_at IS NULL AND expires_at > clock_timestamp()
          FOR UPDATE
        `)) as unknown as Array<{
          id: string;
          source_revision: number;
          custom_role_id: string;
          site_ids: string[];
          role_permission_fingerprint: string;
        }>;
        if (!reviewed) throw new CustomerDomainError('BUSINESS_CONFLICT');
        const [membership] = await tx
          .select()
          .from(staffMemberships)
          .where(
            and(
              eq(staffMemberships.organizationId, scope.organizationId),
              eq(staffMemberships.id, staffMembershipId),
            ),
          )
          .for('update');
        if (!membership) throw new CustomerDomainError('NOT_FOUND');
        this.assertReassignable(membership);
        if (membership.assignmentRevision !== reviewed.source_revision)
          throw new CustomerDomainError('BUSINESS_CONFLICT');
        const proposed = await this.loadAssignmentRole(
          tx,
          scope.organizationId,
          reviewed.custom_role_id,
        );
        if (!proposed) throw new CustomerDomainError('NOT_FOUND');
        const currentRole = await this.loadAssignmentRole(
          tx,
          scope.organizationId,
          membership.customRoleId as string,
        );
        if (!currentRole) throw new CustomerDomainError('BUSINESS_CONFLICT');
        if (
          staffAssignmentRolePairFingerprint(
            currentRole.storedKeys,
            proposed.storedKeys,
          ) !== reviewed.role_permission_fingerprint
        )
          throw new CustomerDomainError('BUSINESS_CONFLICT');
        const proposedSiteIds = [...reviewed.site_ids];
        await this.assertAssignmentSites(
          tx,
          scope.organizationId,
          proposedSiteIds,
        );
        const currentSiteIds = (
          await loadActiveSiteIds(tx, scope.organizationId, [membership.id])
        ).get(membership.id) ?? [];
        const addedSiteIds = proposedSiteIds.filter(
          (siteId) => !currentSiteIds.includes(siteId),
        );
        const removedSiteIds = currentSiteIds.filter(
          (siteId) => !proposedSiteIds.includes(siteId),
        );
        const changed =
          membership.customRoleId !== proposed.id ||
          addedSiteIds.length > 0 ||
          removedSiteIds.length > 0;
        const now = new Date();
        if (!changed) {
          await tx
            .update(staffAssignmentEditIntents)
            .set({ consumedAt: now })
            .where(eq(staffAssignmentEditIntents.id, reviewed.id));
          return {
            staff: await this.materialize(tx, scope.organizationId, membership),
            changed: false,
          };
        }
        const [updated] = await tx
          .update(staffMemberships)
          .set({
            customRoleId: proposed.id,
            assignmentRevision: membership.assignmentRevision + 1,
          })
          .where(
            and(
              eq(staffMemberships.organizationId, scope.organizationId),
              eq(staffMemberships.id, membership.id),
              eq(staffMemberships.assignmentRevision, reviewed.source_revision),
            ),
          )
          .returning();
        if (!updated) throw new CustomerDomainError('BUSINESS_CONFLICT');
        if (removedSiteIds.length > 0) {
          await tx
            .update(siteAssignments)
            .set({ revokedAt: now })
            .where(
              and(
                eq(siteAssignments.organizationId, scope.organizationId),
                eq(siteAssignments.staffMembershipId, membership.id),
                inArray(siteAssignments.siteId, removedSiteIds),
                isNull(siteAssignments.revokedAt),
              ),
            );
        }
        await this.insertSiteAssignments(
          tx,
          scope.organizationId,
          membership.id,
          addedSiteIds,
        );
        await tx
          .update(staffAssignmentEditIntents)
          .set({ consumedAt: now })
          .where(eq(staffAssignmentEditIntents.id, reviewed.id));
        await this.audit?.record(tx, {
          actorAuthUserId: user.id,
          eventType: 'staff.assignment_changed',
          organizationId: scope.organizationId,
          resourceType: 'staff_membership',
          resourceId: membership.id,
          metadata: {
            fromRoleId: membership.customRoleId,
            toRoleId: proposed.id,
            fromRoleName: currentRole.name,
            toRoleName: proposed.name,
            addedSiteIds,
            removedSiteIds,
            sourceRevision: reviewed.source_revision,
            assignmentRevision: membership.assignmentRevision + 1,
          },
          history: { category: 'staff' },
        });
        return {
          staff: await this.materialize(tx, scope.organizationId, updated),
          changed: true,
        };
      },
      deferred.validate,
    );
  }

  /** Only a live custom-role employee can be reassigned; no legacy conversion. */
  private assertReassignable(membership: StaffMembershipRow): void {
    if (membership.role === 'owner') throw new CustomerDomainError('FORBIDDEN');
    if (membership.revokedAt !== null)
      throw new CustomerDomainError('BUSINESS_CONFLICT');
    if (membership.customRoleId === null)
      throw new CustomerDomainError('BUSINESS_CONFLICT');
  }

  private async insertSiteAssignments(
    tx: DatabaseTransaction,
    organizationId: string,
    staffMembershipId: string,
    siteIds: readonly string[],
  ): Promise<void> {
    if (siteIds.length === 0) return;
    await tx.execute(sql`
      INSERT INTO app.site_assignments (organization_id, staff_membership_id, site_id)
      VALUES ${sql.join(
        siteIds.map(
          (siteId) => sql`(${organizationId}, ${staffMembershipId}, ${siteId})`,
        ),
        sql`, `,
      )}
    `);
  }

  private async staffRoleName(
    tx: DatabaseTransaction,
    organizationId: string,
    roleId: string,
  ): Promise<string> {
    const [role] = await tx.select({ name: staffRoles.name }).from(staffRoles)
      .where(and(eq(staffRoles.organizationId, organizationId), eq(staffRoles.id, roleId)))
      .limit(1);
    if (!role) throw new CustomerDomainError('NOT_FOUND');
    return role.name;
  }

  private async resolveCashierRole(
    tx: DatabaseTransaction,
    audit: AdminAuditService,
    actorAuthUserId: string,
    organizationId: string,
    siteIds: readonly string[],
  ): Promise<string> {
    if (siteIds.length === 0) throw new CustomerDomainError('VALIDATION_ERROR');
    if (cashierRolePreset.permissionKeys.some((key) =>
      !permissionCatalog[key].grantable || !isImplementedAction(key) || !this.rollout.isActionEnabled(key),
    )) throw new CustomerDomainError('BUSINESS_CONFLICT');

    const [existing] = await tx.select({ id: staffRoles.id }).from(staffRoles)
      .where(and(
        eq(staffRoles.organizationId, organizationId),
        sql`lower(btrim(${staffRoles.name})) = lower(${cashierRolePreset.name})`,
      ))
      .limit(1);
    if (existing) {
      const role = await this.loadAssignmentRole(tx, organizationId, existing.id);
      if (!role || !matchesCashierRole(role.storedKeys))
        throw new CustomerDomainError('BUSINESS_CONFLICT');
      return existing.id;
    }
    const role = await insertStaffRole(tx, audit, actorAuthUserId, organizationId, {
      name: cashierRolePreset.name,
      permissions: [...cashierRolePreset.permissionKeys],
    });
    return role.id;
  }

  private async assertAssignmentSites(
    tx: DatabaseTransaction,
    organizationId: string,
    siteIds: readonly string[],
  ): Promise<void> {
    if (siteIds.length === 0) return;
    const rows = await tx
      .select({ id: sites.id })
      .from(sites)
      .where(and(eq(sites.organizationId, organizationId), inArray(sites.id, siteIds)));
    const available = new Set(rows.map((row) => row.id));
    if (siteIds.some((siteId) => !available.has(siteId)))
      throw new CustomerDomainError('VALIDATION_ERROR');
  }

  private async loadAssignmentRole(
    tx: DatabaseTransaction,
    organizationId: string,
    roleId: string,
  ): Promise<
    (StaffAssignmentRole & { storedKeys: string[] }) | null
  > {
    const [role] = await tx
      .select({ id: staffRoles.id, name: staffRoles.name })
      .from(staffRoles)
      .where(
        and(
          eq(staffRoles.id, roleId),
          eq(staffRoles.organizationId, organizationId),
        ),
      )
      .limit(1);
    if (!role) return null;
    const rows = await tx
      .select({ key: staffRolePermissions.permissionKey })
      .from(staffRolePermissions)
      .where(eq(staffRolePermissions.staffRoleId, role.id));
    const stored = rows.map((row) => row.key).sort();
    const effectivePermissions = stored.filter(
      (key) =>
        isPermissionKey(key) &&
        permissionCatalog[key].grantable &&
        this.rollout.isActionEnabled(key),
    );
    return {
      id: role.id,
      name: role.name,
      effectivePermissions,
      storedKeys: stored,
    };
  }

  private assignmentRoleView(
    role: StaffAssignmentRole & { storedKeys: string[] },
  ): StaffAssignmentRole {
    return {
      id: role.id,
      name: role.name,
      effectivePermissions: [...role.effectivePermissions],
    };
  }

  private async materialize(
    tx: DatabaseTransaction,
    organizationId: string,
    row: StaffMembershipRow,
  ): Promise<StaffMember> {
    const siteIds = await loadActiveSiteIds(tx, organizationId, [row.id]);
    return toStaffMember(row, siteIds.get(row.id) ?? []);
  }
}
