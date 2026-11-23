import { Injectable } from '@nestjs/common';
import { and, asc, eq, gte, lte, ne } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { withCustomerRead, withCustomerWrite, CustomerDomainError, uuid } from '../customer-domain/index.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { date } from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { membershipPeriods, membershipPlans, memberships } from '../database/schema/index.js';
import { createScopedMembership } from '../memberships/memberships-write.service.js';
import { addCalendarDays, calendarAnniversary, conflict } from '../payments/calendar.js';
import { replay, recordCommand } from '../payments/idempotency.js';
import { generatePeriod } from '../payments/period-command.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';

async function original(tx: DatabaseTransaction, org: string, id: string) {
  const [row] = await tx.select().from(memberships).where(and(eq(memberships.organizationId, org), eq(memberships.id, id)));
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  if (row.status === 'cancelled' || row.status === 'suspended') conflict();
  return row;
}

@Injectable()
export class RenewalService {
  constructor(private readonly db: DatabaseService) {}

  options(user: AuthenticatedUser, org: string, id: string) {
    return withCustomerRead(this.db, user, { organizationHeader: org, resource: 'membership-deadlines' }, async tx => {
      const row = await original(tx, org, id);
      const plans = await tx.select({ id: membershipPlans.id, name: membershipPlans.name, price: membershipPlans.price,
        months: membershipPlans.durationMonths }).from(membershipPlans)
        .where(and(eq(membershipPlans.organizationId, org), eq(membershipPlans.isActive, true))).orderBy(asc(membershipPlans.name), asc(membershipPlans.id));
      return { start: addCalendarDays(row.endDate, 1), planId: row.membershipPlanId, plans };
    });
  }

  async renew(user: AuthenticatedUser, org: string, id: string, body: unknown) {
    const input = bodyRecord(body, ['planId', 'startDate', 'endDate', 'price']);
    const planId = uuid(input.planId);
    const startDate = date(input.startDate);
    const endDate = date(input.endDate);
    if (typeof input.price !== 'string' || !/^\d{1,10}\.\d{2}$/.test(input.price)) throw new CustomerDomainError('VALIDATION_ERROR');
    const payload = { planId, startDate, endDate, price: input.price };
    try {
      return await withCustomerWrite(this.db, user, { organizationHeader: org, resource: 'membership-deadlines' }, async (tx, scope) => {
        const cmd = { organizationId: org, actorAuthUserId: user.id, key: id, operation: 'membership.renew' };
        const previous = await replay(tx, cmd, payload);
        if (previous.resourceId) {
          const [period] = await tx.select({ id: membershipPeriods.id }).from(membershipPeriods)
            .where(and(eq(membershipPeriods.organizationId, org), eq(membershipPeriods.membershipId, previous.resourceId)))
            .orderBy(asc(membershipPeriods.startsOn)).limit(1);
          if (!period) conflict();
          return { id: previous.resourceId, periodId: period.id };
        }
        const old = await original(tx, org, id);
        const [plan] = await tx.select().from(membershipPlans).where(and(eq(membershipPlans.organizationId, org), eq(membershipPlans.id, planId)));
        if (!plan || !plan.isActive || plan.price !== payload.price || startDate <= old.endDate ||
          endDate !== addCalendarDays(calendarAnniversary(startDate, plan.durationMonths), -1)) conflict();
        const [overlap] = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.organizationId, org),
          eq(memberships.customerId, old.customerId), eq(memberships.membershipPlanId, planId), ne(memberships.status, 'cancelled'),
          lte(memberships.startDate, endDate), gte(memberships.endDate, startDate))).limit(1);
        if (overlap) conflict();
        const next = await createScopedMembership(tx, scope, { memberId: old.customerId, siteId: old.siteId, planId, startDate, endDate, status: 'active' });
        const period = await generatePeriod(tx, scope, { ...cmd, key: next.id, operation: 'membership-period.create' },
          { membershipId: next.id, periodIndex: 0, exemptReason: plan.price === '0.00' ? 'Formule gratuite' : null });
        await recordCommand(tx, cmd, previous.hash, 'membership', next.id);
        return { id: next.id, periodId: period.id };
      });
    } catch (error) { throw translateCustomerDatabaseError(error); }
  }
}
