import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { exportFiles } from '../src/gym-export/export-files.js';
import { MonthlyReportService } from '../src/monthly-report/monthly-report.service.js';
import {
  customerFixture as f, id, startCustomerPostgres, type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import { reportEvents } from './support/report-events.js';

const casa = f.atlasOne;
const rabat = f.atlasTwo;
let harness: CustomerPostgresHarness;
let events: ReturnType<typeof reportEvents>;

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  events = reportEvents(harness.admin);
  await events.openSources();
}, 60_000);
afterAll(async () => harness?.close());

const budget = () => ({
  acquisitionTimeoutMs: 2_000, statementTimeoutMs: 5_000, lockTimeoutMs: 2_000,
  signal: new AbortController().signal, deadline: performance.now() + 8_000,
});
const service = () => new MonthlyReportService(new CredentialGateService(harness.database), { read: async () => null });
const read = (month: unknown, actor: string = f.atlasOwner, organization: string = f.atlas) =>
  service().read({ id: actor }, organization, month, budget());
const list = (query: Record<string, unknown>, actor: string = f.atlasOwner, organization: string = f.atlas) =>
  service().list({ id: actor }, organization, query, budget());
const file = (body: Record<string, unknown>, actor: string = f.atlasOwner, organization: string = f.atlas) =>
  service().file({ id: actor }, organization, body, budget());
const csvRows = (csv: Buffer) => csv.toString('utf8').slice(1).trimEnd().split('\r\n').map((line) => line.slice(1, -1).split('";"'));
const downloads = async () => (await harness.admin<{ actor: string }[]>`SELECT actor_auth_user_id AS actor FROM private.audit_events
  WHERE organization_id=${f.atlas} AND event_type='settings.report_downloaded'`).map(({ actor }) => actor);
type Report = Awaited<ReturnType<typeof read>>;
type Numbers = Report['total'];

const site = (report: Report, siteId: string): Numbers => {
  const found = report.sites.find((candidate) => candidate.id === siteId);
  if (!found) throw new Error('Expected the site in the report');
  return found.report;
};
const dirhams = (minor: string | undefined) => Number(minor) / 100;
const simple = (numbers: Numbers) => [
  dirhams(numbers.collected.amountMinor),
  dirhams(numbers.membershipsMinor),
  dirhams(numbers.insurance?.amountMinor),
  dirhams(numbers.fees?.amountMinor),
  dirhams(numbers.cashReturned?.amountMinor),
  dirhams(numbers.unpaid?.amountMinor),
  dirhams(numbers.unpaidArchived?.amountMinor),
  numbers.registrations,
  numbers.renewals,
  numbers.plans.reduce((sum, plan) => sum + plan.count, 0),
  numbers.returns,
  numbers.departures?.reasons.find(({ reason }) => reason === 'price')?.count ?? 0,
  numbers.automaticArchives,
  numbers.offers?.reduce((sum, offer) => sum + offer.count, 0),
  dirhams(numbers.cashDifferences?.amountMinor),
];
const table = (report: Report) => [simple(site(report, casa)), simple(site(report, rabat)), simple(report.total)];

