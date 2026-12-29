import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import { historyChanges, type HistoryChange } from '../admin-provisioning/history-changes.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { membershipPlans } from '../database/schema/membership-plans.schema.js';
import type { CreateMembershipPlan } from '../customer-domain/contracts/requests.js';
import { type MembershipPlan, toMembershipPlan } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { membershipPlanInsert, membershipPlanUpdate } from '../customer-domain/persistence/customer-write.js';
import { customerPredicate, deferredInput, withCustomerWrite } from '../customer-domain/scope/customer-scope.js';
import { createPlan, patchPlan } from '../customer-domain/validation/resources.js';
import { uuid } from '../customer-domain/validation/scalars.js';

const recordedPlanFields = {
  name: membershipPlans.name,
  description: membershipPlans.description,
  durationMonths: membershipPlans.durationMonths,
  price: membershipPlans.price,
  currency: membershipPlans.currency,
  isActive: membershipPlans.isActive,
};

type RecordedPlan = Pick<typeof membershipPlans.$inferSelect, keyof typeof recordedPlanFields>;

function recordedPlan({ name, description, durationMonths, price, currency, isActive }: RecordedPlan) {
  return { name, description, durationMonths, price, currency, isActive };
}

async function recordPlanChange(
  tx: DatabaseTransaction,
  user: AuthenticatedUser,
  eventType: 'membership_plan.created' | 'membership_plan.updated',
  plan: { id: string; organizationId: string; name: string },
  changes: Record<string, HistoryChange>,
): Promise<void> {
  if (Object.keys(changes).length === 0) return;
  await recordAuditEvent(tx, {
    actorAuthUserId: user.id,
    eventType,
    organizationId: plan.organizationId,
    resourceType: 'membership_plan',
    resourceId: plan.id,
    metadata: { name: plan.name, changes },
    history: { category: 'plan' },
  });
}

@Injectable()
export class MembershipPlansWriteService {
  constructor(private readonly database: DatabaseService) {}

  async create(user: AuthenticatedUser, organizationHeader: unknown, body: unknown): Promise<MembershipPlan> {
    const deferred = deferredInput(() => createPlan(body));
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader, resource: 'membership-plans',
      }, async (tx, scope) => {
        const input: CreateMembershipPlan = deferred.value();
        const values = membershipPlanInsert(scope.organizationId, input);
        const [row] = await tx.execute<typeof membershipPlans.$inferSelect>(sql`
          INSERT INTO app.membership_plans (
            organization_id, name, description, duration_months, price, currency, is_active
          ) VALUES (
            ${values.organizationId}, ${values.name}, ${values.description},
            ${values.durationMonths}, ${values.price}, ${values.currency}, ${values.isActive}
          )
          RETURNING
            id,
            organization_id AS "organizationId",
            name,
            description,
            duration_months AS "durationMonths",
            price,
            currency,
            is_active AS "isActive",
            calendar_rule_id AS "calendarRuleId",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
        `);
        if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
        await recordPlanChange(tx, user, 'membership_plan.created', row, historyChanges(null, recordedPlan(row)));
        return toMembershipPlan({
          ...row,
          createdAt: new Date(row.createdAt),
          updatedAt: new Date(row.updatedAt),
        });
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async patch(user: AuthenticatedUser, organizationHeader: unknown, rawPlanId: unknown, body: unknown): Promise<MembershipPlan> {
    const deferred = deferredInput(() => ({ planId: uuid(rawPlanId), patch: patchPlan(body) }));
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader, resource: 'membership-plans',
      }, async (tx, scope) => {
        const { planId, patch } = deferred.value();
        const [previous] = await tx.select(recordedPlanFields).from(membershipPlans)
          .where(and(customerPredicate(scope, membershipPlans), eq(membershipPlans.id, planId)));
        if (!previous) throw new CustomerDomainError('NOT_FOUND');
        const [row] = await tx.update(membershipPlans).set(membershipPlanUpdate(patch, new Date()))
          .where(and(customerPredicate(scope, membershipPlans), eq(membershipPlans.id, planId)))
          .returning();
        if (!row) throw new CustomerDomainError('NOT_FOUND');
        await recordPlanChange(tx, user, 'membership_plan.updated', row, historyChanges(recordedPlan(previous), recordedPlan(row)));
        return toMembershipPlan(row);
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
