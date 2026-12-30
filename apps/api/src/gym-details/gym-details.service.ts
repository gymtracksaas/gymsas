import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { historyChanges } from '../admin-provisioning/history-changes.js';
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import {
  resolveScope,
  withCustomerWrite,
} from '../customer-domain/scope/customer-scope.js';
import { DatabaseService, type IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { organizations } from '../database/schema/organizations.schema.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import {
  defaultInsuranceSettings,
  parseInsuranceSettings,
  parseGymDetailsUpdate,
  type InsuranceSettings,
  type GymDetails,
} from './gym-details.validation.js';

const insuranceProjection = sql<InsuranceSettings>`COALESCE((SELECT jsonb_build_object(
  'enabled', insurance.enabled, 'kind', insurance.kind, 'priceMinor', insurance.price_minor::text,
  'required', insurance.required
) FROM app.organization_insurance_settings AS insurance WHERE insurance.organization_id = ${organizations.id}),
  ${JSON.stringify(defaultInsuranceSettings)}::jsonb)`;

const detailsColumns = {
  id: organizations.id,
  name: organizations.name,
  phone: organizations.phone,
  email: organizations.email,
  address: organizations.address,
  logoVersion: organizations.logoVersion,
};

@Injectable()
export class GymDetailsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  async get(
    user: AuthenticatedUser | undefined,
    resolveOrganizationId: () => string,
    budget?: IdentityReadBudget,
  ): Promise<GymDetails> {
    if (!user) throw new CustomerDomainError('UNAUTHENTICATED');
    const gate = new CredentialGateService(this.database);
    try {
      return await gate.withAllowedIdentityRead(
        user,
        async (tx) => {
          const organizationId = resolveOrganizationId();
          const scope = await resolveScope(tx, user.id, organizationId);
          if (scope.role !== 'owner') {
            throw new CustomerDomainError('FORBIDDEN');
          }
          if (budget) await reserveReadStatement(tx, budget);
          const [row] = await runObservedDatabaseTransaction('gym_details_read', () =>
            tx
              .select({ ...detailsColumns, insurance: insuranceProjection })
              .from(organizations)
              .where(eq(organizations.id, scope.organizationId)),
          );
          if (!row) throw new CustomerDomainError('NOT_FOUND');
          return row;
        },
        budget,
      );
    } catch (error) {
      if (error instanceof CustomerDomainError || error instanceof CredentialGateReadException) {
        throw error;
      }
      throw translateCustomerDatabaseError(error);
    }
  }

  async updateInsurance(
    user: AuthenticatedUser | undefined,
    organizationHeader: unknown,
    body: unknown,
  ): Promise<InsuranceSettings> {
    if (!user) throw new CustomerDomainError('UNAUTHENTICATED');
    try {
      return await withCustomerWrite(this.database, user,
        { organizationHeader, resource: 'sites', rbacRollout: this.rollout },
        async (tx, scope) => {
          if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN');
          const next = parseInsuranceSettings(body);
          const [row] = await tx.select({ insurance: insuranceProjection }).from(organizations)
            .where(eq(organizations.id, scope.organizationId));
          if (!row) throw new CustomerDomainError('NOT_FOUND');
          const before = row.insurance;
          const terms = (settings: InsuranceSettings) => ({
            insuranceEnabled: settings.enabled, insuranceKind: settings.kind,
            insurancePriceMinor: settings.priceMinor, insuranceRequired: settings.required,
          });
          const changes = historyChanges(terms(before), terms(next));
          if (Object.keys(changes).length === 0) return before;
          await tx.execute(sql`INSERT INTO app.organization_insurance_settings
            (organization_id, enabled, kind, price_minor, required)
            VALUES (${scope.organizationId}, ${next.enabled}, ${next.kind}, ${next.priceMinor}, ${next.required})
            ON CONFLICT (organization_id) DO UPDATE SET enabled = excluded.enabled, kind = excluded.kind,
              price_minor = excluded.price_minor, required = excluded.required`);
          await recordAuditEvent(tx, {
            actorAuthUserId: user.id, eventType: 'settings.insurance_updated',
            organizationId: scope.organizationId, resourceType: 'organization', resourceId: scope.organizationId,
            metadata: { changes }, history: { category: 'settings' },
          });
          return next;
        });
    } catch (error) {
      if (error instanceof CustomerDomainError) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async update(
    user: AuthenticatedUser | undefined,
    organizationHeader: unknown,
    body: unknown,
  ): Promise<GymDetails> {
    if (!user) throw new CustomerDomainError('UNAUTHENTICATED');
    try {
      return await withCustomerWrite(
        this.database,
        user,
        { organizationHeader, resource: 'sites', rbacRollout: this.rollout },
        async (tx, scope) => {
          if (scope.role !== 'owner') {
            throw new CustomerDomainError('FORBIDDEN');
          }
          const parsed = parseGymDetailsUpdate(body);
          const [before] = await tx
            .select(detailsColumns)
            .from(organizations)
            .where(eq(organizations.id, scope.organizationId))
            .for('update');
          if (!before) throw new CustomerDomainError('NOT_FOUND');

          const [updated] = await tx
            .update(organizations)
            .set({
              name: parsed.name,
              phone: parsed.phone !== undefined ? parsed.phone : before.phone,
              address: parsed.address !== undefined ? parsed.address : before.address,
              updatedAt: new Date(),
            })
            .where(eq(organizations.id, scope.organizationId))
            .returning(detailsColumns);
          if (!updated) throw new CustomerDomainError('NOT_FOUND');

          if (before.name !== updated.name) {
            await recordAuditEvent(tx, {
              actorAuthUserId: user.id,
              eventType: 'settings.organization_updated',
              organizationId: scope.organizationId,
              resourceType: 'organization',
              resourceId: scope.organizationId,
              metadata: {
                name: updated.name,
                changes: {
                  name: { from: before.name, to: updated.name },
                },
              },
              history: { category: 'settings' },
            });
          }

          return updated;
        },
      );
    } catch (error) {
      if (error instanceof CustomerDomainError) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }
}
