import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { resolveScope } from '../src/customer-domain/scope/customer-scope.js';
import { FinancialReadService, summaryRows } from '../src/payments/financial-read.service.js';
import { bindStaffAdminScope } from '../src/staff/staff-scope.js';
import {
  allSummaryRowCandidates,
  comparedSummaryRowCandidates,
  installInvokerSummaryCandidate,
  orderSummaryRows,
} from './support/cash-summary-candidates.js';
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
    const ago = (interval: string) => sql`greatest(now() - ${interval}::interval,
      CASE WHEN ${interval}::interval < interval '1 day'
        THEN date_trunc('day', now(), (SELECT timezone FROM app.sites WHERE id = ${siteId})) END)`;
    await sql`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status)
      VALUES (${periodId}, ${atlas}, ${siteId}, ${customerId}, ${membershipId},
        date '2019-01-01' + ${key * 40}::int, date '2019-01-01' + ${key * 40 + 31}::int, date '2019-01-01' + ${key * 40}::int,
        ${amountMinor}, 'expected')`;
    await sql`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at,
        recorded_at, recorded_by_auth_user_id, collected_site_id)
      VALUES (${paymentId}, ${atlas}, ${periodId}, ${amountMinor}, ${ago(receivedAgo)},
        ${ago(receivedAgo)}, ${collector}, ${siteId})`;
    if (reversedAgo !== undefined) {
      await sql`INSERT INTO app.payment_reversals(organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at)
        VALUES (${atlas}, ${paymentId}, ${atlasOwner}, 'history fixture', ${ago(reversedAgo)})`;
    }
  });
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  await installInvokerSummaryCandidate(harness.admin);
  await payment(1, atlasTwo, id(51), id(71), '90 days', atlasManager, 1100);
  await payment(2, atlasOne, id(50), id(70), '90 days', atlasOwner, 2200, '1 minute');
  await payment(3, atlasOne, id(50), id(70), '2 minutes', atlasOwner, 3300);
  await payment(4, atlasOne, id(50), id(70), '100 days', atlasOwner, 4400, '80 days');
  await payment(5, atlasTwo, id(51), id(71), '40 days', atlasOwner, 5500);
  await harness.admin`SELECT private.rebuild_dashboard_cash_site(s.organization_id, s.id)
    FROM app.sites s WHERE s.organization_id = ${atlas}`;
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

describe('cash summary candidate parity over history', () => {
  describe.each(comparedSummaryRowCandidates)('%s candidate', (candidateName) => {
    it.each([
      ['the Owner', atlasOwner],
      ['the assigned Manager', atlasManager],
    ])('keeps zero historical groups and late reversals identical to the legacy rows for %s', async (_name, actor) => {
      const { legacy, candidate } = await new CredentialGateService(harness.database).withAllowedIdentityRead({ id: actor }, async (tx) => {
        const scope = await resolveScope(tx, actor, atlas);
        if (scope.role === 'owner') await bindStaffAdminScope(tx, scope);
        return { legacy: await summaryRows(tx, scope), candidate: await allSummaryRowCandidates[candidateName](tx, scope) };
      }, undefined, 'repeatable read');

      expect(orderSummaryRows(candidate)).toEqual(orderSummaryRows(legacy));
    });
  });

  it('keeps each identity on its own rows after the invoker plan is reused on one pooled connection', async () => {
    const read = (actor: string) => new CredentialGateService(harness.database).withAllowedIdentityRead({ id: actor }, async (tx) => {
      const scope = await resolveScope(tx, actor, atlas);
      if (scope.role === 'owner') await bindStaffAdminScope(tx, scope);
      return { legacy: await summaryRows(tx, scope), candidate: await allSummaryRowCandidates.invoker(tx, scope) };
    }, undefined, 'repeatable read');

    for (let run = 0; run < 7; run += 1) {
      const owner = await read(atlasOwner);
      const manager = await read(atlasManager);

      expect(orderSummaryRows(owner.candidate)).toEqual(orderSummaryRows(owner.legacy));
      expect(orderSummaryRows(manager.candidate)).toEqual(orderSummaryRows(manager.legacy));
      expect(owner.candidate.some((row) => row.siteId === atlasTwo)).toBe(true);
      expect(manager.candidate.some((row) => row.siteId === atlasTwo)).toBe(false);
    }
  });
});
