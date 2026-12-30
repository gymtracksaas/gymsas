import { describe, expect, it } from 'vitest';
import { insuranceCollection, insuranceCheckoutQuote, insuranceConfirmation } from './insurance-collection.js';
import { planQuote } from '../payments/quote.js';
import type { InsuranceSettings } from '../gym-details/gym-details.validation.js';

const required: InsuranceSettings = { enabled: true, kind: 'yearly', priceMinor: '10000', required: true };
const base = { paidOn: '2027-03-10', membershipStartsOn: '2027-03-20', coverage: [], selected: false };
const membership = planQuote({ id: 'plan', name: 'Mensuel', price: '200.00', durationMonths: 1 });

describe('insurance collection decision', () => {
  it('requires a separate charge at the membership start, even when not selected', () => {
    expect(insuranceCollection(required, base)).toEqual({
      status: 'due', required: true, selected: true, kind: 'yearly', priceMinor: '10000',
      startsOn: '2027-03-20', endsOn: '2028-03-19',
    });
  });
  it('does not collect when disabled or optional and declined', () => {
    expect(insuranceCollection({ ...required, enabled: false }, base)).toEqual({ status: 'disabled' });
    expect(insuranceCollection({ ...required, required: false }, base)).toMatchObject({ status: 'due', required: false, selected: false });
    expect(insuranceCollection({ ...required, required: false }, { ...base, selected: true })).toMatchObject({ status: 'due', selected: true });
  });
  it('checks the first day rather than the payment day or the entire membership', () => {
    const coverage = [{ startsOn: '2026-03-15', endsOn: '2027-03-14', cancelled: false }];
    expect(insuranceCollection(required, { ...base, coverage })).toMatchObject({ status: 'due', startsOn: '2027-03-15' });
    expect(insuranceCollection(required, { ...base, coverage, membershipStartsOn: '2027-03-14' })).toEqual({ status: 'covered' });
  });
  it('calculates the next calendar year, ignores cancelled coverage and preserves lifelong cover', () => {
    expect(insuranceCollection({ ...required, kind: 'calendar' }, {
      ...base, paidOn: '2027-12-20', membershipStartsOn: '2028-01-01',
      coverage: [{ startsOn: '2027-01-01', endsOn: '2027-12-31', cancelled: false }],
    })).toMatchObject({ startsOn: '2028-01-01', endsOn: '2028-12-31' });
    const lifetime = { startsOn: '2026-01-01', endsOn: null, cancelled: false };
    expect(insuranceCollection(required, { ...base, coverage: [lifetime] })).toEqual({ status: 'covered' });
    expect(insuranceCollection(required, { ...base, coverage: [{ ...lifetime, cancelled: true }] })).toMatchObject({ status: 'due' });
  });
  it('sells nothing that would overlap paid future cover and never blocks the membership', () => {
    const coverage = [{ startsOn: '2027-03-21', endsOn: '2028-03-20', cancelled: false }];
    for (const selected of [false, true]) {
      expect(insuranceCollection(required, { ...base, coverage, selected })).toEqual({ status: 'unavailable' });
    }
  });
  it('renews alone during the last 30 days, once, and continues after the current end', () => {
    const current = { startsOn: '2026-03-15', endsOn: '2027-03-14', cancelled: false };
    const alone = { ...base, membershipStartsOn: null, selected: true };
    expect(insuranceCollection(required, { ...alone, paidOn: '2027-03-01', coverage: [current] }))
      .toMatchObject({ status: 'due', startsOn: '2027-03-15', endsOn: '2028-03-14' });
    expect(insuranceCollection(required, { ...alone, paidOn: '2027-02-12', coverage: [current] })).toMatchObject({ status: 'due' });
    expect(insuranceCollection(required, { ...alone, paidOn: '2027-02-11', coverage: [current] })).toEqual({ status: 'covered' });
    expect(insuranceCollection(required, { ...alone, paidOn: '2027-03-01', coverage: [
      current, { startsOn: '2027-03-15', endsOn: '2028-03-14', cancelled: false },
    ] })).toEqual({ status: 'covered' });
    expect(insuranceCollection(required, { ...alone, paidOn: '2027-03-01', coverage: [{ ...current, endsOn: null }] })).toEqual({ status: 'covered' });
  });
});

describe('cash confirmation quote', () => {
  const due = insuranceCollection(required, base);
  it('adds one separate insurance line, and binds the price and effective coverage to the confirmation', () => {
    const quote = insuranceCheckoutQuote(membership, due, 'cash');
    expect(quote.totalMinor).toBe('30000');
    expect(quote.lines.map(line => [line.kind, line.amountMinor])).toEqual([['membership', '20000'], ['insurance', '10000']]);
    expect(quote.version).not.toBe(membership.version);
    const laterDate = insuranceCollection(required, { ...base, membershipStartsOn: '2027-03-21' });
    expect(insuranceCheckoutQuote(membership, laterDate, 'cash').version).not.toBe(quote.version);
  });
  it('collects only insurance for an unpaid or free membership, without inventing paid membership money', () => {
    const unpaid = insuranceCheckoutQuote(membership, due, 'later');
    expect(unpaid.totalMinor).toBe('10000');
    expect(unpaid.lines.map(line => line.kind)).toEqual(['insurance']);
    const free = insuranceCheckoutQuote(planQuote({ id: 'free', name: 'Gratuit', price: '0.00', durationMonths: 1 }), due, 'cash');
    expect(free.totalMinor).toBe('10000');
    expect(free.lines.map(line => line.kind)).toEqual(['insurance']);
  });
  it('preserves the exact existing quote when there is no insurance to collect', () => {
    expect(insuranceCheckoutQuote(membership, { status: 'covered' }, 'cash')).toBe(membership);
    expect(insuranceCheckoutQuote(membership, insuranceCollection({ ...required, required: false }, base), 'cash')).toBe(membership);
  });
});

it('binds both optional selections to the requested member, site, dates and cash choice', () => {
  const due = insuranceCollection({ ...required, required: false }, base);
  const binding = { memberId: 'member', siteId: 'site', startsOn: base.membershipStartsOn, endsOn: '2027-04-19' };
  const prompt = insuranceConfirmation(membership, due, 'cash', binding);
  expect(prompt?.insurance.selected).toBe(false);
  expect(prompt?.alternative?.quote.totalMinor).toBe('30000');
  expect(prompt?.alternative?.version).not.toBe(prompt?.version);
  expect(insuranceConfirmation(membership, due, 'cash', { ...binding, memberId: 'another' })?.version).not.toBe(prompt?.version);
  expect(insuranceConfirmation(membership, due, 'later', binding)?.alternative?.quote.totalMinor).toBe('10000');
});