describe('the prepared months', () => {
  it('gives the expected results and keeps August after the events of September', async () => {
    const plan = await events.plan('Mensuel préparé', 20_000);
    const offer = { id: randomUUID(), name: 'Rentrée', offMinor: 5_000 };
    const fee = { id: randomUUID(), name: 'Inscription', amountMinor: 5_000 };

    const youssef = await events.register('Youssef', casa, '2026-07-01 10:00');
    await events.pay(await events.sell(youssef, plan, '2026-07-01 10:00'), casa, '2026-07-01 10:00');
    const salma = await events.register('Salma', casa, '2026-07-05 10:00');
    await events.sell(salma, plan, '2026-07-05 10:00');
    const nadia = await events.register('Nadia', rabat, '2026-07-06 10:00');
    await events.pay(await events.sell(nadia, plan, '2026-07-06 10:00'), rabat, '2026-07-06 10:00');

    const sara = await events.register('Sara', casa, '2026-08-03 10:00');
    await events.pay(await events.sell(sara, plan, '2026-08-03 10:00', offer), casa, '2026-08-03 10:00', { insurance: 10_000, fee });
    const karim = await events.register('Karim', rabat, '2026-08-10 10:00');
    const karimPaid = await events.pay(await events.sell(karim, plan, '2026-08-10 10:00'), rabat, '2026-08-10 10:00', { fee });
    const youssefPaid = await events.pay(await events.sell(youssef, plan, '2026-08-12 10:00'), casa, '2026-08-12 10:00');
    const omar = await events.register('Omar', casa, '2026-08-15 10:00');
    const omarSale = await events.sell(omar, plan, '2026-08-15 10:00');
    await events.archive(salma, '2026-08-20 10:00', { reason: 'price' });
    await events.archive(nadia, '2026-08-31 03:00', 'automatic');
    await events.closeCash(casa, '2026-08-31 20:00', 40_000, 50_000);

    const augustFirst = await read('2026-08');
    const august = [
      [500, 350, 100, 50, 0, 200, 200, 2, 1, 3, 0, 1, 0, 1, -100],
      [250, 200, 0, 50, 0, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0],
      [750, 550, 100, 100, 0, 200, 200, 3, 1, 4, 0, 1, 1, 1, -100],
    ];
    expect(table(augustFirst)).toEqual(august);

    await events.pay(omarSale, casa, '2026-09-02 10:00');
    await events.move(sara, rabat, '2026-09-03 10:00');
    await events.cancel(karimPaid, '2026-09-04 10:00');
    await events.pay(await events.sell(sara, plan, '2026-09-05 10:00'), rabat, '2026-09-05 10:00');
    await events.giveBack(karimPaid, rabat, 'drawer', '2026-09-06 10:00');
    await events.cancel(youssefPaid, '2026-09-08 10:00');
    await events.giveBack(youssefPaid, casa, 'other', '2026-09-08 11:00');
    await events.pay(await events.sell(youssef, plan, '2026-09-10 10:00', offer), casa, '2026-09-10 10:00');
    await events.bringBack(salma, '2026-09-15 10:00');
    const ilyas = await events.register('Ilyas', rabat, '2026-09-20 10:00');
    await events.pay(await events.sell(ilyas, plan, '2026-09-20 10:00'), rabat, '2026-09-20 10:00', { insurance: 10_000, fee });
    await harness.admin`UPDATE app.membership_plans SET price=999 WHERE id=${plan.id}`;

    expect(await read('2026-08')).toEqual(augustFirst);
    const september = await read('2026-09');
    expect(table(september)).toEqual([
      [150, 150, 0, 0, 200, 200, 0, 0, 1, 1, 1, 0, 0, 1, 0],
      [300, 200, 100, 0, 250, 0, 0, 1, 1, 2, 0, 0, 0, 0, 0],
      [450, 350, 100, 0, 450, 200, 0, 1, 2, 3, 1, 0, 0, 1, 0],
    ]);
    expect(september.total.cashToReturn).toEqual({ count: 0, amountMinor: '0' });
    expect(augustFirst.finished).toBe(true);
  });

  it('gives a list with the same lines or amount behind every number', async () => {
    for (const month of ['2026-08', '2026-09']) {
      const report = await read(month);
      for (const siteId of [casa, rabat, undefined]) {
        const numbers = siteId ? site(report, siteId) : report.total;
        const lines = async (number: string, item?: string) => list({ month, number, siteId, item });
        for (const [number, value] of [
          ['insurance', numbers.insurance], ['cash-returned', numbers.cashReturned], ['cash-to-return', numbers.cashToReturn],
          ['unpaid', numbers.unpaid], ['unpaid-archived', numbers.unpaidArchived], ['cash-differences', numbers.cashDifferences],
        ] as const) expect(await lines(number), number).toMatchObject({ available: true, ...value });
        for (const [number, value] of [
          ['registrations', numbers.registrations], ['imported-members', numbers.importedMembers], ['renewals', numbers.renewals],
          ['returns', numbers.returns], ['departures', numbers.departures?.count], ['automatic-archives', numbers.automaticArchives],
        ] as const) {
          const found = await lines(number);
          expect([found.count, found.lines, found.items.length], number).toEqual([value, value, value]);
        }
        expect((await lines('collected')).amountMinor).toBe(numbers.collected.amountMinor);
        expect((await lines('memberships')).amountMinor).toBe(numbers.membershipsMinor);
        expect((await lines('fees')).amountMinor).toBe(numbers.fees?.amountMinor);
        for (const plan of numbers.plans) {
          expect((await lines('plans', plan.id)).lines).toBe(plan.count);
          expect((await lines('memberships', plan.id)).amountMinor).toBe(plan.amountMinor);
        }
        for (const offer of numbers.offers ?? []) {
          expect(await lines('offers', offer.id)).toMatchObject({ count: offer.count, amountMinor: offer.amountMinor });
        }
      }
    }
    const departures = await list({ month: '2026-08', number: 'departures', item: 'price' });
    expect(departures.items).toMatchObject([{ siteId: casa, occurredAt: '2026-08-20T09:00:00.000Z', member: { name: 'Salma' } }]);
    expect((await list({ month: '2026-08', number: 'departures', item: 'moved' })).lines).toBe(0);
  });

  it('gives the same numbers in the files and in the payments of the gym export', async () => {
    const payments = exportFiles.find(({ name }) => name === 'paiements.csv');
    if (!payments) throw new Error('Expected the payments of the export');
    const column = (name: string) => payments.columns.indexOf(name);
    const exported = (await harness.database.withIdentity(f.atlasOwner, (tx) =>
      tx.execute<{ cells: string[] }>(payments.rows(f.atlas)))).map(({ cells }) => cells);
    const minor = (text: string | undefined) => Number(text?.replace(',', ''));
    for (const month of ['2026-08', '2026-09']) {
      const report = await read(month);
      for (const siteId of [casa, rabat, null]) {
        const numbers = siteId ? site(report, siteId) : report.total;
        const { bytes } = await file({ month, siteId, format: 'csv' });
        const rows = csvRows(bytes);
        const line = (name: string) => rows.find((cells) => cells[4] === name);
        expect(minor(line('Encaissé')?.[6])).toBe(Number(numbers.collected.amountMinor));
        expect(minor(line('Frais')?.[6])).toBe(Number(numbers.fees?.amountMinor));
        expect(minor(line('Impayés')?.[6])).toBe(Number(numbers.unpaid?.amountMinor));
        expect(minor(line('Argent rendu')?.[6])).toBe(Number(numbers.cashReturned?.amountMinor));
        expect(Number(line('Inscriptions')?.[5])).toBe(numbers.registrations);
        expect(Number(line('Renouvellements')?.[5])).toBe(numbers.renewals);
        for (const plan of numbers.plans) {
          expect([Number(line(plan.name)?.[5]), minor(line(plan.name)?.[6])]).toEqual([plan.count, Number(plan.amountMinor)]);
        }
        const siteName = report.sites.find((candidate) => candidate.id === siteId)?.name;
        const inMonth = (date: string | undefined) => date?.startsWith(month) ?? false;
        const collected = exported.filter((cells) => !siteName || cells[column('Site')] === siteName).reduce((sum, cells) =>
          sum + (inMonth(cells[column('Reçu le')]) ? minor(cells[column('Montant')]) : 0)
            - (inMonth(cells[column('Annulé le')]) ? minor(cells[column('Montant')]) : 0), 0);
        expect(collected).toBe(Number(numbers.collected.amountMinor));
      }
    }
  });

  it('agrees with the daily cash totals of Caisse and the Dashboard', async () => {
    await harness.admin`SELECT private.rebuild_dashboard_cash_site(organization_id,id) FROM app.sites WHERE organization_id=${f.atlas}`;
    for (const [month, from, until] of [['2026-08', '2026-08-01', '2026-09-01'], ['2026-09', '2026-09-01', '2026-10-01']] as const) {
      const report = await read(month);
      for (const siteId of [casa, rabat]) {
        const [cash] = await harness.admin<{ net: string }[]>`SELECT COALESCE(sum(
            net_amount_minor+cancelled_later_amount_minor-prior_reversed_amount_minor),0)::text AS net
          FROM app.dashboard_cash_daily WHERE organization_id=${f.atlas} AND site_id=${siteId}
            AND event_day>=${from}::date AND event_day<${until}::date`;
        expect(site(report, siteId).collected.amountMinor).toBe(cash?.net);
      }
    }
  });
});

