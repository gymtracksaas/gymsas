import { describe, expect, it } from 'vitest';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { resolveScope } from '../src/customer-domain/scope/customer-scope.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { customerFixture, id, startCustomerPostgres } from './support/customer-postgres-harness.js';

const { atlas, atlasManager, atlasOwner, atlasOne, atlasTwo } = customerFixture;
const plan = id(60);

function membershipIds(count: number) {
  return Array.from({ length: count }, (_, index) => id(8000 + index));
}

describe('deadline preview pagination', () => {
  it('keeps six rows, seventh-row pagination, tie order, successor exclusion and site scope', async () => {
    const harness = await startCustomerPostgres({ isolation: 'template' });
    try {
      const upcoming = membershipIds(8);
      const expired = Array.from({ length: 8 }, (_, index) => id(8100 + index));
      const successors = membershipIds(8).map((_, index) => id(8200 + index));
      const upcomingOffsets = [2, 3, 4, 4, 5, 5, 6, 7];
      const expiredOffsets = [1, 2, 3, 3, 4, 5, 5, 6];
      const customerIds = [...upcoming, ...expired].map((_, index) => id(8300 + index));
      await harness.admin.begin(async (tx) => {
        for (let index = 0; index < customerIds.length; index += 1) {
          await tx`INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, phone, status)
            VALUES (${customerIds[index]!}, ${atlas}, ${index < 2 ? atlasTwo : atlasOne}, 'Preview', ${String(index)}, '+212600000000', 'active')`;
        }
        for (let index = 0; index < upcoming.length; index += 1) {
          await tx`INSERT INTO app.memberships (id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
            VALUES (${upcoming[index]!}, ${atlas}, ${index < 2 ? atlasTwo : atlasOne}, ${customerIds[index]!}, ${plan},
              ((now() AT TIME ZONE 'Africa/Casablanca')::date - 30),
              ((now() AT TIME ZONE 'Africa/Casablanca')::date + ${upcomingOffsets[index]!}::int), 'active')`;
        }
        for (let index = 0; index < expired.length; index += 1) {
          const customerIndex = upcoming.length + index;
          await tx`INSERT INTO app.memberships (id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
            VALUES (${expired[index]!}, ${atlas}, ${atlasOne}, ${customerIds[customerIndex]!}, ${plan},
              ((now() AT TIME ZONE 'Africa/Casablanca')::date - 30),
              ((now() AT TIME ZONE 'Africa/Casablanca')::date - ${expiredOffsets[index]!}::int), 'active')`;
        }
        await tx`INSERT INTO app.memberships (id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
          VALUES (${successors[1]!}, ${atlas}, ${atlasOne}, ${customerIds[upcoming.length + 1]!}, ${plan},
            ((now() AT TIME ZONE 'Africa/Casablanca')::date - 10),
            ((now() AT TIME ZONE 'Africa/Casablanca')::date + 20), 'active')`;
      });
      const service = new MembershipDeadlinesService(harness.database, RbacRolloutState.disabled());
      const read = (
        userId: string,
        view: 'upcoming' | 'expired',
        page: { limit: number; offset: number },
        mode: 'preview' | 'list' = 'preview',
      ) => harness.database.withIdentity(userId, async (tx) => {
        const scope = await resolveScope(tx, userId, atlas);
        return mode === 'preview'
          ? service.readPreviewPage(tx, scope, { view }, page)
          : service.readPage(tx, scope, { view }, page);
      });
      const readBoth = async (userId: string, view: 'upcoming' | 'expired', page: { limit: number; offset: number }) => {
        const preview = await read(userId, view, page, 'preview');
        const list = await read(userId, view, page, 'list');
        expect(list).toEqual(preview);
        return preview;
      };

      const upcomingExpected = upcoming
        .map((membershipId, index) => ({ membershipId, offset: upcomingOffsets[index]! }))
        .sort((left, right) => left.offset - right.offset || left.membershipId.localeCompare(right.membershipId))
        .map(({ membershipId }) => membershipId);
      const firstUpcoming = await readBoth(atlasOwner, 'upcoming', { limit: 6, offset: 0 });
      expect(firstUpcoming.items.map((item) => item.membershipId)).toEqual(upcomingExpected.slice(0, 6));
      expect(firstUpcoming.hasMore).toBe(true);
      const secondUpcoming = await readBoth(atlasOwner, 'upcoming', { limit: 6, offset: 6 });
      expect(secondUpcoming.items.map((item) => item.membershipId)).toEqual(upcomingExpected.slice(6));
      expect(secondUpcoming.hasMore).toBe(false);

      const managerUpcoming = await readBoth(atlasManager, 'upcoming', { limit: 6, offset: 0 });
      expect(managerUpcoming.items.every((item) => item.site === 'Atlas One')).toBe(true);
      expect(managerUpcoming.items.map((item) => item.membershipId)).not.toContain(upcoming[0]!);

      const expiredExpected = expired
        .map((membershipId, index) => ({ membershipId, offset: expiredOffsets[index]! }))
        .filter(({ membershipId }) => membershipId !== expired[1])
        .sort((left, right) => left.offset - right.offset || right.membershipId.localeCompare(left.membershipId))
        .map(({ membershipId }) => membershipId);
      const firstExpired = await readBoth(atlasOwner, 'expired', { limit: 6, offset: 0 });
      expect(firstExpired.items.map((item) => item.membershipId)).toEqual(expiredExpected.slice(0, 6));
      expect(firstExpired.hasMore).toBe(true);
      const secondExpired = await readBoth(atlasOwner, 'expired', { limit: 6, offset: 6 });
      expect(secondExpired.items[0]?.membershipId).toBe(expiredExpected[6]);
      expect(secondExpired.items.map((item) => item.membershipId)).not.toContain(expired[1]);
    } finally {
      await harness.close();
    }
  });

  it('omits ineffective period, settlement and plan relations while preserving preview/list parity', async () => {
    const harness = await startCustomerPostgres({ isolation: 'template' });
    try {
      const limitedUser = id(9701);
      const limitedRole = id(9702);
      const limitedMembership = id(9703);
      const periodOnlyUser = id(9711);
      const periodOnlyRole = id(9712);
      const periodOnlyMembership = id(9713);
      const planOnlyUser = id(9721);
      const planOnlyRole = id(9722);
      const planOnlyMembership = id(9723);
      const bothUser = id(9731);
      const bothRole = id(9732);
      const bothMembership = id(9733);
      const upcoming = Array.from({ length: 7 }, (_, index) => id(8500 + index));
      const expired = Array.from({ length: 7 }, (_, index) => id(8520 + index));
      const successor = id(8540);
      const upcomingOffsets = [2, 2, 2, 3, 3, 5, 6];
      const expiredOffsets = [1, 1, 2, 3, 3, 4, 5];
      const customerIds = [...upcoming, ...expired].map((_, index) => id(8560 + index));
      const upcomingPeriod = id(8600);
      const expiredPeriod = id(8601);

      await harness.admin.begin(async (tx) => {
        await tx`INSERT INTO auth.users(id) VALUES
          (${limitedUser}), (${periodOnlyUser}), (${planOnlyUser}), (${bothUser})`;
        await tx`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
          (${limitedRole}, ${atlas}, 'Preview limited', 1),
          (${periodOnlyRole}, ${atlas}, 'Preview period only', 1),
          (${planOnlyRole}, ${atlas}, 'Preview plan only', 1),
          (${bothRole}, ${atlas}, 'Preview both', 1)`;
        await tx`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
          (${limitedRole}, 'members.read'), (${limitedRole}, 'memberships.read'),
          (${periodOnlyRole}, 'members.read'), (${periodOnlyRole}, 'memberships.read'), (${periodOnlyRole}, 'periods.read'),
          (${planOnlyRole}, 'members.read'), (${planOnlyRole}, 'memberships.read'), (${planOnlyRole}, 'plans.read'),
          (${bothRole}, 'members.read'), (${bothRole}, 'memberships.read'), (${bothRole}, 'periods.read'), (${bothRole}, 'plans.read')`;
        await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id) VALUES
          (${limitedMembership}, ${atlas}, ${limitedUser}, NULL, ${limitedRole}),
          (${periodOnlyMembership}, ${atlas}, ${periodOnlyUser}, NULL, ${periodOnlyRole}),
          (${planOnlyMembership}, ${atlas}, ${planOnlyUser}, NULL, ${planOnlyRole}),
          (${bothMembership}, ${atlas}, ${bothUser}, NULL, ${bothRole})`;
        await tx`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
          (${id(9704)}, ${atlas}, ${limitedMembership}, ${atlasOne}),
          (${id(9714)}, ${atlas}, ${periodOnlyMembership}, ${atlasOne}),
          (${id(9724)}, ${atlas}, ${planOnlyMembership}, ${atlasOne}),
          (${id(9734)}, ${atlas}, ${bothMembership}, ${atlasOne})`;
        for (let index = 0; index < customerIds.length; index += 1) {
          await tx`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, phone, status)
            VALUES (${customerIds[index]!}, ${atlas}, ${atlasOne}, 'Preview', ${String(index)}, '+212600000000', 'active')`;
        }
        for (let index = 0; index < upcoming.length; index += 1) {
          await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
            VALUES (${upcoming[index]!}, ${atlas}, ${atlasOne}, ${customerIds[index]!}, ${plan},
              ((now() AT TIME ZONE 'Africa/Casablanca')::date - 30),
              ((now() AT TIME ZONE 'Africa/Casablanca')::date + ${upcomingOffsets[index]!}::int), 'active')`;
        }
        for (let index = 0; index < expired.length; index += 1) {
          const customerIndex = upcoming.length + index;
          await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
            VALUES (${expired[index]!}, ${atlas}, ${atlasOne}, ${customerIds[customerIndex]!}, ${plan},
              ((now() AT TIME ZONE 'Africa/Casablanca')::date - 30),
              ((now() AT TIME ZONE 'Africa/Casablanca')::date - ${expiredOffsets[index]!}::int), 'active')`;
        }
        await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
          VALUES (${successor}, ${atlas}, ${atlasOne}, ${customerIds[upcoming.length + 1]!}, ${plan},
            ((now() AT TIME ZONE 'Africa/Casablanca')::date - 10),
            ((now() AT TIME ZONE 'Africa/Casablanca')::date + 20), 'active')`;
        await tx`UPDATE app.memberships SET start_date =
            ((now() AT TIME ZONE 'Africa/Casablanca')::date + 2 - interval '1 month' + interval '1 day')::date
          WHERE id = ${upcoming[0]!}`;
        await tx`UPDATE app.memberships SET start_date =
            ((now() AT TIME ZONE 'Africa/Casablanca')::date - 1 - interval '1 month' + interval '1 day')::date
          WHERE id = ${expired[0]!}`;
        await tx`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
            starts_on, ends_on_exclusive, due_date, price_minor, status)
          VALUES
            (${upcomingPeriod}, ${atlas}, ${atlasOne}, ${customerIds[0]!}, ${upcoming[0]!},
              ((now() AT TIME ZONE 'Africa/Casablanca')::date + 2 - interval '1 month' + interval '1 day')::date,
              ((now() AT TIME ZONE 'Africa/Casablanca')::date + 3),
              ((now() AT TIME ZONE 'Africa/Casablanca')::date + 2 - interval '1 month' + interval '1 day')::date,
              25000, 'expected'),
            (${expiredPeriod}, ${atlas}, ${atlasOne}, ${customerIds[upcoming.length]!}, ${expired[0]!},
              ((now() AT TIME ZONE 'Africa/Casablanca')::date - 1 - interval '1 month' + interval '1 day')::date,
              ((now() AT TIME ZONE 'Africa/Casablanca')::date),
              ((now() AT TIME ZONE 'Africa/Casablanca')::date - 1 - interval '1 month' + interval '1 day')::date,
              25000, 'expected')`;
      });

      const rollout = new RbacRolloutState(['members.read', 'memberships.read', 'periods.read', 'plans.read']);
      const service = new MembershipDeadlinesService(harness.database, rollout);
      const read = async (
        userId: string,
        view: 'upcoming' | 'expired',
        page: { limit: number; offset: number },
        mode: 'preview' | 'list',
      ) => harness.database.withIdentity(userId, async (tx) => {
        const scope = await resolveScope(tx, userId, atlas);
        return mode === 'preview'
          ? service.readPreviewPage(tx, scope, { view }, page)
          : service.readPage(tx, scope, { view }, page);
      });
      const readBoth = async (
        userId: string,
        view: 'upcoming' | 'expired',
        page: { limit: number; offset: number },
      ) => {
        const preview = await read(userId, view, page, 'preview');
        const list = await read(userId, view, page, 'list');
        expect(list).toEqual(preview);
        return preview;
      };
      const actors = [
        { name: 'limited', userId: limitedUser, periods: false, plans: false },
        { name: 'periodOnly', userId: periodOnlyUser, periods: true, plans: false },
        { name: 'planOnly', userId: planOnlyUser, periods: false, plans: true },
        { name: 'both', userId: bothUser, periods: true, plans: true },
      ] as const;
      for (const actor of actors) {
        for (const view of ['upcoming', 'expired'] as const) {
          const first = await readBoth(actor.userId, view, { limit: 6, offset: 0 });
          const second = await readBoth(actor.userId, view, { limit: 6, offset: 6 });
          expect(first.hasMore).toBe(true);
          expect(second.hasMore).toBe(false);
          for (const item of [...first.items, ...second.items]) {
            expect(Object.keys(item).sort()).toEqual([
              'date', 'memberNumber', 'membershipId', 'name', 'paymentState', 'periodId', 'phone', 'plan', 'planId', 'site',
            ]);
            expect(typeof item.membershipId).toBe('string');
            expect(typeof item.date).toBe('string');
            expect(item.paymentState).toBeTypeOf('string');
            if (!actor.plans) expect(item.plan).toBeNull();
            else expect(typeof item.plan).toBe('string');
            if (!actor.periods) {
              expect(item.periodId).toBeNull();
              expect(item.paymentState).toBe('review');
            }
          }
          if (actor.periods) {
            const target = view === 'upcoming' ? upcomingPeriod : expiredPeriod;
            const membershipId = view === 'upcoming' ? upcoming[0] : expired[0];
            const item = first.items.find((candidate) => candidate.membershipId === membershipId);
            expect(item?.periodId).toBe(target);
            expect(item?.paymentState).toBe('overdue');
          }
        }
        expect((await readBoth(actor.userId, 'expired', { limit: 6, offset: 0 })).items.map((item) => item.membershipId))
          .not.toContain(expired[1]);
      }

      const capturedSql = async (userId: string, view: 'upcoming' | 'expired') => harness.database.withIdentity(userId, async (tx) => {
        const scope = await resolveScope(tx, userId, atlas);
        let sqlText = '';
        const capture = new Proxy(tx, {
          get(target, property, receiver) {
            if (property === 'execute') {
              return (query: SQL) => {
                sqlText = new PgDialect().sqlToQuery(query).sql;
                return target.execute(query);
              };
            }
            const value = Reflect.get(target, property, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        await service.readPreviewPage(capture, scope, { view }, { limit: 6, offset: 0 });
        return sqlText;
      });
      for (const view of ['upcoming', 'expired'] as const) {
        const limitedSql = await capturedSql(limitedUser, view);
        expect(limitedSql).not.toContain('membership_periods');
        expect(limitedSql).not.toContain('period_settlements');
        expect(limitedSql).not.toContain('membership_plans');
        const periodOnlySql = await capturedSql(periodOnlyUser, view);
        expect(periodOnlySql).toContain('membership_periods');
        expect(periodOnlySql).toContain('period_settlements');
        expect(periodOnlySql).not.toContain('membership_plans');
        const planOnlySql = await capturedSql(planOnlyUser, view);
        expect(planOnlySql).not.toContain('membership_periods');
        expect(planOnlySql).not.toContain('period_settlements');
        expect(planOnlySql).toContain('membership_plans');
        const bothSql = await capturedSql(bothUser, view);
        expect(bothSql).toContain('membership_periods');
        expect(bothSql).toContain('period_settlements');
        expect(bothSql).toContain('membership_plans');
      }
    } finally {
      await harness.close();
    }
  });
});
