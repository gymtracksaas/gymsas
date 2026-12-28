import { describe, expect, it } from 'vitest';

import {
  compareLedgerPage,
  expectedLedgerPage,
  incidentFilterCases,
  incidentPayments as incidentFixturePayments,
  incidentSiteCasablancaId,
  incidentSiteTokyoId,
  incidentStaffId,
  ramadanFilterCases,
  ramadanPayments,
} from './ledger-fixture.js';

const incidentPayments = incidentFixturePayments.map((payment) => payment.receivedLocal
  ? { ...payment, receivedAtExpected: '2026-11-30T23:30:00.000Z' }
  : payment);

function pageResponse(page: ReturnType<typeof expectedLedgerPage>) {
  return {
    items: page.items.map((item) => ({
      id: item.id,
      membershipId: item.membershipId,
      siteId: item.siteId,
      amountMinor: item.amountMinor,
      receivedAt: item.receivedAt ?? '2026-12-01T00:00:00.000Z',
      recordedAt: item.recordedAt,
      recordedBy: { id: item.recordedByAuthUserId },
      reversal: item.reversal,
    })),
    hasMore: page.hasMore,
    limit: page.limit,
    offset: page.offset,
  };
}

describe('ledger fixture oracle', () => {
  it('enumerates incident IDs, totals, ordering and inclusive local date bounds', () => {
    const all = expectedLedgerPage(incidentPayments, incidentFilterCases.all, 25, 0);
    expect(all.items).toHaveLength(11);
    expect(all.items.reduce((sum, item) => sum + BigInt(item.amountMinor), 0n)).toBe(116666n);
    expect(all.hasMore).toBe(false);
    const counts = Object.fromEntries(Object.entries(incidentFilterCases).map(([name, filter]) => [
      name, expectedLedgerPage(incidentPayments, filter, 25, 0).items.length,
    ]));
    expect(counts).toEqual({
      all: 11,
      lower_nov1: 11,
      lower_dec1: 8,
      upper_nov30: 3,
      both_nov: 3,
      same_day_dec5: 2,
      future_2027: 0,
      collector_dec: 3,
      site_casablanca_dec: 6,
    });
    const ordered = [...all.items].sort((left, right) => {
      const byTime = Date.parse(right.recordedAt) - Date.parse(left.recordedAt);
      return byTime || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0);
    });
    expect(all.items.map((item) => item.id)).toEqual(ordered.map((item) => item.id));
    const tied = all.items.filter((item) => item.recordedAt === '2026-12-10T12:00:00.000Z');
    expect(tied).toHaveLength(2);
    expect(tied.map((item) => item.id)).toEqual(tied.map((item) => item.id).sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)).reverse());
  });

  it('applies collection-site timezones to cross-site receipts and scoped visibility', () => {
    const crossSite = incidentPayments.find((payment) => payment.amountMinor === '10505')!;
    expect(crossSite.periodSiteId).toBe(incidentSiteCasablancaId);
    expect(crossSite.collectedSiteId).toBe(incidentSiteTokyoId);
    const december = expectedLedgerPage(incidentPayments, { receivedFrom: '2026-12-01' }, 25, 0);
    expect(december.items.map((item) => item.id)).toContain(crossSite.id);
    const november = expectedLedgerPage(incidentPayments, { receivedTo: '2026-11-30' }, 25, 0);
    expect(november.items.map((item) => item.id)).not.toContain(crossSite.id);
    const staff = expectedLedgerPage(incidentPayments, {}, 25, 0, [incidentSiteCasablancaId]);
    expect(staff.items).toHaveLength(9);
    expect(staff.items.find((item) => item.amountMinor === '10909')).toMatchObject({
      siteId: incidentSiteCasablancaId, membershipId: null,
    });
    expect(staff.items.map((item) => item.id)).not.toContain(crossSite.id);
    const staffCollector = expectedLedgerPage(incidentPayments, { recordedByAuthUserId: incidentStaffId }, 25, 0, [incidentSiteCasablancaId]);
    expect(staffCollector.items.map((item) => item.id)).not.toContain(crossSite.id);
  });

  it('walks page size two without duplicates or omissions', () => {
    const full = expectedLedgerPage(incidentPayments, {}, 25, 0);
    const seen: string[] = [];
    const flags: boolean[] = [];
    for (let offset = 0; offset < 11; offset += 2) {
      const page = expectedLedgerPage(incidentPayments, {}, 2, offset);
      seen.push(...page.items.map((item) => item.id));
      flags.push(page.hasMore);
    }
    expect(seen).toEqual(full.items.map((item) => item.id));
    expect(new Set(seen).size).toBe(11);
    expect(flags).toEqual([true, true, true, true, true, false]);
  });

  it('keeps both Casablanca Ramadan transition days intact', () => {
    for (const filter of Object.values(ramadanFilterCases)) {
      expect(expectedLedgerPage(ramadanPayments, filter, 25, 0).items).toHaveLength(4);
    }
    expect(expectedLedgerPage(ramadanPayments, { receivedFrom: '2026-02-15', receivedTo: '2026-02-15' }, 25, 0)
      .items.map((item) => item.amountMinor)).toEqual(['20404', '20303', '20202', '20101']);
    expect(expectedLedgerPage(ramadanPayments, { receivedFrom: '2026-03-22', receivedTo: '2026-03-22' }, 25, 0)
      .items.map((item) => item.amountMinor)).toEqual(['30404', '30303', '30202', '30101']);
  });

  it('requires exact numeric pagination metadata, including on empty pages', () => {
    const expected = expectedLedgerPage(incidentPayments, incidentFilterCases.future_2027, 2, 4);
    const valid = pageResponse(expected);
    expect(valid.items).toEqual([]);
    expect(compareLedgerPage(valid, expected)).toEqual([]);
    expect(compareLedgerPage({ items: [], hasMore: false, offset: 4 }, expected)).toEqual([
      'limit expected 2 got undefined',
    ]);
    expect(compareLedgerPage({ items: [], hasMore: false, limit: 2 }, expected)).toEqual([
      'offset expected 4 got undefined',
    ]);
    expect(compareLedgerPage({ ...valid, limit: '2', offset: 0 }, expected)).toEqual([
      'limit expected 2 got 2',
      'offset expected 4 got 0',
    ]);
  });

  it('rejects fulfilled responses with wrong ids, amounts, order, flags or duplicates', () => {
    const expected = expectedLedgerPage(incidentPayments, incidentFilterCases.lower_dec1, 25, 0);
    const valid = pageResponse(expected);
    expect(compareLedgerPage(valid, expected)).toEqual([]);
    const midnightIndex = expected.items.findIndex((item) => item.amountMinor === '10404');
    if (midnightIndex < 0) throw new Error('Missing midnight fixture receipt');
    const mutations: unknown[] = [
      { ...valid, items: valid.items.slice(0, -1) },
      { ...valid, items: [...valid.items].reverse() },
      { ...valid, items: valid.items.map((item, index) => (index === 3 ? { ...item, amountMinor: '99999' } : item)) },
      { ...valid, hasMore: true },
      { ...valid, items: [valid.items[0], ...valid.items.slice(0, -1)] },
      { ...valid, items: valid.items.map((item, index) => (index === 0 ? { ...item, id: expected.items[1]!.id } : item)) },
      { ...valid, items: valid.items.map((item, index) => (index === midnightIndex ? { ...item, receivedAt: '2026-12-01T00:00:00.000Z' } : item)) },
    ];
    for (const mutated of mutations) {
      expect(compareLedgerPage(mutated, expected).length, 'mutation must fail oracle').toBeGreaterThan(0);
    }
  });
});
