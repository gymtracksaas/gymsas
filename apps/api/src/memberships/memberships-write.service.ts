import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import type {
  CreateMembership,
  PatchMembership,
} from '../customer-domain/contracts/requests.js';
import {
  type Membership,
  toMembership,
} from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import {
  membershipInsert,
  membershipUpdate,
} from '../customer-domain/persistence/customer-write.js';
import {
  customerPredicate,
  withCustomerWrite,
} from '../customer-domain/scope/customer-scope.js';
import { mergedMembershipDates } from '../customer-domain/validation/resources.js';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import {
  customers,
  membershipPlans,
  membershipPeriods,
  memberships,
} from '../database/schema/index.js';

async function assertAgreementCorrection(
  tx: DatabaseTransaction,
  organizationId: string,
  membershipId: string,
  current: { planId: string; startDate: string; endDate: string },
  patch: PatchMembership,
): Promise<void> {
  const changesAgreement =
    (patch.planId !== undefined && patch.planId !== current.planId) ||
    (patch.startDate !== undefined && patch.startDate !== current.startDate) ||
    (patch.endDate !== undefined && patch.endDate !== current.endDate);
  if (!changesAgreement) return;
  const [period] = await tx
    .select({ id: membershipPeriods.id })
    .from(membershipPeriods)
    .where(
      and(
        eq(membershipPeriods.organizationId, organizationId),
        eq(membershipPeriods.membershipId, membershipId),
      ),
    )
    .limit(1);
  if (period) throw new CustomerDomainError('BUSINESS_CONFLICT');
}

@Injectable()
export class MembershipsWriteService {
  constructor(private readonly database: DatabaseService) {}

  async create(
    user: AuthenticatedUser,
    organizationId: string,
    input: CreateMembership,
  ): Promise<Membership> {
    try {
      return await withCustomerWrite(
        this.database,
        user,
        {
          organizationHeader: organizationId,
          resource: 'memberships',
          siteId: input.siteId,
        },
        async (tx, scope) => {
          const [member] = await tx
            .select({
              id: customers.id,
              siteId: customers.siteId,
              status: customers.status,
            })
            .from(customers)
            .where(
              and(
                customerPredicate(scope, customers),
                eq(customers.id, input.memberId),
              ),
            );

          if (!member) {
            throw new CustomerDomainError('NOT_FOUND');
          }

          if (member.siteId !== input.siteId) {
            throw new CustomerDomainError('BUSINESS_CONFLICT');
          }

          if (member.status !== 'active') {
            throw new CustomerDomainError('BUSINESS_CONFLICT');
          }

          const [plan] = await tx
            .select({
              id: membershipPlans.id,
              isActive: membershipPlans.isActive,
            })
            .from(membershipPlans)
            .where(
              and(
                customerPredicate(scope, membershipPlans),
                eq(membershipPlans.id, input.planId),
              ),
            );

          if (!plan) {
            throw new CustomerDomainError('NOT_FOUND');
          }

          if (!plan.isActive) {
            throw new CustomerDomainError('BUSINESS_CONFLICT');
          }

          const values = membershipInsert(scope.organizationId, input);

          const [inserted] = await tx.execute(sql`
            INSERT INTO app.memberships (
              organization_id,
              site_id,
              customer_id,
              membership_plan_id,
              start_date,
              end_date,
              status
            )
            VALUES (
              ${values.organizationId},
              ${values.siteId},
              ${values.customerId},
              ${values.membershipPlanId},
              ${values.startDate},
              ${values.endDate},
              ${values.status}
            )
            RETURNING id
          `);

          const membershipId = inserted?.['id'];

          if (typeof membershipId !== 'string') {
            throw new CustomerDomainError('INTERNAL_ERROR');
          }

          const [row] = await tx
            .select()
            .from(memberships)
            .where(
              and(
                customerPredicate(scope, memberships),
                eq(memberships.id, membershipId),
              ),
            );

          if (!row) {
            throw new CustomerDomainError('INTERNAL_ERROR');
          }

          return toMembership(row);
        },
      );
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async patch(
    user: AuthenticatedUser,
    organizationId: string,
    membershipId: string,
    patch: PatchMembership,
  ): Promise<Membership> {
    try {
      return await withCustomerWrite(
        this.database,
        user,
        {
          organizationHeader: organizationId,
          resource: 'memberships',
        },
        async (tx, scope) => {
          const lockedRows = await tx.execute(sql`
            SELECT
              id,
              organization_id,
              site_id,
              customer_id,
              membership_plan_id,
              start_date::text,
              end_date::text,
              status,
              created_at,
              updated_at
            FROM app.memberships
            WHERE organization_id = ${scope.organizationId}
              AND id = ${membershipId}
            FOR UPDATE
          `);

          const locked = lockedRows[0];

          if (!locked) {
            throw new CustomerDomainError('NOT_FOUND');
          }

          const siteId = locked['site_id'];

          if (typeof siteId !== 'string') {
            throw new CustomerDomainError('INTERNAL_ERROR');
          }

          if (scope.role === 'manager' && !scope.siteIds.includes(siteId)) {
            throw new CustomerDomainError('NOT_FOUND');
          }

          const startDate = locked['start_date'];
          const endDate = locked['end_date'];
          const planId = locked['membership_plan_id'];

          if (
            typeof startDate !== 'string' ||
            typeof endDate !== 'string' ||
            typeof planId !== 'string'
          ) {
            throw new CustomerDomainError('INTERNAL_ERROR');
          }

          mergedMembershipDates(
            {
              startDate,
              endDate,
            },
            patch,
          );

          if (patch.planId !== undefined) {
            const [plan] = await tx
              .select({
                id: membershipPlans.id,
                isActive: membershipPlans.isActive,
              })
              .from(membershipPlans)
              .where(
                and(
                  customerPredicate(scope, membershipPlans),
                  eq(membershipPlans.id, patch.planId),
                ),
              );

            if (!plan) {
              throw new CustomerDomainError('NOT_FOUND');
            }

            if (!plan.isActive) {
              throw new CustomerDomainError('BUSINESS_CONFLICT');
            }
          }

          await assertAgreementCorrection(
            tx,
            scope.organizationId,
            membershipId,
            { planId, startDate, endDate },
            patch,
          );

          const [updated] = await tx
            .update(memberships)
            .set(membershipUpdate(patch, new Date()))
            .where(
              and(
                customerPredicate(scope, memberships),
                eq(memberships.id, membershipId),
              ),
            )
            .returning();

          if (!updated) {
            throw new CustomerDomainError('NOT_FOUND');
          }

          return toMembership(updated);
        },
      );
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
