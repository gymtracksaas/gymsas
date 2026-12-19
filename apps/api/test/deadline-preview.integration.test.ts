import { describe, expect, it } from 'vitest';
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
});
