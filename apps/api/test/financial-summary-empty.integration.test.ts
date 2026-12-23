import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import {
  customerFixture,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas, atlasOwner } = customerFixture;
const zero = { count: 0, netAmountMinor: '0', reversedCount: 0, reversedAmountMinor: '0' };

let harness: CustomerPostgresHarness;

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
});

afterAll(async () => {
  await harness?.close();
});

describe('cash summary without payment history', () => {
  it('returns zero totals with no site or assistant rows', async () => {
    const summary = await new FinancialReadService(harness.database, RbacRolloutState.disabled())
      .summary({ id: atlasOwner }, atlas);

    expect(summary.today).toEqual(zero);
    expect(summary.week).toEqual(zero);
    expect(summary.month).toEqual(zero);
    expect(summary.sites).toEqual([]);
    expect(summary.collectors).toEqual([]);
    expect(summary.assistants).toEqual([]);
  });
});
