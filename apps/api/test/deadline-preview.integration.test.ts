import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { type CustomerScope, resolveScope } from '../src/customer-domain/scope/customer-scope.js';
import type { DatabaseTransaction } from '../src/database/database.service.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { customerFixture, type CustomerPostgresHarness, id, startCustomerPostgres } from './support/customer-postgres-harness.js';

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
            ((now() AT TIME ZONE 'Africa/Casablanca')::date + 3 - interval '48 months')::date
          WHERE id = ${upcoming[0]!}`;
        await tx`UPDATE app.memberships SET start_date =
            ((now() AT TIME ZONE 'Africa/Casablanca')::date - interval '48 months')::date
          WHERE id = ${expired[0]!}`;
        await tx`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
            starts_on, ends_on_exclusive, due_date, price_minor, status)
          VALUES
            (${upcomingPeriod}, ${atlas}, ${atlasOne}, ${customerIds[0]!}, ${upcoming[0]!},
              ((now() AT TIME ZONE 'Africa/Casablanca')::date + 3 - interval '48 months' + interval '47 months')::date,
              ((now() AT TIME ZONE 'Africa/Casablanca')::date + 3),
              ((now() AT TIME ZONE 'Africa/Casablanca')::date + 3 - interval '48 months' + interval '47 months')::date,
              25000, 'expected'),
            (${expiredPeriod}, ${atlas}, ${atlasOne}, ${customerIds[upcoming.length]!}, ${expired[0]!},
              ((now() AT TIME ZONE 'Africa/Casablanca')::date - interval '48 months' + interval '47 months')::date,
              ((now() AT TIME ZONE 'Africa/Casablanca')::date),
              ((now() AT TIME ZONE 'Africa/Casablanca')::date - interval '48 months' + interval '47 months')::date,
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
              'amountMinor', 'date', 'firstName', 'imported', 'memberCode', 'memberId', 'memberNumber', 'membershipId', 'name', 'paymentState', 'periodId', 'phone', 'plan', 'planId', 'site', 'siteId',
            ]);
            expect(typeof item.membershipId).toBe('string');
            expect(typeof item.date).toBe('string');
            expect(item.paymentState).toBeTypeOf('string');
            if (!actor.plans) expect(item.plan).toBeNull();
            else expect(typeof item.plan).toBe('string');
            if (!actor.periods) {
              expect(item.periodId).toBeNull();
              expect(item.paymentState).toBe('review');
              expect(item.amountMinor).toBeNull();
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

describe('dashboard overdue preview', () => {
  const org = id(24000);
  const otherOrg = id(24001);
  const [monthly, freePlan, otherPlan] = [id(24002), id(24003), id(24004)];
  const [early, late, otherSite] = [id(24010), id(24011), id(24012)];
  const [ownerUser, managerUser, periodUser, minimalUser, otherOwner] = [id(24020), id(24021), id(24022), id(24023), id(24024)];
  const sixRows = { limit: 6, offset: 0 };
  let harness: CustomerPostgresHarness;
  let service: MembershipDeadlinesService;
  let sequence = 24_100;

  type Unpaid = { membershipId: string; periodId: string; customerId: string };
  type UnpaidOptions = {
    site?: string;
    clock?: string;
    months?: number;
    status?: 'expected' | 'exempt' | 'cancelled';
    membershipStatus?: 'active' | 'expired' | 'cancelled';
    organization?: string;
  };

  async function addPeriod(daysLate: number, options: UnpaidOptions = {}): Promise<Unpaid> {
    const { site = early, clock = site, months = 12, status = 'expected', membershipStatus = 'active', organization = org } = options;
    const plan = organization === otherOrg ? otherPlan : status === 'exempt' ? freePlan : monthly;
    const [customerId, membershipId, periodId] = [id(sequence++), id(sequence++), id(sequence++)];
    await harness.admin.begin(async (tx) => {
      await tx`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, phone, status)
        VALUES (${customerId}, ${organization}, ${site}, 'Overdue', ${String(sequence)}, '+212600000000', 'active')`;
      await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
        SELECT ${membershipId}, ${organization}, ${site}, ${customerId}, ${plan}, due.on_date,
          (due.on_date + make_interval(months => ${months}::int) - interval '1 day')::date, ${membershipStatus}
        FROM (SELECT (now() AT TIME ZONE timezone)::date - ${daysLate}::int AS on_date FROM app.sites WHERE id = ${clock}) due`;
      await tx`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
          starts_on, ends_on_exclusive, due_date, price_minor, status, exempt_reason)
        SELECT ${periodId}, organization_id, site_id, customer_id, id, start_date, (start_date + interval '1 month')::date, start_date,
          price_minor, ${status}, ${status === 'exempt' ? 'Synthetic waiver' : null}
        FROM app.memberships WHERE id = ${membershipId}`;
    });
    return { membershipId, periodId, customerId };
  }

  async function addNextPeriod(unpaid: Unpaid): Promise<string> {
    const periodId = id(sequence++);
    await harness.admin`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status)
      SELECT ${periodId}, organization_id, site_id, customer_id, membership_id, ends_on_exclusive, (starts_on + interval '2 months')::date,
        ends_on_exclusive, price_minor, 'expected'
      FROM app.membership_periods WHERE id = ${unpaid.periodId}`;
    return periodId;
  }

  async function collect(periodId: string, site = early) {
    const paymentId = id(sequence++);
    await harness.admin.begin(async (tx) => {
      await tx`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at, recorded_by_auth_user_id, collected_site_id)
        VALUES (${paymentId}, ${org}, ${periodId}, 25000, now(), ${ownerUser}, ${site})`;
      await tx`INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
        VALUES (${org}, ${periodId}, ${paymentId})`;
    });
  }

  function readAs<T>(userId: string, work: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<T>, organization = org) {
    return harness.database.withIdentity(userId, async (tx) => work(tx, await resolveScope(tx, userId, organization)));
  }

  const readLate = (userId: string, organization = org) => readAs(userId, async (tx, scope) => {
    const together = await service.readLatePreviewPages(tx, scope, sixRows);
    expect(together.overdue).toEqual(await service.readPage(tx, scope, { view: 'overdue' }, sixRows));
    expect(together.expired).toEqual(await service.readPage(tx, scope, { view: 'expired' }, sixRows));
    expect(await service.readPreviewPage(tx, scope, { view: 'overdue' }, sixRows)).toEqual(together.overdue);
    return together;
  }, organization);

  const periodsOf = (page: { items: { periodId: string | null }[] }) => page.items.map((item) => item.periodId);

  beforeEach(async () => {
    harness = await startCustomerPostgres({ isolation: 'template' });
    service = new MembershipDeadlinesService(
      harness.database, new RbacRolloutState(['members.read', 'memberships.read', 'periods.read', 'plans.read']),
    );
    await harness.admin.begin(async (tx) => {
      await tx`INSERT INTO app.organizations(id, name, slug, status) VALUES
        (${org}, 'Overdue Gym', 'overdue-gym', 'active'), (${otherOrg}, 'Other Gym', 'other-gym', 'active')`;
      await tx`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price) VALUES
        (${monthly}, ${org}, 'Overdue Monthly', 1, 250), (${freePlan}, ${org}, 'Overdue Free', 1, 0),
        (${otherPlan}, ${otherOrg}, 'Other Monthly', 1, 250)`;
      await tx`INSERT INTO app.sites(id, organization_id, name, timezone) VALUES
        (${early}, ${org}, 'Early Site', 'Pacific/Kiritimati'), (${late}, ${org}, 'Late Site', 'Pacific/Pago_Pago'),
        (${otherSite}, ${otherOrg}, 'Other Site', 'Africa/Casablanca')`;
      await tx`INSERT INTO auth.users(id) VALUES (${ownerUser}), (${managerUser}), (${periodUser}), (${minimalUser}), (${otherOwner})`;
      await tx`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
        (${id(24030)}, ${org}, 'Overdue periods', 1), (${id(24031)}, ${org}, 'Overdue minimal', 1)`;
      await tx`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
        (${id(24030)}, 'members.read'), (${id(24030)}, 'memberships.read'), (${id(24030)}, 'periods.read'),
        (${id(24031)}, 'members.read'), (${id(24031)}, 'memberships.read')`;
      await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id) VALUES
        (${id(24040)}, ${org}, ${ownerUser}, 'owner', NULL), (${id(24041)}, ${org}, ${managerUser}, 'manager', NULL),
        (${id(24042)}, ${org}, ${periodUser}, NULL, ${id(24030)}), (${id(24043)}, ${org}, ${minimalUser}, NULL, ${id(24031)}),
        (${id(24044)}, ${otherOrg}, ${otherOwner}, 'owner', NULL)`;
      await tx`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
        (${id(24050)}, ${org}, ${id(24041)}, ${late}), (${id(24051)}, ${org}, ${id(24042)}, ${early}),
        (${id(24052)}, ${org}, ${id(24043)}, ${early})`;
    });
  });

  afterEach(async () => {
    await harness.close();
  });

  it('shows the six oldest unpaid periods in the order of the full list and says when there are more', async () => {
    expect((await readLate(ownerUser)).overdue).toEqual({ items: [], hasMore: false });
    const unpaid: Unpaid[] = [];
    for (const daysLate of [20, 40, 30, 30, 30, 10]) unpaid.push(await addPeriod(daysLate));
    const tied = [unpaid[2]!, unpaid[3]!, unpaid[4]!].sort((left, right) => left.membershipId.localeCompare(right.membershipId));
    const ordered = [unpaid[1]!, ...tied, unpaid[0]!, unpaid[5]!].map(({ periodId }) => periodId);
    const six = (await readLate(ownerUser)).overdue;
    expect(periodsOf(six)).toEqual(ordered);
    expect(six.hasMore).toBe(false);
    expect(six.items[0]).toMatchObject({ plan: 'Overdue Monthly', paymentState: 'overdue', site: 'Early Site', amountMinor: '25000' });

    const oldest = await addPeriod(50);
    const seven = (await readLate(ownerUser)).overdue;
    expect(periodsOf(seven)).toEqual([oldest.periodId, ...ordered.slice(0, 5)]);
    expect(seven.hasMore).toBe(true);
  });

  it('lists a payment from the day after its due date in the time zone of its own site', async () => {
    await addPeriod(0, { site: late });
    const alreadyTomorrow = await addPeriod(0, { site: early, clock: late });
    await addPeriod(0, { site: early });
    await addPeriod(-3, { site: early });
    const yesterday = await addPeriod(1, { site: late });
    expect(periodsOf((await readLate(ownerUser)).overdue)).toEqual([yesterday.periodId, alreadyTomorrow.periodId]);
  });

  it('leaves out paid, exempt and cancelled periods and drops a period once it is collected', async () => {
    const paid = await addPeriod(9);
    await collect(paid.periodId);
    await addPeriod(9, { status: 'exempt' });
    await addPeriod(9, { status: 'cancelled' });
    const first = await addPeriod(45);
    const second = await addNextPeriod(first);
    const other = await addPeriod(2);
    expect(periodsOf((await readLate(ownerUser)).overdue)).toEqual([first.periodId, second, other.periodId]);
    await collect(first.periodId);
    expect(periodsOf((await readLate(ownerUser)).overdue)).toEqual([second, other.periodId]);
  });

  it('keeps the debt of a cancelled, ended or renewed membership', async () => {
    const cancelled = await addPeriod(50, { membershipStatus: 'cancelled' });
    const ended = await addPeriod(40, { months: 1, membershipStatus: 'expired' });
    const renewed = await addPeriod(35, { months: 1 });
    await harness.admin`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
      SELECT ${id(sequence++)}, organization_id, site_id, customer_id, membership_plan_id, end_date + 1, end_date + 90, 'active'
      FROM app.memberships WHERE id = ${renewed.membershipId}`;
    const pages = await readLate(ownerUser);
    expect(periodsOf(pages.overdue)).toEqual([cancelled.periodId, ended.periodId, renewed.periodId]);
    expect(periodsOf(pages.expired)).toEqual([ended.periodId]);
  });

  it('limits the list to assigned sites and the organization, and refuses a role without billing periods', async () => {
    const early1 = await addPeriod(9, { site: early });
    const late1 = await addPeriod(5, { site: late });
    const foreign = await addPeriod(7, { site: otherSite, organization: otherOrg });
    expect(periodsOf((await readLate(ownerUser)).overdue)).toEqual([early1.periodId, late1.periodId]);
    expect(periodsOf((await readLate(managerUser)).overdue)).toEqual([late1.periodId]);
    const custom = (await readLate(periodUser)).overdue;
    expect(periodsOf(custom)).toEqual([early1.periodId]);
    expect(custom.items[0]?.plan).toBeNull();
    expect(periodsOf((await readLate(otherOwner, otherOrg)).overdue)).toEqual([foreign.periodId]);
    await expect(readAs(minimalUser, (tx, scope) => service.readLatePreviewPages(tx, scope, sixRows)))
      .rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
    await expect(readAs(minimalUser, (tx, scope) => service.readPreviewPage(tx, scope, { view: 'overdue' }, sixRows)))
      .rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
    expect((await readAs(minimalUser, (tx, scope) => service.readPreviewPage(tx, scope, { view: 'expired' }, sixRows))).items).toEqual([]);
  });

  it('reads the expired and overdue lists in one statement', async () => {
    await addPeriod(9);
    await readAs(ownerUser, async (tx, scope) => {
      const execute = vi.spyOn(tx, 'execute');
      const select = vi.spyOn(tx, 'select');
      await service.readLatePreviewPages(tx, scope, sixRows);
      expect(execute).toHaveBeenCalledOnce();
      expect(select).not.toHaveBeenCalled();
    });
  });
});