describe('the rules of a month', () => {
  it('counts the lines of a payment once and uses the clock of the site', async () => {
    const plan = await events.plan('Mensuel lignes', 20_000);
    const member = await events.register('Lignes', casa, '2026-04-20 10:00');
    const fee = { id: randomUUID(), name: 'Badge', amountMinor: 5_000 };
    const offer = { id: randomUUID(), name: 'Mai', offMinor: 5_000 };
    await events.pay(await events.sell(member, plan, '2026-05-31 23:30', offer), casa, '2026-05-31 23:30', { insurance: 10_000, fee });
    const late = await events.register('Minuit', casa, '2026-06-01 00:30');
    const paid = await events.pay(await events.sell(late, plan, '2026-06-01 00:30'), casa, '2026-06-01 00:30');

    const may = (await read('2026-05')).total;
    expect(may.collected.amountMinor).toBe('30000');
    expect(may.fees).toEqual({ amountMinor: '5000', items: [{ id: fee.id, name: 'Badge', count: 1, amountMinor: '5000' }] });
    expect(may.registrations).toBe(0);
    const june = (await read('2026-06')).total;
    expect(june.collected.amountMinor).toBe('20000');
    expect(june.registrations).toBe(1);

    await events.cancel(paid, '2026-07-02 10:00', false);
    expect((await read('2026-06')).total).toEqual(june);
    const july = (await read('2026-07')).total;
    expect(july.collected.cancelled).toEqual({ count: 1, amountMinor: '20000' });
    expect(july.cashToReturn).toEqual({ count: 1, amountMinor: '20000' });
    await events.giveBack(paid, casa, 'other', '2026-10-02 10:00');
    expect((await read('2026-07')).total.cashToReturn).toEqual(july.cashToReturn);
    expect((await read('2026-10')).total.cashToReturn).toEqual({ count: 0, amountMinor: '0' });
  });

  it('counts a corrected sale once, for the corrected plan, and keeps the difference to give back', async () => {
    const wrong = await events.plan('Mauvaise formule', 25_000);
    const right = await events.plan('Bonne formule', 20_000);
    const member = await events.register('Correction', casa, '2026-02-03 10:00');
    const first = await events.pay(await events.sell(member, wrong, '2026-02-03 10:00'), casa, '2026-02-03 10:00');
    await events.cancel(first, '2026-02-04 10:00');
    const second = await events.pay(await events.sell(member, right, '2026-02-04 10:05'), casa, '2026-02-04 10:05', {}, 0);
    await events.replace(first, second, '2026-02-04 10:05');
    const report = (await read('2026-02')).total;
    expect(report.collected.amountMinor).toBe('20000');
    expect(report.renewals).toBe(0);
    expect(report.plans).toEqual([
      { id: right.id, name: 'Bonne formule', count: 1, amountMinor: '20000' },
      { id: wrong.id, name: 'Mauvaise formule', count: 0, amountMinor: '0' },
    ]);
    expect(report.cashToReturn).toEqual({ count: 1, amountMinor: '5000' });
  });

  it('compares a finished month with the whole month before and a running month with the same days', async () => {
    const finished = await read('2026-09');
    const { month, sites, total, previous } = await read('2026-08');
    expect(finished.previous).toEqual({ month, days: null, sites, total });
    expect(previous).toMatchObject({ month: '2026-07', days: null });
    const [clock] = await harness.admin<{ month: string; days: number; until: string; from: string }[]>`
      WITH today AS (SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date AS day)
      SELECT to_char(day,'YYYY-MM') AS month, (date_trunc('month',day)-interval '1 month')::date::text AS "from",
        LEAST(extract(day FROM day)::int,date_trunc('month',day)::date-(date_trunc('month',day)-interval '1 month')::date) AS days,
        ((date_trunc('month',day)-interval '1 month')::date
          +LEAST(extract(day FROM day)::int,date_trunc('month',day)::date-(date_trunc('month',day)-interval '1 month')::date))::text AS until
      FROM today`;
    if (!clock) throw new Error('Expected a clock');
    const plan = await events.plan('Mensuel en cours', 20_000);
    const member = await events.register('Comparé', casa, `${clock.from} 10:00`);
    await events.pay(await events.sell(member, plan, `${clock.from} 10:00`), casa, `${clock.from} 10:00`);
    if (clock.until < `${clock.month}-01`) {
      const later = await events.register('Hors comparaison', casa, `${clock.until} 00:30`);
      await events.pay(await events.sell(later, plan, `${clock.until} 00:30`), casa, `${clock.until} 00:30`);
    }
    const running = await read(clock.month);
    expect(running.finished).toBe(false);
    expect(running.previous.days).toBe(clock.days);
    expect(running.previous.total.plans.find(({ id: planId }) => planId === plan.id)?.count).toBe(1);
  });

  it('pages a list without losing or repeating a line', async () => {
    const plan = await events.plan('Mensuel pages', 10_000);
    for (let index = 0; index < 60; index += 1) {
      const member = await events.register(`Page ${index}`, casa, '2026-11-05 10:00');
      await events.sell(member, plan, '2026-11-05 10:00');
    }
    const query = { month: '2026-11', number: 'plans', item: plan.id };
    const [first, second] = [await list(query), await list({ ...query, offset: '50' })];
    expect([first.lines, first.items.length, second.items.length]).toEqual([60, 50, 10]);
    expect(new Set([...first.items, ...second.items].map(({ sourceId }) => sourceId)).size).toBe(60);
  });

  it('puts the most popular plan first and ignores imports and plain archives', async () => {
    const popular = await events.plan('Plan A', 10_000);
    const expensive = await events.plan('Plan B', 90_000);
    for (let index = 0; index < 25; index += 1) {
      const member = await events.register(`Populaire ${index}`, casa, '2026-03-05 10:00');
      await events.pay(await events.sell(member, index < 20 ? popular : expensive, '2026-03-05 10:00'), casa, '2026-03-05 10:00');
      if (index === 0) await events.archive(member, '2026-03-06 10:00', 'manual');
    }
    const imported = await events.register('Importé', casa, '2026-03-07 10:00');
    const coverage = await events.sell(imported, popular, '2026-03-07 10:00');
    await harness.admin.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`UPDATE app.customers SET import_draft_id=${randomUUID()} WHERE id=${imported.id}`;
      await tx`UPDATE app.memberships SET imported_from_file=true WHERE id=${coverage.membershipId}`;
      await tx`DELETE FROM app.membership_periods WHERE id=${coverage.periodId}`;
    });
    const report = (await read('2026-03')).total;
    expect(report.plans.map(({ name, count }) => [name, count])).toEqual([['Plan A', 20], ['Plan B', 5]]);
    expect(report.plans.reduce((sum, plan) => sum + plan.count, 0)).toBe(report.registrations + report.renewals);
    expect([report.registrations, report.importedMembers]).toEqual([25, 1]);
    expect(report.departures).toEqual({ count: 0, reasons: [] });
    expect(report.automaticArchives).toBe(0);
    expect(report.unpaid).toEqual({ count: 0, amountMinor: '0' });
  });

  it('shows no number for a month that ended before the value was saved', async () => {
    const report = (await read('2025-12')).total;
    expect(report).toMatchObject({
      returns: null, departures: null, automaticArchives: null, cashReturned: null, cashToReturn: null, unpaid: null,
      unpaidArchived: null, offers: null, insurance: null, fees: null, cashDifferences: null, registrations: 0,
    });
    expect(report.collected.amountMinor).toBe('0');
  });
});

