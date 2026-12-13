import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas, atlasOwner, atlasManager, atlasOne, atlasTwo } = customerFixture;
const zero = { count: 0, netAmountMinor: '0', reversedCount: 0, reversedAmountMinor: '0' };

let harness: CustomerPostgresHarness;

async function payment(
  key: number,
  siteId: string,
  customerId: string,
  membershipId: string,
  receivedAgo: string,
  collector: string,
  amountMinor: number,
  reversedAgo?: string,
) {
  const periodId = id(900 + key);
  const paymentId = id(950 + key);
  await harness.admin.begin(async (sql) => {
    await sql`SET LOCAL session_replication_role = replica`;
    await sql`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status)
      VALUES (${periodId}, ${atlas}, ${siteId}, ${customerId}, ${membershipId},
        date '2019-01-01' + ${key * 40}::int, date '2019-01-01' + ${key * 40 + 31}::int, date '2019-01-01' + ${key * 40}::int,
        ${amountMinor}, 'expected')`;
    await sql`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at,
        recorded_at, recorded_by_auth_user_id, collected_site_id)
      VALUES (${paymentId}, ${atlas}, ${periodId}, ${amountMinor}, now() - ${receivedAgo}::interval,
        now() - ${receivedAgo}::interval, ${collector}, ${siteId})`;
    if (reversedAgo !== undefined) {
      await sql`INSERT INTO app.payment_reversals(organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at)
        VALUES (${atlas}, ${paymentId}, ${atlasOwner}, 'history fixture', now() - ${reversedAgo}::interval)`;
    }
  });
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  await payment(1, atlasTwo, id(51), id(71), '90 days', atlasManager, 1100);
  await payment(2, atlasOne, id(50), id(70), '90 days', atlasOwner, 2200, '1 minute');
  await payment(3, atlasOne, id(50), id(70), '2 minutes', atlasOwner, 3300);
  await payment(4, atlasOne, id(50), id(70), '100 days', atlasOwner, 4400, '80 days');
  await payment(5, atlasTwo, id(51), id(71), '40 days', atlasOwner, 5500);
});

afterAll(async () => {
  await harness?.close();
});

describe('cash summary over historical payments', () => {
  it('counts recent receipts and recent reversals of old payments once and keeps historical zero groups', async () => {
    const summary = await new FinancialReadService(harness.database, RbacRolloutState.disabled())
      .summary({ id: atlasOwner }, atlas);
    const today = { count: 1, netAmountMinor: '3300', reversedCount: 1, reversedAmountMinor: '2200' };

    expect(summary.today).toEqual(today);
    expect(summary.month).toEqual(today);
    expect(summary.sites).toEqual([
      { siteId: atlasOne, siteName: 'Atlas One', today, week: today, month: today },
      { siteId: atlasTwo, siteName: 'Atlas Two', today: zero, week: zero, month: zero },
    ]);
    expect(summary.assistants.map(({ authUserId, today: bucket }) => ({ authUserId, bucket }))).toEqual(
      expect.arrayContaining([
        { authUserId: atlasOwner, bucket: today },
        { authUserId: atlasManager, bucket: zero },
      ]),
    );
    expect(summary.assistants).toHaveLength(2);
  });
});
