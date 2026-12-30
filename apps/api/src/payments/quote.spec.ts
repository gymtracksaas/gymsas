import { describe, expect, it } from 'vitest';
import { agreementQuote, calculateQuote, minorUnits, periodQuote, planQuote, priceAfterPercentOff, quoteDiffers } from './quote.js';

const memberId = '11111111-1111-4111-8111-111111111111';
const siteId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const otherId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const plan = { id: '66666666-6666-4666-8666-666666666666', name: 'Mensuel', price: '200.00', durationMonths: 1 };

describe('one calculation for every payment', () => {
  it('gives the same line and total for a plan, a saved agreement and an owed period', () => {
    const agreement = agreementQuote({
      customerId: memberId, siteId, membershipPlanId: plan.id, startDate: '2026-12-01', endDate: '2026-12-31', priceMinor: 20000n,
    }, plan.name);
    const period = periodQuote(
      { memberId, siteId, startsOn: '2026-12-01', endsOnExclusive: '2027-01-01', priceMinor: '20000' }, plan,
    );
    for (const quote of [planQuote(plan), planQuote(plan, { memberId, siteId }), agreement, period]) {
      expect(quote.totalMinor).toBe('20000');
      expect(quote.lines).toEqual([{ kind: 'membership', label: 'Mensuel', quantity: 1, unitMinor: '20000', amountMinor: '20000' }]);
    }
    expect(period.version).toBe(agreement.version);
  });

  it('shows an offer as its own line and keeps it on an owed period', () => {
    const lines = [
      { kind: 'membership', label: 'Mensuel', quantity: 1, unitMinor: '20000', amountMinor: '20000' },
      { kind: 'discount', label: 'Rentrée', quantity: 1, unitMinor: '-5000', amountMinor: '-5000' },
    ];
    const offered = planQuote(plan, undefined, { name: 'Rentrée', priceMinor: '15000' });
    const owed = periodQuote({
      memberId, siteId, startsOn: '2026-12-01', endsOnExclusive: '2027-01-01', priceMinor: '15000',
      offer: { name: 'Rentrée', originalMinor: '20000' },
    }, plan);
    for (const quote of [offered, owed]) expect(quote).toMatchObject({ totalMinor: '15000', lines });
    expect(quoteDiffers(offered, planQuote(plan).version)).toBe(true);
  });

  it('changes the version when one line changes and the total stays the same', () => {
    const terms = { memberId, siteId, planId: plan.id, durationMonths: 1, startDate: null, endDate: null };
    const lines = (membership: bigint, fee: bigint, quantity = 1) => calculateQuote(terms, [
      { kind: 'membership', label: 'Mensuel', quantity: 1, unitMinor: membership },
      { kind: 'fee', label: 'Badge', quantity, unitMinor: fee },
    ]);
    const quotes = [lines(20000n, 10000n), lines(25000n, 5000n), lines(20000n, 5000n, 2)];
    expect(quotes.map(({ totalMinor }) => totalMinor)).toEqual(['30000', '30000', '30000']);
    expect(new Set(quotes.map(({ version }) => version)).size).toBe(3);
  });

  it('protects the member, the site, the plan, its duration and the dates', () => {
    const terms = { memberId, siteId, planId: plan.id, durationMonths: 1, startDate: '2026-12-01', endDate: '2026-12-31' };
    const line = [{ kind: 'membership' as const, label: 'Mensuel', quantity: 1, unitMinor: 20000n }];
    const { version } = calculateQuote(terms, line);
    for (const change of [
      { memberId: otherId }, { siteId: otherId }, { planId: otherId }, { durationMonths: 2 },
      { startDate: '2026-12-02' }, { endDate: '2027-01-01' },
    ]) expect(quoteDiffers(calculateQuote({ ...terms, ...change }, line), version)).toBe(true);
    expect(quoteDiffers(calculateQuote(terms, line), version)).toBe(false);
    expect(quoteDiffers(calculateQuote(terms, line), undefined)).toBe(false);
  });
});

describe('whole centimes', () => {
  it('reads a price without decimal arithmetic', () => {
    expect(['0.00', '0.05', '199.99', '9999999999.99'].map(minorUnits)).toEqual([0n, 5n, 19999n, 999999999999n]);
  });

  it('rounds the final price of a percentage down', () => {
    expect(priceAfterPercentOff(19999n, 15)).toBe(16999n);
    expect(priceAfterPercentOff(20000n, 15)).toBe(17000n);
    expect(priceAfterPercentOff(19999n, 0)).toBe(19999n);
    expect(priceAfterPercentOff(19999n, 100)).toBe(0n);
    for (const percent of [-1, 101, 1.5]) expect(() => priceAfterPercentOff(19999n, percent)).toThrow(RangeError);
  });
});