describe('access', () => {
  it('refuses staff, other gyms, bad months and a month that has not started', async () => {
    const forbidden = { response: { code: 'FORBIDDEN' } };
    await expect(read('2026-08', f.atlasManager)).rejects.toMatchObject(forbidden);
    await expect(read('2026-08', f.zeroSiteManager)).rejects.toMatchObject(forbidden);
    await expect(read('2026-08', f.suspendedOwner)).rejects.toMatchObject({ response: { code: expect.any(String) } });
    await expect(read('2026-08', f.atlasOwner, f.rif)).rejects.toMatchObject({ response: { code: expect.any(String) } });
    for (const month of [undefined, '2026-8', '2026-13', '1999-01', '2099-01']) {
      await expect(read(month)).rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });
    }
  });

  it('refuses the lists in the same way and never opens the site of another gym', async () => {
    const query = { month: '2026-08', number: 'collected' };
    const forbidden = { response: { code: 'FORBIDDEN' } };
    await expect(list(query, f.atlasManager)).rejects.toMatchObject(forbidden);
    await expect(list(query, f.zeroSiteManager)).rejects.toMatchObject(forbidden);
    await expect(list(query, f.atlasOwner, f.rif)).rejects.toMatchObject({ response: { code: expect.any(String) } });
    await expect(list({ ...query, siteId: f.rifOnly })).rejects.toMatchObject(forbidden);
    expect(await list({ month: '2025-12', number: 'returns' })).toMatchObject({ available: false, lines: 0 });
  });

  it('saves one history line for each file and none for a refused one', async () => {
    const known = await downloads();
    const body = { month: '2026-08', format: 'pdf' };
    const { bytes, format } = await file(body);
    expect([format, bytes.subarray(0, 5).toString()]).toEqual(['pdf', '%PDF-']);
    expect(bytes.includes('Salma')).toBe(false);
    expect(await downloads()).toEqual([...known, f.atlasOwner]);
    const forbidden = { response: { code: 'FORBIDDEN' } };
    await expect(file(body, f.atlasManager)).rejects.toMatchObject(forbidden);
    await expect(file(body, f.zeroSiteManager)).rejects.toMatchObject(forbidden);
    await expect(file(body, f.atlasOwner, f.rif)).rejects.toMatchObject({ response: { code: expect.any(String) } });
    await expect(file({ ...body, siteId: f.rifOnly })).rejects.toMatchObject(forbidden);
    await expect(file({ ...body, month: '2099-01' })).rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });
    expect(await downloads()).toEqual([...known, f.atlasOwner]);
  });

  it('still gives the files of a suspended gym', async () => {
    const known = await downloads();
    await harness.admin`UPDATE app.organizations SET status='suspended' WHERE id=${f.atlas}`;
    try {
      const { bytes } = await file({ month: '2026-08', format: 'csv' });
      expect(csvRows(bytes).find((cells) => cells[4] === 'Encaissé')?.[6]).toBe('750,00');
      expect(await downloads()).toHaveLength(known.length + 1);
    } finally {
      await harness.admin`UPDATE app.organizations SET status='active' WHERE id=${f.atlas}`;
    }
  });

  it('checks the owner again inside the database and hides the inner functions', async () => {
    const call = (actor: string, organization: string) => harness.database.withIdentity(actor, (tx) =>
      tx.execute<{ answer: { state: string } }>(
        sql`SELECT private.monthly_report(${organization}::uuid,'2026-08-01'::date,'2026-09-01'::date) AS answer`));
    expect((await call(f.atlasManager, f.atlas))[0]?.answer).toEqual({ state: 'denied' });
    expect((await call(f.atlasOwner, f.rif))[0]?.answer).toEqual({ state: 'denied' });
    await harness.admin`UPDATE app.staff_memberships SET revoked_at=now() WHERE id=${id(32)}`;
    expect((await call(f.atlasOwner, f.atlas))[0]?.answer).toEqual({ state: 'denied' });
    const [access] = await harness.admin`SELECT
      has_function_privilege('gymtrack_runtime','private.monthly_report_events(uuid,date,date,timestamptz)','EXECUTE') AS events,
      has_table_privilege('gymtrack_runtime','private.report_sources','SELECT') AS sources`;
    expect(access).toEqual({ events: false, sources: false });
  });
});
