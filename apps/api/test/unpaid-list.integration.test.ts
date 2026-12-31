import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import type { DeadlinePreviewPage } from '../src/membership-deadlines/membership-deadlines.service.js';
import { addCalendarDays, calendarAnniversary } from '../src/payments/calendar.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import { startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { buildRbacTestApp, forbiddenBody, memberApi } from './support/member-rbac-support.js';

const PRICE = 20000;
const STAFF = {
  desk: { permissions: ['members.read', 'memberships.read', 'periods.read'], site: 'casa' },
  rabatDesk: { permissions: ['members.read', 'memberships.read', 'periods.read'], site: 'rabat' },
  withoutPeriods: { permissions: ['members.read', 'memberships.read'], site: 'casa' },
} as const;
type SiteName = 'casa' | 'rabat';

describe('money to collect and memberships to renew on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: CustomerPostgresHarness['admin'];
  let app: INestApplication;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template' });
    admin = harness.admin;
    app = await buildRbacTestApp({
      database: harness.runtimeDatabases[0], rollout: rbacRolloutFromList('*'), verifyJwt: async (token) => ({ id: token }),
    });
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  const createGym = async () => {
    const [org, owner, plan] = [randomUUID(), randomUUID(), randomUUID()];
    const sites = { casa: randomUUID(), rabat: randomUUID() };
    await admin`INSERT INTO auth.users(id) VALUES (${owner})`;
    await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${org},'Unpaid list',${`unpaid-list-${org}`},'active')`;
    await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${sites.casa},${org},'Casa'),(${sites.rabat},${org},'Rabat')`;
    await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES (${plan},${org},'Mensuel',1,200)`;
    await admin`INSERT INTO app.staff_memberships(organization_id,auth_user_id,role) VALUES (${org},${owner},'owner')`;
    const staff: Record<string, string> = {};
    for (const [name, { permissions, site }] of Object.entries(STAFF)) {
      const [person, membership, role] = [randomUUID(), randomUUID(), randomUUID()];
      staff[name] = person;
      await admin`INSERT INTO auth.users(id) VALUES (${person})`;
      await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${org},${name},1)`;
      await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key)
        SELECT ${role}, unnest(string_to_array(${permissions.join(',')}, ','))`;
      await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,custom_role_id) VALUES (${membership},${org},${person},${role})`;
      await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES (${org},${membership},${sites[site]})`;
    }
    return { org, owner, plan, sites, staff: staff as Record<keyof typeof STAFF, string> };
  };
  type Gym = Awaited<ReturnType<typeof createGym>>;

  const day = async (offset: number) => (await admin<{ day: string }[]>`
    SELECT ((now() AT TIME ZONE 'Africa/Casablanca')::date + ${offset}::int)::text AS day`)[0].day;
  const oneMonth = (startDate: string) => ({ startDate, endDate: addCalendarDays(calendarAnniversary(startDate, 1), -1) });

  const addMember = async (gym: Gym, site: SiteName = 'casa') => {
    const memberId = randomUUID();
    await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone)
      VALUES (${memberId},${gym.org},${gym.sites[site]},'Salma','Idrissi','+212612345678')`;
    return memberId;
  };
  const addMembership = async (gym: Gym, memberId: string, startDate: string, endDate: string, site: SiteName = 'casa') => {
    const membershipId = randomUUID();
    await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES (${membershipId},${gym.org},${gym.sites[site]},${memberId},${gym.plan},${startDate},${endDate})`;
    return membershipId;
  };
  const addUnpaid = async (gym: Gym, dueIn: number, site: SiteName = 'casa') => {
    const [memberId, { startDate, endDate }, periodId] = [await addMember(gym, site), oneMonth(await day(dueIn)), randomUUID()];
    const membershipId = await addMembership(gym, memberId, startDate, endDate, site);
    await admin`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      VALUES (${periodId},${gym.org},${gym.sites[site]},${memberId},${membershipId},${startDate},${addCalendarDays(endDate, 1)},${startDate},${PRICE})`;
    return { memberId, membershipId, periodId };
  };
  const endingIn = async (gym: Gym, days: number) => {
    const memberId = await addMember(gym);
    return { memberId, membershipId: await addMembership(gym, memberId, await day(days - 30), await day(days)) };
  };

  const list = async (gym: Gym, query: string, user: string = gym.owner): Promise<DeadlinePreviewPage> =>
    (await memberApi(app, user, gym.org).get(`/membership-deadlines?${query}`).expect(200)).body;
  const send = (gym: Gym, path: string, body: object) =>
    memberApi(app, gym.owner, gym.org).post(path).set('Idempotency-Key', randomUUID()).send(body);
  const total = async (gym: Gym) => (await list(gym, 'view=unpaid')).unpaidTotal;
  const register = async (gym: Gym, payment: 'cash' | 'later') => {
    const { body } = await send(gym, '/members/register-and-collect', {
      siteId: gym.sites.casa, firstName: 'Omar', lastName: 'Alami', planId: gym.plan, price: '200.00', payment, ...oneMonth(await day(-3)),
    }).expect(201);
    return { memberId: String(body.member.id), periodId: String(body.periodId), paymentId: String(body.receipt?.paymentId) };
  };
  const collect = async (gym: Gym, periodId: string) =>
    String((await send(gym, '/payments', { periodId, amountMinor: String(PRICE) }).expect(201)).body.id);
  const cancel = (gym: Gym, paymentId: string) => send(gym, `/payments/${paymentId}/reversals`, { reason: 'Erreur de saisie' }).expect(201);
  const statementsOf = async (work: () => Promise<unknown>) => {
    const previous = getActiveTelemetryRuntime();
    let statements = 0;
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      countDatabaseStatement: () => { statements += 1; },
      traceDatabaseOperation: async (_operation, run) => run(() => undefined),
    });
    try {
      await work();
      return statements;
    } finally {
      setActiveTelemetryRuntime(previous);
    }
  };

  it('AC1, AC2, AC3 and AC12 separate an ended membership from the amounts that staff recorded', async () => {
    const gym = await createGym();
    const ended = await endingIn(gym, -5);
    expect(await list(gym, 'view=unpaid')).toEqual({ items: [], hasMore: false, unpaidTotal: { count: 0, amountMinor: '0' } });
    const renewal = await list(gym, 'view=renewal');
    expect(renewal.items).toMatchObject([{ membershipId: ended.membershipId, amountMinor: null, ended: true, daysPast: 5 }]);
    expect(renewal).not.toHaveProperty('unpaidTotal');

    const today = await addUnpaid(gym, 0);
    expect(await total(gym)).toEqual({ count: 1, amountMinor: '20000' });
    const yesterday = await addUnpaid(gym, -1);
    const later = await addUnpaid(gym, 5);
    await admin`UPDATE app.membership_plans SET price = 250 WHERE id = ${gym.plan}`;
    const { items, unpaidTotal: all } = await list(gym, 'view=unpaid');
    expect(items.map(({ periodId, daysPast, paymentState, amountMinor }) => [periodId, daysPast, paymentState, amountMinor])).toEqual([
      [yesterday.periodId, 1, 'overdue', '20000'], [today.periodId, 0, 'unpaid', '20000'], [later.periodId, -5, 'unpaid', '20000'],
    ]);
    expect(all).toEqual({ count: 3, amountMinor: '60000' });
  });

  it('filters by days late, with a total for each filter', async () => {
    const gym = await createGym();
    for (const dueIn of [3, 0, -1, -7, -8, -30, -31]) await addUnpaid(gym, dueIn);
    for (const [late, days] of [['1-7', [7, 1]], ['8-30', [30, 8]], ['over-30', [31]]] as const) {
      const { items, unpaidTotal: filtered } = await list(gym, `view=unpaid&late=${late}`);
      expect(items.map(({ daysPast }) => daysPast), late).toEqual(days);
      expect(filtered, late).toEqual({ count: days.length, amountMinor: String(days.length * PRICE) });
    }
    for (const query of ['view=unpaid&late=9', 'view=unpaid&ends=soon', 'view=renewal&late=1-7', 'view=renewal&ends=late', 'view=overdue&late=1-7', 'late=1-7']) {
      for (const path of ['', '/export', '/reminder-queue']) {
        await memberApi(app, gym.owner, gym.org).get(`/membership-deadlines${path}?${query}`).expect(400);
      }
    }
  });

  it('AC6 and AC16 give the total of three pages in the statement of the list', async () => {
    const gym = await createGym();
    const { startDate, endDate } = oneMonth(await day(-10));
    await admin`WITH people AS (
        INSERT INTO app.customers(organization_id,site_id,first_name,last_name)
        SELECT ${gym.org}::uuid, ${gym.sites.casa}::uuid, 'Membre', number::text FROM generate_series(1, 60) AS number RETURNING id
      ), added AS (
        INSERT INTO app.memberships(organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
        SELECT ${gym.org}::uuid, ${gym.sites.casa}::uuid, people.id, ${gym.plan}::uuid, ${startDate}::date, ${endDate}::date FROM people
        RETURNING id, organization_id, site_id, customer_id, start_date, end_date
      )
      INSERT INTO app.membership_periods(organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      SELECT organization_id, site_id, customer_id, id, start_date, end_date + 1, start_date, ${PRICE}::bigint FROM added`;
    const all = { count: 60, amountMinor: '1200000' };
    const seen = new Set<string | null>();
    for (const [offset, size] of [[0, 25], [25, 25], [50, 10], [75, 0]]) {
      const page = await list(gym, `view=unpaid&limit=25&offset=${offset}`);
      expect([page.items.length, page.unpaidTotal], String(offset)).toEqual([size, all]);
      for (const item of page.items) {
        expect(item).not.toHaveProperty('totalCount');
        seen.add(item.periodId);
      }
    }
    expect(seen.size).toBe(60);
    expect(await statementsOf(() => list(gym, 'view=unpaid&limit=25'))).toBe(await statementsOf(() => list(gym, 'view=overdue&limit=25')));
    expect(await statementsOf(() => list(gym, 'view=unpaid&limit=25&offset=75')))
      .toBe(await statementsOf(() => list(gym, 'view=unpaid&limit=25')) + 1);
  });

  it('moves the latest returns-soon answer after every other page without changing its debt', async () => {
    const gym=await createGym();
    const first=await addUnpaid(gym,-30);
    const second=await addUnpaid(gym,-20);
    const third=await addUnpaid(gym,-10);
    const before=await list(gym,'view=unpaid&limit=1');
    expect(before.items[0]?.memberId).toBe(first.memberId);
    const beforeDays=before.items[0]?.daysPast;
    const beforeTotal=before.unpaidTotal;
    const save=async(answer:string)=>memberApi(app,gym.owner,gym.org).post(`/member-answers/${first.memberId}`).send({id:randomUUID(),answer}).expect(201);
    const beforeStatements=await statementsOf(()=>list(gym,'view=unpaid&limit=1'));
    await save('returns_soon');
    expect(await statementsOf(()=>list(gym,'view=unpaid&limit=1'))).toBe(beforeStatements);
    const pages=await Promise.all([0,1,2].map(offset=>list(gym,`view=unpaid&limit=1&offset=${offset}`)));
    expect(pages.map(page=>page.items[0]?.memberId)).toEqual([second.memberId,third.memberId,first.memberId]);
    expect(pages[2]?.items[0]).toMatchObject({amountMinor:'20000',daysPast:beforeDays,lastAnswer:{answer:'returns_soon'}});
    for(const page of pages)expect(page.unpaidTotal).toEqual(beforeTotal);
    await save('will_pay');
    expect((await list(gym,'view=unpaid&limit=1')).items[0]?.memberId).toBe(first.memberId);
    await save('returns_soon');
    const {startDate,endDate}=oneMonth(await day(1));
    const membership=await addMembership(gym,first.memberId,startDate,endDate);
    await admin`INSERT INTO app.membership_periods(organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      VALUES(${gym.org},${gym.sites.casa},${first.memberId},${membership},${startDate},${addCalendarDays(endDate,1)},${startDate},${PRICE})`;
    expect((await list(gym,'view=unpaid&limit=1')).items[0]?.memberId).toBe(first.memberId);
  });

  it('AC5, AC7, AC9 and AC10 follow the payments and can calculate the total of a past moment', async () => {
    const gym = await createGym();
    const moment = async () => (await admin<{ at: string }[]>`SELECT clock_timestamp()::text AS at`)[0].at;
    const unpaidAt = async (at: string) => (await admin<{ amount: string }[]>`
      SELECT COALESCE(sum(period.price_minor), 0)::text AS amount FROM app.membership_periods period
      WHERE period.organization_id = ${gym.org} AND period.status <> 'exempt' AND period.created_at <= ${at}::timestamptz
        AND (period.cancelled_at IS NULL OR period.cancelled_at > ${at}::timestamptz)
        AND NOT EXISTS (
          SELECT 1 FROM app.payments payment LEFT JOIN app.payment_reversals reversal ON reversal.payment_id = payment.id
          WHERE payment.membership_period_id = period.id AND payment.received_at <= ${at}::timestamptz
            AND (reversal.id IS NULL OR reversal.reversed_at > ${at}::timestamptz)
        )`)[0].amount;

    const mistake = await register(gym, 'cash');
    await cancel(gym, mistake.paymentId);
    expect(await total(gym)).toEqual({ count: 0, amountMinor: '0' });

    const { periodId } = await register(gym, 'later');
    const [before] = (await list(gym, 'view=unpaid')).items;
    expect(before).toMatchObject({ periodId, daysPast: 3 });
    const whileUnpaid = await moment();
    const payment = await collect(gym, periodId);
    const oncePaid = await moment();
    expect(await total(gym)).toEqual({ count: 0, amountMinor: '0' });
    await cancel(gym, payment);
    const owedAgain = await moment();
    expect((await list(gym, 'view=unpaid')).items).toEqual([before]);

    await send(gym, `/payments/${payment}/replacements`, {
      planId: gym.plan, price: '200.00', heldMinor: String(PRICE), ...oneMonth(before.date),
    }).expect(201);
    const replaced = await moment();
    expect(await total(gym)).toEqual({ count: 0, amountMinor: '0' });
    expect(await admin`SELECT starts_on::text AS starts, due_date::text AS due FROM app.membership_periods WHERE id = ${periodId}`)
      .toEqual([{ starts: before.date, due: before.date }]);
    expect([await unpaidAt(whileUnpaid), await unpaidAt(oncePaid), await unpaidAt(owedAgain), await unpaidAt(replaced)])
      .toEqual(['20000', '0', '20000', '0']);
  });

  it('AC11 hides the amount while the member is archived and lists it once after the return', async () => {
    const gym = await createGym();
    const { memberId, periodId } = await register(gym, 'later');
    const before = await list(gym, 'view=unpaid');
    await send(gym, `/members/${memberId}/archive`, { confirmsRunningMembership: true }).expect(200);
    expect(await total(gym)).toEqual({ count: 0, amountMinor: '0' });
    const payment = await collect(gym, periodId);
    await cancel(gym, payment);
    expect(await total(gym)).toEqual({ count: 0, amountMinor: '0' });
    await send(gym, `/members/${memberId}/return`, {}).expect(200);
    expect(await list(gym, 'view=unpaid')).toEqual(before);
    expect(before.unpaidTotal).toEqual({ count: 1, amountMinor: '20000' });
  });

  it('AC8 and AC14 count only the sites of the caller and refuse everyone else', async () => {
    const [gym, neighbour] = [await createGym(), await createGym()];
    const casa = await addUnpaid(gym, -2);
    const rabat = await addUnpaid(gym, -2, 'rabat');
    await addUnpaid(neighbour, -2);
    expect(await total(gym)).toEqual({ count: 2, amountMinor: '40000' });
    const one = { count: 1, amountMinor: '20000' };
    for (const [user, periodId] of [[gym.staff.desk, casa.periodId], [gym.staff.rabatDesk, rabat.periodId]]) {
      expect(await list(gym, 'view=unpaid', user)).toMatchObject({ items: [{ periodId }], unpaidTotal: one });
    }
    expect(await list(gym, `view=unpaid&siteId=${gym.sites.rabat}`)).toMatchObject({ items: [{ periodId: rabat.periodId }], unpaidTotal: one });
    for (const [user, query] of [
      [gym.staff.withoutPeriods, 'view=unpaid'], [neighbour.owner, 'view=unpaid'], [neighbour.owner, 'view=renewal'],
      [gym.staff.desk, `view=unpaid&siteId=${gym.sites.rabat}`], [gym.owner, `view=unpaid&siteId=${neighbour.sites.casa}`],
    ]) {
      for (const path of ['', '/reminder-queue']) {
        await memberApi(app, user, gym.org).get(`/membership-deadlines${path}?${query}`).expect(403).expect(forbiddenBody);
      }
    }
    await memberApi(app, gym.staff.desk, gym.org).get('/membership-deadlines/export?view=unpaid').expect(403);
    expect((await list(gym, 'view=renewal', gym.staff.withoutPeriods)).items).toEqual([]);
  });

  it('lists each member to renew once, never one who already renewed', async () => {
    const gym = await createGym();
    const [ended, today, soon, limit] = [await endingIn(gym, -3), await endingIn(gym, 0), await endingIn(gym, 2), await endingIn(gym, 7)];
    await endingIn(gym, 8);
    for (const days of [-3, 0, 2]) {
      const { memberId } = await endingIn(gym, days);
      await addMembership(gym, memberId, await day(days + 1), await day(days + 31));
    }
    const markedExpired = await endingIn(gym, 5);
    await admin`UPDATE app.memberships SET status = 'expired' WHERE id = ${markedExpired.membershipId}`;
    const cancelled = await endingIn(gym, 1);
    await admin`UPDATE app.memberships SET status = 'cancelled' WHERE id = ${cancelled.membershipId}`;
    const archived = await endingIn(gym, 1);
    await admin`UPDATE app.customers SET archived_at = now() WHERE id = ${archived.memberId}`;

    const shown = async (query: string) => (await list(gym, query)).items.map(({ membershipId }) => membershipId);
    expect(await shown('view=renewal')).toEqual([limit, markedExpired, soon, today, ended].map(({ membershipId }) => membershipId));
    expect(await shown('view=renewal&ends=today')).toEqual([today.membershipId]);
    expect(await shown('view=renewal&ends=soon')).toEqual([soon.membershipId, limit.membershipId]);
    expect(await shown('view=renewal&ends=ended')).toEqual([markedExpired.membershipId, ended.membershipId]);
    const { items } = await list(gym, 'view=renewal');
    expect(items.map((item) => [item.daysPast, item.ended])).toEqual([[-7, false], [-5, true], [-2, false], [0, false], [3, true]]);
    const { body } = await memberApi(app, gym.owner, gym.org).get('/membership-deadlines/reminder-queue?view=renewal&ends=soon').expect(200);
    expect(body.items.map((person: { membershipId: string }) => person.membershipId)).toEqual([soon.membershipId, limit.membershipId]);
  });

  it('lists a member who left once, on the last membership, and keeps an older debt to collect', async () => {
    const gym = await createGym();
    const { memberId, membershipId: oldest, periodId } = await addUnpaid(gym, -100);
    const middle = await addMembership(gym, memberId, await day(-65), await day(-36));
    const latest = await addMembership(gym, memberId, await day(-35), await day(-6));
    const cancelled = await addMembership(gym, memberId, await day(-5), await day(20));
    await admin`UPDATE app.memberships SET status = 'cancelled' WHERE id = ${cancelled}`;
    const twin = await endingIn(gym, -10);
    await admin`UPDATE app.memberships SET status = 'expired' WHERE id = ${twin.membershipId}`;
    const other = await addMembership(gym, twin.memberId, await day(-40), await day(-10));
    const lastTwin = [twin.membershipId, other].sort((a, b) => (a < b ? -1 : 1))[1];

    const shown = async (query: string) => (await list(gym, query)).items.map(({ membershipId }) => membershipId);
    expect(await shown('view=renewal')).toEqual([latest, lastTwin]);
    expect(await shown('view=renewal&ends=ended')).toEqual([latest, lastTwin]);
    const { text } = await memberApi(app, gym.owner, gym.org).get('/membership-deadlines/export?view=renewal&ends=ended').expect(200);
    expect(text.trimEnd().split('\r\n')).toHaveLength(3);
    expect((await list(gym, 'view=unpaid')).items.map((item) => item.periodId)).toEqual([periodId]);
    expect(new Set(await shown('view=expired'))).toEqual(new Set([oldest, middle, latest, twin.membershipId, other]));
  });

  it('exports the amount and the days late of the same filter', async () => {
    const gym = await createGym();
    await addUnpaid(gym, 0);
    await addUnpaid(gym, -9);
    const read = async (query: string) => (await memberApi(app, gym.owner, gym.org)
      .get(`/membership-deadlines/export?${query}`).expect(200)).text;
    const cells = (csv: string) => csv.trimEnd().split('\r\n').map((line) => line.split(';').slice(-3));
    const header = ['"Paiement dû le"', '"Montant (MAD)"', '"Jours de retard"'];
    const late = [`"${await day(-9)}"`, '"200,00"', '"9"'];
    expect(cells(await read('view=unpaid'))).toEqual([header, late, [`"${await day(0)}"`, '"200,00"', '"0"']]);
    expect(cells(await read('view=unpaid&late=8-30'))).toEqual([header, late]);
    expect(await read('view=renewal&ends=today')).toBe('\uFEFF"Nom complet";"Matricule";"Site";"Formule";"Fin d\'abonnement";"Règlement"\r\n');
  });
});
