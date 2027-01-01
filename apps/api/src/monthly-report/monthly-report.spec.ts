import { describe, expect, it } from 'vitest';

import { reportListInput } from './monthly-report-list.js';
import { monthlyReport, type ReportRow } from './monthly-report.js';
import { reportMonth } from './monthly-report.service.js';

const row = (siteId: string, metric: string, count: number, amountMinor: number, id: string | null = null, label: string | null = null): ReportRow =>
  ({ siteId, metric, id, label, count, amountMinor: String(amountMinor) });
const place = (id: string, missing: ('archives' | 'unpaid')[] = []) => ({ id, name: id, started: true, finished: true, missing });

describe('monthlyReport', () => {
  it('adds the sites and keeps the detail out of the total', () => {
    const report = monthlyReport({
      sites: [place('casa'), place('rabat')],
      rows: [
        row('casa', 'paid', 1, 30_000), row('casa', 'membership_money', 1, 15_000, 'a', 'A'), row('casa', 'insurance', 1, 15_000),
        row('rabat', 'paid', 1, 20_000), row('rabat', 'cancelled', 1, -5_000), row('rabat', 'membership_money', 0, 15_000, 'a', 'A'),
      ],
    });
    expect(report.sites.map((site) => site.report.collected.amountMinor)).toEqual(['30000', '15000']);
    expect(report.total.collected).toEqual({
      amountMinor: '45000', paid: { count: 2, amountMinor: '50000' }, cancelled: { count: 1, amountMinor: '5000' },
    });
    expect(report.total.plans).toEqual([{ id: 'a', name: 'A', count: 0, amountMinor: '30000' }]);
  });

  it('sorts plans by sales before money', () => {
    const { total } = monthlyReport({
      sites: [place('casa')],
      rows: [
        row('casa', 'plan', 5, 0, 'b', 'B'), row('casa', 'membership_money', 5, 900_000, 'b', 'B'),
        row('casa', 'plan', 20, 0, 'a', 'A'), row('casa', 'membership_money', 20, 100, 'a', 'A'),
      ],
    });
    expect(total.plans.map(({ id, count }) => [id, count])).toEqual([['a', 20], ['b', 5]]);
  });

  it('never replaces a value that was not saved by zero', () => {
    const report = monthlyReport({ sites: [place('casa', ['archives']), place('rabat')], rows: [] });
    expect(report.sites[0]?.report).toMatchObject({ returns: null, automaticArchives: null, unpaidArchived: null });
    expect(report.sites[1]?.report).toMatchObject({ returns: 0, automaticArchives: 0 });
    expect(report.total).toMatchObject({ returns: null, unpaid: { count: 0, amountMinor: '0' } });
  });
});

describe('reportMonth', () => {
  it('ends on the first day of the next month', () => {
    expect(reportMonth('2026-12')).toEqual({ month: '2026-12', from: '2026-12-01', until: '2027-01-01', previous: '2026-11-01' });
    expect(reportMonth('2027-01').previous).toBe('2026-12-01');
  });
  it.each([undefined, '', '2026-00', '2026-13', '26-01', ['2026-01']])('refuses %j', (raw) => {
    expect(() => reportMonth(raw)).toThrow();
  });
});

describe('reportListInput', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  it('reads the number, the site, the item and the page', () => {
    expect(reportListInput({ number: 'plans', siteId: id, item: id, offset: '50' })).toEqual({
      metrics: ['plan'], sources: [], siteId: id, item: id, offset: 50,
    });
    expect(reportListInput({ number: 'departures', item: 'price' })).toMatchObject({ item: 'price', sources: ['departures'] });
  });
  it.each([
    {}, { number: 'toString' }, { number: 'paid' }, { number: 'plans', item: 'price' }, { number: 'departures', item: id },
    { number: 'collected', item: id }, { number: 'plans', siteId: 'casa' }, { number: 'plans', offset: '-1' },
    { number: 'plans', offset: 'x' }, { number: 'plans', offset: ['1'] },
  ])('refuses %j', (query) => {
    expect(() => reportListInput(query)).toThrow();
  });
});
