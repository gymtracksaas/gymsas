import { describe, expect, it } from 'vitest';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { offerInput, offerPrice, offerStateInput } from './offer.js';

const plan = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const body = {
  name: ' Rentrée ', audience: 'new', reduction: 'percent', amount: null, percentOff: 20,
  startsOn: '2026-09-01', endsOn: '2026-09-30', planIds: [plan],
};

describe('offer input', () => {
  it('reads a percentage, an amount off and a special price', () => {
    expect(offerInput(body)).toEqual({
      name: 'Rentrée', audience: 'new', reduction: 'percent', amountMinor: null, percentOff: 20,
      startsOn: '2026-09-01', endsOn: '2026-09-30', planIds: [plan],
    });
    expect(offerInput({ ...body, reduction: 'amount', amount: '50.00', percentOff: null }))
      .toMatchObject({ reduction: 'amount', amountMinor: 5000n, percentOff: null });
    expect(offerInput({ ...body, reduction: 'price', amount: '199.50', percentOff: null, startsOn: null, endsOn: null }))
      .toMatchObject({ reduction: 'price', amountMinor: 19950n, startsOn: null, endsOn: null });
  });

  it.each([
    null,
    {},
    { ...body, name: ' ' },
    { ...body, name: 'a'.repeat(101) },
    { ...body, audience: 'members' },
    { ...body, reduction: 'gift' },
    { ...body, percentOff: 0 },
    { ...body, percentOff: 100 },
    { ...body, percentOff: 12.5 },
    { ...body, amount: '50.00' },
    { ...body, reduction: 'amount', amount: '50.00' },
    { ...body, reduction: 'amount', amount: '0.00', percentOff: null },
    { ...body, reduction: 'price', amount: '-1.00', percentOff: null },
    { ...body, reduction: 'price', amount: null, percentOff: null },
    { ...body, startsOn: '2026-10-01' },
    { ...body, endsOn: '2026-09-31' },
    { ...body, planIds: [] },
    { ...body, planIds: [plan, plan.toUpperCase()] },
    { ...body, planIds: ['plan'] },
    { ...body, organizationId: plan },
  ])('refuses %j', (value) => {
    expect(() => offerInput(value)).toThrow(CustomerDomainError);
  });
});

describe('offer state input', () => {
  it('reads only active and ended', () => {
    expect(offerStateInput({ state: 'active' })).toBe('active');
    expect(offerStateInput({ state: 'ended' })).toBe('ended');
    for (const value of [null, {}, { state: 'planned' }, { state: 'active', extra: true }]) {
      expect(() => offerStateInput(value)).toThrow(CustomerDomainError);
    }
  });
});

describe('offer price', () => {
  const percent = (percentOff: number) => ({ reduction: 'percent', amountMinor: null, percentOff }) as const;
  const amount = (amountMinor: bigint) => ({ reduction: 'amount', amountMinor, percentOff: null }) as const;
  const special = (amountMinor: bigint) => ({ reduction: 'price', amountMinor, percentOff: null }) as const;

  it('gives the new price and rounds a percentage down', () => {
    expect(offerPrice(25000n, percent(20))).toBe(20000n);
    expect(offerPrice(9999n, percent(15))).toBe(8499n);
    expect(offerPrice(25000n, amount(5000n))).toBe(20000n);
    expect(offerPrice(25000n, special(19900n))).toBe(19900n);
  });

  it('gives no price when nothing would be left to pay or nothing would be reduced', () => {
    expect(offerPrice(5000n, amount(5000n))).toBeNull();
    expect(offerPrice(4000n, amount(5000n))).toBeNull();
    expect(offerPrice(1n, percent(50))).toBeNull();
    expect(offerPrice(0n, percent(20))).toBeNull();
    expect(offerPrice(25000n, special(25000n))).toBeNull();
    expect(offerPrice(25000n, special(30000n))).toBeNull();
  });
});
