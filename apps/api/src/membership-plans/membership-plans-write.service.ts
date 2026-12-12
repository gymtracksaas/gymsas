import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { DatabaseService } from '../database/database.service.js';
import { membershipPlans } from '../database/schema/membership-plans.schema.js';
import type { CreateMembershipPlan } from '../customer-domain/contracts/requests.js';
import { type MembershipPlan, toMembershipPlan } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { membershipPlanInsert, membershipPlanUpdate } from '../customer-domain/persistence/customer-write.js';
import { customerPredicate, deferredInput, withCustomerWrite } from '../customer-domain/scope/customer-scope.js';
import { createPlan, patchPlan } from '../customer-domain/validation/resources.js';
import { uuid } from '../customer-domain/validation/scalars.js';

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
        // Runtime INSERT is column-limited; let PostgreSQL supply id and timestamps.
        const [inserted] = await tx.execute(sql`
          INSERT INTO app.membership_plans (
            organization_id, name, description, duration_months, price, currency, is_active
          ) VALUES (
            ${values.organizationId}, ${values.name}, ${values.description},
            ${values.durationMonths}, ${values.price}, ${values.currency}, ${values.isActive}
          ) RETURNING id
        `);
        const planId = inserted?.['id'];
        if (typeof planId !== 'string') throw new CustomerDomainError('INTERNAL_ERROR');
        const [row] = await tx.select().from(membershipPlans).where(and(
          customerPredicate(scope, membershipPlans), eq(membershipPlans.id, planId),
        ));
        if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
        return toMembershipPlan(row);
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
        const [row] = await tx.update(membershipPlans).set(membershipPlanUpdate(patch, new Date()))
          .where(and(customerPredicate(scope, membershipPlans), eq(membershipPlans.id, planId)))
          .returning();
        if (!row) throw new CustomerDomainError('NOT_FOUND');
        return toMembershipPlan(row);
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
