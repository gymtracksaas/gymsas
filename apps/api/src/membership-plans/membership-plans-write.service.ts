import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { DatabaseService } from '../database/database.service.js';
import { membershipPlans } from '../database/schema/membership-plans.schema.js';
import type { CreateMembershipPlan, PatchMembershipPlan } from '../customer-domain/contracts/requests.js';
import { type MembershipPlan, toMembershipPlan } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { membershipPlanInsert, membershipPlanUpdate } from '../customer-domain/persistence/customer-write.js';
import { customerPredicate, withCustomerWrite } from '../customer-domain/scope/customer-scope.js';

@Injectable()
export class MembershipPlansWriteService {
  constructor(private readonly database: DatabaseService) {}

  async create(user: AuthenticatedUser, organizationId: string, input: CreateMembershipPlan): Promise<MembershipPlan> {
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader: organizationId, resource: 'membership-plans',
      }, async (tx, scope) => {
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
      });
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async patch(user: AuthenticatedUser, organizationId: string, planId: string, patch: PatchMembershipPlan): Promise<MembershipPlan> {
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader: organizationId, resource: 'membership-plans',
      }, async (tx, scope) => {
        const [row] = await tx.update(membershipPlans).set(membershipPlanUpdate(patch, new Date()))
          .where(and(customerPredicate(scope, membershipPlans), eq(membershipPlans.id, planId)))
          .returning();
        if (!row) throw new CustomerDomainError('NOT_FOUND');
        return toMembershipPlan(row);
      });
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