describe('dashboard deadline previews', () => {
  it('reads both buckets in one statement with page limits, ties, local today, successor exclusion and site scope', async () => {
    const harness = await startCustomerPostgres({ isolation: 'template' });
    try {
      const org = id(20000);
      const planId = id(20001);
      const ownerUser = id(20010);
      const ownerMembership = id(20011);
      const scenarioDefs = [
        { upcoming: 0, expired: 0 },
        { upcoming: 1, expired: 6 },
        { upcoming: 6, expired: 7 },
        { upcoming: 7, expired: 8 },
        { upcoming: 9, expired: 1 },
      ];
      const siteIds = scenarioDefs.map((_, index) => id(20020 + index));
      const managerUserIds = scenarioDefs.map((_, index) => id(20030 + index));
      const managerMembershipIds = scenarioDefs.map((_, index) => id(20040 + index));
      const assignmentIds = scenarioDefs.map((_, index) => id(20050 + index));
      const midnightDefs = [
        {
          timezone: 'Pacific/Kiritimati',
          siteId: id(20025),
          managerUserId: id(20035),
          managerMembershipId: id(20045),
          assignmentId: id(20055),
          expiredStatus: 'expired' as const,
        },
        {
          timezone: 'Pacific/Pago_Pago',
          siteId: id(20026),
          managerUserId: id(20036),
          managerMembershipId: id(20046),
          assignmentId: id(20056),
          expiredStatus: 'active' as const,
        },
      ];
      let nextCustomerId = 21000;
      let nextMembershipId = 22000;
      const nextCustomer = () => id(nextCustomerId++);
      const nextMembership = () => id(nextMembershipId++);
      const expectedScenarios: Array<{
        upcoming: string[];
        expired: string[];
        excludedExpired: string[];
      }> = [];
      const expectedMidnight: Array<{ upcoming: string[]; expired: string[] }> = [];

      await harness.admin.begin(async (tx) => {
        await tx`INSERT INTO app.organizations(id, name, slug, status)
          VALUES (${org}, 'Dashboard Cards', 'dashboard-cards', 'active')`;
        await tx`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
          VALUES (${planId}, ${org}, 'Dashboard Monthly', 1, 250)`;
        await tx`INSERT INTO auth.users(id) VALUES (${ownerUser})`;
        await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role)
          VALUES (${ownerMembership}, ${org}, ${ownerUser}, 'owner')`;
        for (let index = 0; index < scenarioDefs.length; index += 1) {
          await tx`INSERT INTO app.sites(id, organization_id, name)
            VALUES (${siteIds[index]!}, ${org}, ${`Card Site ${index}`})`;
          await tx`INSERT INTO auth.users(id) VALUES (${managerUserIds[index]!})`;
          await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role)
            VALUES (${managerMembershipIds[index]!}, ${org}, ${managerUserIds[index]!}, 'manager')`;
          await tx`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
            VALUES (${assignmentIds[index]!}, ${org}, ${managerMembershipIds[index]!}, ${siteIds[index]!})`;
        }
        for (const midnight of midnightDefs) {
          await tx`INSERT INTO app.sites(id, organization_id, name, timezone)
            VALUES (${midnight.siteId}, ${org}, ${midnight.timezone}, ${midnight.timezone})`;
          await tx`INSERT INTO auth.users(id) VALUES (${midnight.managerUserId})`;
          await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role)
            VALUES (${midnight.managerMembershipId}, ${org}, ${midnight.managerUserId}, 'manager')`;
          await tx`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
            VALUES (${midnight.assignmentId}, ${org}, ${midnight.managerMembershipId}, ${midnight.siteId})`;
        }

        for (let index = 0; index < scenarioDefs.length; index += 1) {
          const scenario = scenarioDefs[index]!;
          const siteId = siteIds[index]!;
          const upcomingRows: Array<{ membershipId: string; offset: number }> = [];
          const expiredRows: Array<{ membershipId: string; offset: number }> = [];
          const excludedExpired: string[] = [];
          for (let rowIndex = 0; rowIndex < scenario.upcoming; rowIndex += 1) {
            const customerId = nextCustomer();
            const membershipId = nextMembership();
            const offset = Math.floor(rowIndex / 2) + 1;
            await tx`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, phone, status)
              VALUES (${customerId}, ${org}, ${siteId}, 'Card', ${`Upcoming ${index}-${rowIndex}`}, '+212600000000', 'active')`;
            await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
              VALUES (${membershipId}, ${org}, ${siteId}, ${customerId}, ${planId},
                ((now() AT TIME ZONE 'Africa/Casablanca')::date - 30),
                ((now() AT TIME ZONE 'Africa/Casablanca')::date + ${offset}::int), 'active')`;
            upcomingRows.push({ membershipId, offset });
          }
          for (let rowIndex = 0; rowIndex < scenario.expired; rowIndex += 1) {
            const customerId = nextCustomer();
            const membershipId = nextMembership();
            const offset = Math.floor(rowIndex / 2) + 1;
            await tx`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, phone, status)
              VALUES (${customerId}, ${org}, ${siteId}, 'Card', ${`Expired ${index}-${rowIndex}`}, '+212600000000', 'active')`;
            await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
              VALUES (${membershipId}, ${org}, ${siteId}, ${customerId}, ${planId},
                ((now() AT TIME ZONE 'Africa/Casablanca')::date - 30),
                ((now() AT TIME ZONE 'Africa/Casablanca')::date - ${offset}::int), 'active')`;
            expiredRows.push({ membershipId, offset });
          }
          if (scenario.expired > 0) {
            const customerId = nextCustomer();
            const membershipId = nextMembership();
            const successorId = nextMembership();
            await tx`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, phone, status)
              VALUES (${customerId}, ${org}, ${siteId}, 'Card', ${`Excluded ${index}`}, '+212600000000', 'active')`;
            await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
              VALUES (${membershipId}, ${org}, ${siteId}, ${customerId}, ${planId},
                ((now() AT TIME ZONE 'Africa/Casablanca')::date - 30),
                ((now() AT TIME ZONE 'Africa/Casablanca')::date - 1), 'active')`;
            excludedExpired.push(membershipId);
            await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
              VALUES (${successorId}, ${org}, ${siteId}, ${customerId}, ${planId},
                ((now() AT TIME ZONE 'Africa/Casablanca')::date - 10),
                ((now() AT TIME ZONE 'Africa/Casablanca')::date + 20), 'active')`;
          }
          const upcoming = upcomingRows
            .sort((left, right) => left.offset - right.offset || left.membershipId.localeCompare(right.membershipId))
            .map((row) => row.membershipId);
          const expired = expiredRows
            .sort((left, right) => left.offset - right.offset || right.membershipId.localeCompare(left.membershipId))
            .map((row) => row.membershipId);
          expectedScenarios.push({ upcoming, expired, excludedExpired });
        }

        for (const midnight of midnightDefs) {
          const offsets = [
            { offset: -1, status: midnight.expiredStatus },
            { offset: 0, status: 'active' as const },
            { offset: 1, status: 'active' as const },
            { offset: 7, status: 'active' as const },
            { offset: 8, status: 'active' as const },
          ];
          const upcomingRows: Array<{ membershipId: string; offset: number }> = [];
          const expiredRows: Array<{ membershipId: string; offset: number }> = [];
          for (let rowIndex = 0; rowIndex < offsets.length; rowIndex += 1) {
            const entry = offsets[rowIndex]!;
            const customerId = nextCustomer();
            const membershipId = nextMembership();
            await tx`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, phone, status)
              VALUES (${customerId}, ${org}, ${midnight.siteId}, 'Midnight', ${`${midnight.timezone} ${rowIndex}`}, '+212600000000', 'active')`;
            await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
              VALUES (${membershipId}, ${org}, ${midnight.siteId}, ${customerId}, ${planId},
                ((now() AT TIME ZONE ${midnight.timezone})::date - 30),
                ((now() AT TIME ZONE ${midnight.timezone})::date + ${entry.offset}::int), ${entry.status})`;
            if (entry.offset > 0 && entry.offset <= 7) upcomingRows.push({ membershipId, offset: entry.offset });
            if (entry.offset < 0) expiredRows.push({ membershipId, offset: entry.offset });
          }
          expectedMidnight.push({
            upcoming: upcomingRows
              .sort((left, right) => left.offset - right.offset || left.membershipId.localeCompare(right.membershipId))
              .map((row) => row.membershipId),
            expired: expiredRows.map((row) => row.membershipId),
          });
        }
      });

      const service = new MembershipDeadlinesService(harness.database, RbacRolloutState.disabled());
      const readAll = async (userId: string) => harness.database.withIdentity(userId, async (tx) => {
        const scope = await resolveScope(tx, userId, org);
        let executes = 0;
        const capture = new Proxy(tx, {
          get(target, property, receiver) {
            if (property === 'execute') {
              return (query: SQL) => {
                executes += 1;
                return target.execute(query);
              };
            }
            const value = Reflect.get(target, property, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        const previewUpcoming = await service.readPreviewPage(capture, scope, { view: 'upcoming' }, { limit: 6, offset: 0 });
        const previewExpired = await service.readPreviewPage(capture, scope, { view: 'expired' }, { limit: 6, offset: 0 });
        expect(executes).toBe(2);
        const listUpcoming = await service.readPage(tx, scope, { view: 'upcoming' }, { limit: 6, offset: 0 });
        const listExpired = await service.readPage(tx, scope, { view: 'expired' }, { limit: 6, offset: 0 });
        expect(listUpcoming).toEqual(previewUpcoming);
        expect(listExpired).toEqual(previewExpired);
        return { paired: { upcoming: previewUpcoming, expired: previewExpired } };
      });

      for (let index = 0; index < scenarioDefs.length; index += 1) {
        const result = await readAll(managerUserIds[index]!);
        const expected = expectedScenarios[index]!;
        expect(result.paired.upcoming.items.map((item) => item.membershipId)).toEqual(expected.upcoming.slice(0, 6));
        expect(result.paired.upcoming.hasMore).toBe(expected.upcoming.length > 6);
        expect(result.paired.expired.items.map((item) => item.membershipId)).toEqual(expected.expired.slice(0, 6));
        expect(result.paired.expired.hasMore).toBe(expected.expired.length > 6);
        for (const excluded of expected.excludedExpired) {
          expect(result.paired.upcoming.items.map((item) => item.membershipId)).not.toContain(excluded);
          expect(result.paired.expired.items.map((item) => item.membershipId)).not.toContain(excluded);
        }
      }

      for (let index = 0; index < midnightDefs.length; index += 1) {
        const midnight = midnightDefs[index]!;
        const result = await readAll(midnight.managerUserId);
        const expected = expectedMidnight[index]!;
        expect(result.paired.upcoming.items.map((item) => item.membershipId)).toEqual(expected.upcoming);
        expect(result.paired.upcoming.hasMore).toBe(false);
        expect(result.paired.upcoming.items.every((item) => item.site === midnight.timezone)).toBe(true);
        expect(result.paired.expired.items.map((item) => item.membershipId)).toEqual(expected.expired);
        expect(result.paired.expired.hasMore).toBe(false);
        expect(result.paired.expired.items.every((item) => item.site === midnight.timezone)).toBe(true);
      }

      const ownerResult = await readAll(ownerUser);
      expect(ownerResult.paired.upcoming.items).toHaveLength(6);
      expect(ownerResult.paired.upcoming.hasMore).toBe(true);
      expect(ownerResult.paired.expired.items).toHaveLength(6);
      expect(ownerResult.paired.expired.hasMore).toBe(true);
      expect(new Set(ownerResult.paired.upcoming.items.map((item) => item.site)).size).toBeGreaterThan(1);
      expect(new Set(ownerResult.paired.expired.items.map((item) => item.site)).size).toBeGreaterThan(1);
    } finally {
      await harness.close();
    }
  });

  it('matches preview/list for Owner, Manager and restricted roles and denies foreign users', async () => {
    const harness = await startCustomerPostgres({ isolation: 'template' });
    try {
      const org = id(23000);
      const site = id(23001);
      const planId = id(23002);
      const zeroPlanId = id(23003);
      const ownerUser = id(23010);
      const ownerMembership = id(23011);
      const managerUser = id(23012);
      const managerMembership = id(23013);
      const managerAssignment = id(23014);
      const actorDefs = [
        {
          name: 'limited',
          userId: id(23020),
          roleId: id(23021),
          membershipId: id(23022),
          assignmentId: id(23023),
          permissions: ['members.read', 'memberships.read'],
          periods: false,
          plans: false,
        },
        {
          name: 'periodOnly',
          userId: id(23030),
          roleId: id(23031),
          membershipId: id(23032),
          assignmentId: id(23033),
          permissions: ['members.read', 'memberships.read', 'periods.read'],
          periods: true,
          plans: false,
        },
        {
          name: 'planOnly',
          userId: id(23040),
          roleId: id(23041),
          membershipId: id(23042),
          assignmentId: id(23043),
          permissions: ['members.read', 'memberships.read', 'plans.read'],
          periods: false,
          plans: true,
        },
        {
          name: 'both',
          userId: id(23050),
          roleId: id(23051),
          membershipId: id(23052),
          assignmentId: id(23053),
          permissions: ['members.read', 'memberships.read', 'periods.read', 'plans.read'],
          periods: true,
          plans: true,
        },
      ];
      const upcoming = Array.from({ length: 8 }, (_, index) => id(23100 + index));
      const expired = Array.from({ length: 8 }, (_, index) => id(23110 + index));
      const successor = id(23130);
      const customerIds = [...upcoming, ...expired].map((_, index) => id(23200 + index));
      const periodUpcomingOverdue = id(23300);
      const periodUpcomingPaid = id(23301);
      const periodUpcomingExempt = id(23302);
      const periodExpiredOverdue = id(23303);
      const periodExpiredCancelled = id(23304);
      const paymentId = id(23310);

      await harness.admin.begin(async (tx) => {
        await tx`INSERT INTO app.organizations(id, name, slug, status)
          VALUES (${org}, 'Permission Previews', 'permission-previews', 'active')`;
        await tx`INSERT INTO app.sites(id, organization_id, name) VALUES (${site}, ${org}, 'Permission Site')`;
        await tx`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price) VALUES
          (${planId}, ${org}, 'Perm Monthly', 1, 250),
          (${zeroPlanId}, ${org}, 'Perm Zero', 1, 0)`;
        await tx`INSERT INTO auth.users(id) VALUES (${ownerUser}), (${managerUser})`;
        await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role) VALUES
          (${ownerMembership}, ${org}, ${ownerUser}, 'owner'),
          (${managerMembership}, ${org}, ${managerUser}, 'manager')`;
        await tx`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
          VALUES (${managerAssignment}, ${org}, ${managerMembership}, ${site})`;
        for (const actor of actorDefs) {
          await tx`INSERT INTO auth.users(id) VALUES (${actor.userId})`;
          await tx`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
            VALUES (${actor.roleId}, ${org}, ${`Preview ${actor.name}`}, 1)`;
          for (const permission of actor.permissions) {
            await tx`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
              VALUES (${actor.roleId}, ${permission})`;
          }
          await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id)
            VALUES (${actor.membershipId}, ${org}, ${actor.userId}, NULL, ${actor.roleId})`;
          await tx`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
            VALUES (${actor.assignmentId}, ${org}, ${actor.membershipId}, ${site})`;
        }
        for (let index = 0; index < customerIds.length; index += 1) {
          await tx`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, phone, status)
            VALUES (${customerIds[index]!}, ${org}, ${site}, 'Permission', ${String(index)}, '+212600000000', 'active')`;
        }
        const offsets = [1, 1, 2, 2, 3, 3, 4, 4];
        for (let index = 0; index < upcoming.length; index += 1) {
          const delta = offsets[index]!;
          await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
            VALUES (${upcoming[index]!}, ${org}, ${site}, ${customerIds[index]!}, ${index === 3 ? zeroPlanId : planId},
              ((now() AT TIME ZONE 'Africa/Casablanca')::date + ${delta}::int + 1 - interval '48 months')::date,
              ((now() AT TIME ZONE 'Africa/Casablanca')::date + ${delta}::int), 'active')`;
        }
        for (let index = 0; index < expired.length; index += 1) {
          const delta = -offsets[index]!;
          await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
            VALUES (${expired[index]!}, ${org}, ${site}, ${customerIds[upcoming.length + index]!}, ${planId},
              ((now() AT TIME ZONE 'Africa/Casablanca')::date + ${delta}::int + 1 - interval '48 months')::date,
              ((now() AT TIME ZONE 'Africa/Casablanca')::date + ${delta}::int), 'active')`;
        }
        await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
          VALUES (${successor}, ${org}, ${site}, ${customerIds[upcoming.length + 1]!}, ${planId},
            ((now() AT TIME ZONE 'Africa/Casablanca')::date - 10),
            ((now() AT TIME ZONE 'Africa/Casablanca')::date + 20), 'active')`;
        const insertPeriod = async (
          periodId: string,
          membershipId: string,
          status: 'expected' | 'exempt' | 'cancelled',
          exemptReason: string | null = null,
        ) => {
          await tx`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
              starts_on, ends_on_exclusive, due_date, price_minor, status, exempt_reason)
            SELECT ${periodId}, m.organization_id, m.site_id, m.customer_id, m.id, last_month.starts_on,
              m.end_date + 1, last_month.starts_on, m.price_minor, ${status}, ${exemptReason}
            FROM app.memberships m,
              LATERAL (SELECT (m.start_date + interval '47 months')::date AS starts_on) AS last_month
            WHERE m.id = ${membershipId}`;
        };
        await insertPeriod(periodUpcomingOverdue, upcoming[0]!, 'expected');
        await insertPeriod(periodUpcomingPaid, upcoming[1]!, 'expected');
        await insertPeriod(periodUpcomingExempt, upcoming[3]!, 'exempt', 'Synthetic waiver');
        await insertPeriod(periodExpiredOverdue, expired[0]!, 'expected');
        await insertPeriod(periodExpiredCancelled, expired[3]!, 'cancelled');
        await tx`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at, recorded_by_auth_user_id, collected_site_id)
          VALUES (${paymentId}, ${org}, ${periodUpcomingPaid}, 25000, now(), ${ownerUser}, ${site})`;
        await tx`INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
          VALUES (${org}, ${periodUpcomingPaid}, ${paymentId})`;
      });

      const rollout = new RbacRolloutState(['members.read', 'memberships.read', 'periods.read', 'plans.read']);
      const service = new MembershipDeadlinesService(harness.database, rollout);
      const readAll = async (userId: string) => harness.database.withIdentity(userId, async (tx) => {
        const scope = await resolveScope(tx, userId, org);
        let executes = 0;
        let sqlText = '';
        const capture = new Proxy(tx, {
          get(target, property, receiver) {
            if (property === 'execute') {
              return (query: SQL) => {
                executes += 1;
                sqlText = new PgDialect().sqlToQuery(query).sql;
                return target.execute(query);
              };
            }
            const value = Reflect.get(target, property, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        const previewUpcoming = await service.readPreviewPage(capture, scope, { view: 'upcoming' }, { limit: 6, offset: 0 });
        const previewExpired = await service.readPreviewPage(capture, scope, { view: 'expired' }, { limit: 6, offset: 0 });
        expect(executes).toBe(2);
        const listUpcoming = await service.readPage(tx, scope, { view: 'upcoming' }, { limit: 6, offset: 0 });
        const listExpired = await service.readPage(tx, scope, { view: 'expired' }, { limit: 6, offset: 0 });
        expect(listUpcoming).toEqual(previewUpcoming);
        expect(listExpired).toEqual(previewExpired);
        return { paired: { upcoming: previewUpcoming, expired: previewExpired }, sqlText };
      });

      const actors = [
        { name: 'owner', userId: ownerUser, periods: true, plans: true },
        { name: 'manager', userId: managerUser, periods: true, plans: true },
        ...actorDefs.map((actor) => ({
          name: actor.name,
          userId: actor.userId,
          periods: actor.periods,
          plans: actor.plans,
        })),
      ];
      for (const actor of actors) {
        const result = await readAll(actor.userId);
        for (const item of [...result.paired.upcoming.items, ...result.paired.expired.items]) {
          expect(Object.keys(item).sort()).toEqual([
            'amountMinor', 'date', 'firstName', 'imported', 'memberCode', 'memberId', 'memberNumber', 'membershipId', 'name', 'paymentState', 'periodId', 'phone', 'plan', 'planId', 'site', 'siteId',
          ]);
          expect(item.memberNumber).toMatch(/^GT-\d{6,}$/);
          expect(item.memberCode).toMatch(/^[1-9]\d{2,}$/);
          if (!actor.plans) expect(item.plan).toBeNull();
          else expect(typeof item.plan).toBe('string');
          if (!actor.periods) {
            expect(item.periodId).toBeNull();
            expect(item.paymentState).toBe('review');
            expect(item.amountMinor).toBeNull();
          }
          expect(item.siteId).toBe(site);
          expect(customerIds).toContain(item.memberId);
        }
        const previewSql = result.sqlText;
        if (actor.plans) expect(previewSql).toContain('membership_plans');
        else expect(previewSql).not.toContain('membership_plans');
        if (actor.periods) {
          expect(previewSql).toContain('membership_periods');
          expect(previewSql).toContain('period_settlements');
        } else {
          expect(previewSql).not.toContain('membership_periods');
          expect(previewSql).not.toContain('period_settlements');
        }
        expect(result.paired.upcoming.hasMore).toBe(true);
        expect(result.paired.expired.hasMore).toBe(true);
        if (actor.periods) {
          expect(result.paired.upcoming.items.find((item) => item.membershipId === upcoming[0]))
            .toMatchObject({ periodId: periodUpcomingOverdue, paymentState: 'overdue', amountMinor: '25000' });
          expect(result.paired.upcoming.items.find((item) => item.membershipId === upcoming[1]))
            .toMatchObject({ periodId: periodUpcomingPaid, paymentState: 'paid', amountMinor: null });
          expect(result.paired.upcoming.items.find((item) => item.membershipId === upcoming[3]))
            .toMatchObject({ periodId: periodUpcomingExempt, paymentState: 'exempt', amountMinor: null });
          expect(result.paired.upcoming.items.find((item) => item.membershipId === upcoming[4]))
            .toMatchObject({ periodId: null, paymentState: 'review' });
          expect(result.paired.expired.items.find((item) => item.membershipId === expired[0]))
            .toMatchObject({ periodId: periodExpiredOverdue, paymentState: 'overdue', amountMinor: '25000' });
          expect(result.paired.expired.items.find((item) => item.membershipId === expired[3]))
            .toMatchObject({ periodId: null, paymentState: 'review' });
          expect(result.paired.expired.items.map((item) => item.membershipId)).not.toContain(expired[1]);
        }
        if (actor.plans) {
          expect(result.paired.upcoming.items.find((item) => item.membershipId === upcoming[0])?.plan).toBe('Perm Monthly');
          expect(result.paired.upcoming.items.find((item) => item.membershipId === upcoming[3])?.plan).toBe('Perm Zero');
        }
      }

      for (const deniedUser of [
        customerFixture.atlasOwner,
        customerFixture.platformOnly,
        customerFixture.revokedManager,
      ]) {
        await expect(harness.database.withIdentity(deniedUser, (tx) => resolveScope(tx, deniedUser, org)))
          .rejects.toMatchObject({ status: 403, authFailure: 'organization_denied' });
      }
    } finally {
      await harness.close();
    }
  });
});
