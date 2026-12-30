import type { Bucket, Buckets, SummaryOracle } from './dashboard-oracle.js';
import type { FixtureEvent } from './perf-seed.js';

function partsOf(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(instant);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return { year: Number(value('year')), month: Number(value('month')), day: Number(value('day')) };
}

function pad(value: number, width = 2) {
  return String(value).padStart(width, '0');
}

function format(date: Date) {
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function calendarDate(text: string) {
  const [year, month, day] = text.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day));
}

export function localDate(instant: Date, timeZone: string): string {
  const { year, month, day } = partsOf(instant, timeZone);
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

export function addDays(date: string, days: number): string {
  const moved = calendarDate(date);
  moved.setUTCDate(moved.getUTCDate() + days);
  return format(moved);
}

export function weekStart(date: string): string {
  const weekday = calendarDate(date).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}

export function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

export type Boundaries = { today: string; week: string; month: string };

export function boundaries(now: Date, timeZone: string): Boundaries {
  const today = localDate(now, timeZone);
  return { today, week: weekStart(today), month: monthStart(today) };
}

export function modelBuckets(eventDay: string, edges: Boundaries) {
  return { today: eventDay >= edges.today, week: eventDay >= edges.week, month: eventDay >= edges.month };
}

const periods = ['today', 'week', 'month'] as const;

function empty(): Bucket {
  return { count: 0, net: 0n, reversedCount: 0, reversedAmount: 0n };
}

function emptyBuckets(): Buckets {
  return { today: empty(), week: empty(), month: empty() };
}

export function modelOracle(
  events: readonly FixtureEvent[],
  visibleSites: readonly string[] | null,
  now: Date,
  timeZone: string,
  siteNames: ReadonlyMap<string, string>,
): SummaryOracle {
  const edges = boundaries(now, timeZone);
  const today = edges.today;
  const oracle: SummaryOracle = {
    siteIds: [], siteNames: new Map(), sites: new Map(), collectors: new Map(), organization: emptyBuckets(), groups: 0,
  };
  const visible = events.filter((event) => visibleSites === null || visibleSites.includes(event.collectedSite));
  const groups = new Set<string>();
  for (const event of visible) {
    groups.add(`${event.collectedSite}/${event.collector}`);
    if (!oracle.sites.has(event.collectedSite)) {
      oracle.sites.set(event.collectedSite, emptyBuckets());
      oracle.siteIds.push(event.collectedSite);
      oracle.siteNames.set(event.collectedSite, siteNames.get(event.collectedSite) ?? '');
    }
    if (!oracle.collectors.has(event.collector)) oracle.collectors.set(event.collector, emptyBuckets());
    const { receivedDaysAgo, reversedDaysAgo } = event;
    const amount = BigInt(event.amount);
    const sameDay = reversedDaysAgo === receivedDaysAgo;
    const received = modelBuckets(addDays(today, -receivedDaysAgo), edges);
    const reversed = reversedDaysAgo === undefined ? undefined : modelBuckets(addDays(today, -reversedDaysAgo), edges);
    const targets = [oracle.sites.get(event.collectedSite), oracle.collectors.get(event.collector), oracle.organization];
    for (const period of periods) {
      for (const target of targets) {
        if (!target) continue;
        const bucket = target[period];
        if (received[period] && !sameDay) {
          bucket.count += 1;
          bucket.net += amount;
        }
        if (reversed?.[period]) {
          bucket.reversedCount += 1;
          bucket.reversedAmount += amount;
          if (!sameDay) bucket.net -= amount;
        }
      }
    }
  }
  oracle.groups = groups.size;
  return oracle;
}
