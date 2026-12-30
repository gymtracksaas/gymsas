import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import type { DeadlineRow } from '../src/membership-deadlines/membership-deadlines.service.js';
import { addCalendarDays, calendarAnniversary } from '../src/payments/calendar.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import { startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { buildRbacTestApp, forbiddenBody, memberApi, notFoundBody } from './support/member-rbac-support.js';

const PRICE = '25000';
const PLAN_MONTHS = 48;
const VIEWS = ['today', 'upcoming', 'expired', 'overdue', 'unpaid', 'renewal'] as const;
const ENDS = { today: 0, upcoming: 3, expired: -10, overdue: -10, unpaid: -10, renewal: -10 } as const;
const DESK = ['members.read', 'memberships.read', 'periods.read'];

type View = (typeof VIEWS)[number];
const byPeriod = (view: View) => view === 'overdue' || view === 'unpaid';
type SiteName = 'casa' | 'rabat';
type Person = Pick<DeadlineRow, 'membershipId' | 'memberId' | 'siteId' | 'periodId' | 'name' | 'phone' | 'amountMinor'>;

const STAFF = {
  desk: { permissions: DESK, site: 'casa' },
  rabatDesk: { permissions: DESK, site: 'rabat' },
  withoutPeriods: { permissions: ['members.read', 'memberships.read'], site: 'casa' },
  membersOnly: { permissions: ['members.read'], site: 'casa' },
  membershipsOnly: { permissions: ['memberships.read', 'periods.read'], site: 'casa' },
} as const satisfies Record<string, { permissions: readonly string[]; site: SiteName }>;

const person = ({ membershipId, memberId, siteId, periodId, name, phone, amountMinor }: DeadlineRow): Person =>
  ({ membershipId, memberId, siteId, periodId, name, phone, amountMinor });

describe('reminders prepared one after another on real PostgreSQL', () => {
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
    const [org, owner, plan, monthly] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const sites = { casa: randomUUID(), rabat: randomUUID() };
    await admin`INSERT INTO auth.users(id) VALUES (${owner})`;
    await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${org},'Queue gym',${`queue-${org}`},'active')`;
    await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${sites.casa},${org},'Casa'),(${sites.rabat},${org},'Rabat')`;
    await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price)
      VALUES (${plan},${org},'Long',${PLAN_MONTHS},250),(${monthly},${org},'Mensuel',1,250)`;
    await admin`INSERT INTO app.staff_memberships(organization_id,auth_user_id,role) VALUES (${org},${owner},'owner')`;
    const people: Record<string, string> = {};
    for (const [name, { permissions, site }] of Object.entries(STAFF)) {
      const [user, membership, role] = [randomUUID(), randomUUID(), randomUUID()];
      people[name] = user;
      await admin`INSERT INTO auth.users(id) VALUES (${user})`;
      await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${org},${name},1)`;
      for (const permission of permissions) {
        await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${role},${permission})`;
      }
      await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,custom_role_id) VALUES (${membership},${org},${user},${role})`;
      await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES (${org},${membership},${sites[site]})`;
    }
    return { org, owner, plan, monthly, sites, staff: people as Record<keyof typeof STAFF, string> };
  };
  type Gym = Awaited<ReturnType<typeof createGym>>;

  const createCustomer = async (gym: Gym, site: SiteName) => {
    const memberId = randomUUID();
    await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone)
      VALUES (${memberId},${gym.org},${gym.sites[site]},'Youssef','Alaoui','+212612345678')`;
    return memberId;
  };

  type Member = Record<'memberId' | 'membershipId' | 'periodId', string>;

  const addMembership = async (gym: Gym, memberId: string, endsInDays: number, site: SiteName = 'casa') => {
    const membershipId = randomUUID();
    await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      SELECT ${membershipId}::uuid, ${gym.org}::uuid, ${gym.sites[site]}::uuid, ${memberId}::uuid, ${gym.plan}::uuid,
        (day.ends + 1 - make_interval(months => ${PLAN_MONTHS}::int))::date, day.ends
      FROM (SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date + ${endsInDays}::int AS ends) AS day`;
    return membershipId;
  };

  const createMember = async (gym: Gym, endsInDays: number, site: SiteName = 'casa'): Promise<Member> => {
    const memberId = await createCustomer(gym, site);
    const [membershipId, periodId] = [await addMembership(gym, memberId, endsInDays, site), randomUUID()];
    await admin`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      SELECT ${periodId}::uuid, organization_id, site_id, customer_id, id, start_date, end_date + 1, start_date, ${PRICE}::bigint
      FROM app.memberships WHERE id = ${membershipId}`;
    return { memberId, membershipId, periodId };
  };

  const createMemberWithTwoDebts = async (gym: Gym) => {
    const memberId = await createCustomer(gym, 'casa');
    const [membershipId, first, second] = [randomUUID(), randomUUID(), randomUUID()];
    await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES (${membershipId},${gym.org},${gym.sites.casa},${memberId},${gym.monthly},'2026-09-01','2026-10-31')`;
    await admin`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      VALUES
        (${second},${gym.org},${gym.sites.casa},${memberId},${membershipId},'2026-10-01','2026-11-01','2026-10-01',25000),
        (${first},${gym.org},${gym.sites.casa},${memberId},${membershipId},'2026-09-01','2026-10-01','2026-09-01',25000)`;
    return { memberId, membershipId, first, second };
  };

  const as = (gym: Gym, user: string) => memberApi(app, user, gym.org);
  const list = async (gym: Gym, view: View, offset = 0, limit = 25): Promise<DeadlineRow[]> =>
    (await as(gym, gym.owner).get(`/membership-deadlines?view=${view}&limit=${limit}&offset=${offset}`).expect(200)).body.items;
  const queue = (gym: Gym, user: string, query: string) => as(gym, user).get(`/membership-deadlines/reminder-queue?${query}`);
  const people = async (gym: Gym, view: View, user: string = gym.owner): Promise<Person[]> =>
    (await queue(gym, user, `view=${view}`).expect(200)).body.items;

  type Asked = { user?: string; site?: SiteName; owed?: boolean; periodId?: string };
  const state = (gym: Gym, view: View, member: Pick<Member, 'membershipId' | 'periodId'>, asked: Asked = {}) => {
    const { user = gym.owner, site = 'casa', owed = true, periodId = member.periodId } = asked;
    return as(gym, user).get(`/membership-deadlines/${member.membershipId}/reminder-state`)
      .query({ view, siteId: gym.sites[site], owed: String(owed), periodId });
  };
  const answer = async (...request: Parameters<typeof state>) => (await state(...request).expect(200)).body;
  const skipped = (reason: string) => ({ result: 'skipped', reason });

  const pay = (gym: Gym, periodId: string) => as(gym, gym.owner).post('/payments')
    .set('Idempotency-Key', randomUUID()).send({ periodId, amountMinor: PRICE }).expect(201);
  const renew = async (gym: Gym, membershipId: string) => {
    const path = `/membership-deadlines/${membershipId}/renewal`;
    const { start } = (await as(gym, gym.owner).get(path).expect(200)).body as { start: string };
    await as(gym, gym.owner).post(path).set('Idempotency-Key', randomUUID()).send({
      planId: gym.plan, startDate: start, endDate: addCalendarDays(calendarAnniversary(start, PLAN_MONTHS), -1),
      price: '250.00', collectCash: true,
    }).expect(201);
  };
  const move = (gym: Gym, memberId: string) => as(gym, gym.owner).post(`/members/${memberId}/site`)
    .set('Idempotency-Key', randomUUID()).send({ fromSiteId: gym.sites.casa, toSiteId: gym.sites.rabat }).expect(200);
  const setStatus = (membershipId: string, status: string) =>
    admin`UPDATE app.memberships SET status = ${status} WHERE id = ${membershipId}`;

  const countStatements = async (work: () => Promise<unknown>) => {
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

  it.each(['upcoming', 'expired'] as const)('shows each of 60 %s members once while two pay and one renews', async (view) => {
    const gym = await createGym();
    for (let index = 0; index < 60; index += 1) await createMember(gym, ENDS[view]);
    const pages = [await list(gym, view), await list(gym, view, 25), await list(gym, view, 50)];
    const started = await people(gym, view);
    expect(pages.map(({ length }) => length)).toEqual([25, 25, 10]);
    expect(started).toEqual(pages.flat().map(person));

    const [firstPaid, , secondPaid, , renewed] = started;
    for (const { periodId } of [firstPaid, secondPaid, renewed]) await pay(gym, String(periodId));
    await renew(gym, renewed.membershipId);

    const shown: string[] = [];
    const passed: Record<string, string> = {};
    for (const { membershipId, periodId } of started) {
      const read = await answer(gym, view, { membershipId, periodId: String(periodId) });
      if (read.result === 'current') shown.push(read.item.membershipId);
      else passed[membershipId] = read.reason;
    }
    expect(passed).toEqual({
      [firstPaid.membershipId]: 'paid', [secondPaid.membershipId]: 'paid', [renewed.membershipId]: 'renewed',
    });
    expect(shown).toEqual(started.map(({ membershipId }) => membershipId).filter((id) => !(id in passed)));
  });

  it('keeps the order of every list and gives one line to a member with two debts', async () => {
    const gym = await createGym();
    for (const days of [0, 0, 5, 2, 2, -4, -9, -9]) await createMember(gym, days);
    await createMember(gym, 2, 'rabat');
    const twice = await createMemberWithTwoDebts(gym);
    for (const view of VIEWS) {
      const rows = await list(gym, view);
      const once = rows.filter((row, index) => rows.findIndex(({ memberId }) => memberId === row.memberId) === index);
      expect(once.length).toBeGreaterThan(1);
      expect(new Set(rows.map(({ firstName }) => firstName))).toEqual(new Set(['Youssef']));
      expect((await queue(gym, gym.owner, `view=${view}`).expect(200)).body).toEqual({ items: once.map(person), hasMore: false });
      for (const { membershipId, periodId, siteId } of once) {
        const site = siteId === gym.sites.casa ? 'casa' : 'rabat';
        const item = rows.find((row) => row.membershipId === membershipId);
        expect(await answer(gym, view, { membershipId, periodId: String(periodId) }, { site })).toEqual({ result: 'current', item });
      }
    }
    const overdue = await list(gym, 'overdue');
    expect(overdue.filter(({ memberId }) => memberId === twice.memberId).map(({ periodId }) => periodId)).toEqual([twice.first, twice.second]);
    expect((await people(gym, 'overdue')).filter(({ memberId }) => memberId === twice.memberId))
      .toMatchObject([{ membershipId: twice.membershipId, periodId: twice.first }]);
    const rabat = (await queue(gym, gym.owner, `view=upcoming&siteId=${gym.sites.rabat}`).expect(200)).body.items;
    expect(rabat).toMatchObject([{ siteId: gym.sites.rabat }]);
    expect(await people(gym, 'upcoming', gym.staff.rabatDesk)).toEqual(rabat);
  });

  it('keeps the membership that still needs a reminder when a later one of the same member is in the list', async () => {
    const gym = await createGym();
    const first = await createMember(gym, 2);
    const between = await createMember(gym, 3);
    const later = await addMembership(gym, first.memberId, 5);
    const started = async () => (await people(gym, 'upcoming')).map(({ membershipId }) => membershipId);
    expect(await started()).toEqual([first.membershipId, between.membershipId]);
    await pay(gym, first.periodId);
    expect(await started()).toEqual([later, between.membershipId]);
    expect(await answer(gym, 'upcoming', first, { owed: false })).toEqual(skipped('renewed'));
    expect(await answer(gym, 'upcoming', { ...first, membershipId: later }, { owed: false }))
      .toMatchObject({ result: 'current', item: { membershipId: later } });
  });

  it('reads at most 500 rows and says when the list is longer', async () => {
    const gym = await createGym();
    await admin`WITH added AS (
        INSERT INTO app.customers(organization_id,site_id,first_name,last_name)
        SELECT ${gym.org}::uuid, ${gym.sites.casa}::uuid, 'Membre', number::text FROM generate_series(1, 501) AS number
        RETURNING id
      )
      INSERT INTO app.memberships(organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      SELECT ${gym.org}::uuid, ${gym.sites.casa}::uuid, added.id, ${gym.plan}::uuid, day.today - 30, day.today + 3
      FROM added, (SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date AS today) AS day`;
    const { body } = await queue(gym, gym.owner, 'view=upcoming').expect(200);
    expect(body.items).toHaveLength(500);
    expect(body.hasMore).toBe(true);
    await setStatus(body.items[0].membershipId, 'cancelled');
    expect((await queue(gym, gym.owner, 'view=upcoming').expect(200)).body).toMatchObject({ hasMore: false });
  });

  it.each(VIEWS)('tells why a member of the %s list is skipped', async (view) => {
    const gym = await createGym();
    const create = () => createMember(gym, ENDS[view]);
    const [paid, cancelled, moved, suspended, kept] = [await create(), await create(), await create(), await create(), await create()];
    await pay(gym, paid.periodId);
    expect(await answer(gym, view, paid)).toEqual(skipped('paid'));

    await setStatus(cancelled.membershipId, 'cancelled');
    await setStatus(suspended.membershipId, 'suspended');
    if (byPeriod(view)) {
      expect(await answer(gym, view, cancelled)).toMatchObject({ result: 'current', item: { amountMinor: PRICE } });
      for (const periodId of [randomUUID(), paid.periodId]) {
        expect(await answer(gym, view, kept, { periodId })).toEqual(skipped('gone'));
      }
    } else {
      expect(await answer(gym, view, cancelled)).toEqual(skipped('cancelled'));
      expect(await answer(gym, view, suspended)).toEqual(skipped('gone'));
      expect(await answer(gym, view, paid, { owed: false })).toMatchObject({ result: 'current', item: { amountMinor: null } });
      expect(await answer(gym, view, kept, { periodId: paid.periodId })).toMatchObject({ result: 'current', item: { periodId: kept.periodId } });
    }

    await move(gym, moved.memberId);
    expect(await answer(gym, view, moved)).toEqual(skipped('moved'));
    expect(await answer(gym, view, moved, { user: gym.staff.rabatDesk })).toEqual(skipped('moved'));
    await state(gym, view, moved, { user: gym.staff.desk }).expect(404).expect(notFoundBody);
    expect(await answer(gym, view, kept, { user: gym.staff.desk })).toMatchObject({ result: 'current', item: { membershipId: kept.membershipId } });
  });

  it.each(VIEWS)('follows the %s list for a renewed member who still owes money', async (view) => {
    const gym = await createGym();
    const member = await createMember(gym, ENDS[view]);
    await renew(gym, member.membershipId);
    const read = await answer(gym, view, member);
    if (view === 'expired' || view === 'renewal') expect(read).toEqual(skipped('renewed'));
    else expect(read).toMatchObject({ result: 'current', item: { membershipId: member.membershipId, amountMinor: PRICE } });
    await pay(gym, member.periodId);
    expect(await answer(gym, view, member)).toEqual(skipped(byPeriod(view) ? 'paid' : 'renewed'));
  });

  it('never tells a payment to staff who cannot read periods', async () => {
    const gym = await createGym();
    const user = gym.staff.withoutPeriods;
    const member = await createMember(gym, ENDS.upcoming);
    const hidden = { membershipId: member.membershipId, periodId: null, amountMinor: null };
    expect(await people(gym, 'upcoming', user)).toMatchObject([hidden]);
    const before = await answer(gym, 'upcoming', member, { user });
    expect(before).toMatchObject({ result: 'current', item: { ...hidden, paymentState: 'review' } });
    await pay(gym, member.periodId);
    expect(await answer(gym, 'upcoming', member, { user })).toEqual(before);
    await queue(gym, user, 'view=overdue').expect(403).expect(forbiddenBody);
    await state(gym, 'overdue', member, { user }).expect(403).expect(forbiddenBody);
  });

  it('refuses another gym, another site, a missing right and revoked staff', async () => {
    const [gym, neighbour] = [await createGym(), await createGym()];
    const member = await createMember(gym, ENDS.upcoming);
    const stranger = await createMember(neighbour, ENDS.upcoming);
    const { desk, rabatDesk, membersOnly, membershipsOnly } = gym.staff;

    for (const user of [membersOnly, membershipsOnly, neighbour.owner]) {
      await queue(gym, user, 'view=upcoming').expect(403).expect(forbiddenBody);
      await state(gym, 'upcoming', member, { user }).expect(403).expect(forbiddenBody);
    }
    for (const siteId of [gym.sites.rabat, neighbour.sites.casa]) {
      await queue(gym, desk, `view=upcoming&siteId=${siteId}`).expect(403).expect(forbiddenBody);
    }
    await queue(gym, gym.owner, `view=upcoming&siteId=${neighbour.sites.casa}`).expect(403).expect(forbiddenBody);
    expect(await people(gym, 'upcoming', rabatDesk)).toEqual([]);
    await state(gym, 'upcoming', member, { user: rabatDesk }).expect(404).expect(notFoundBody);
    await state(gym, 'upcoming', stranger).expect(404).expect(notFoundBody);
    await state(gym, 'upcoming', { ...member, membershipId: randomUUID() }).expect(404).expect(notFoundBody);
    expect(await answer(gym, 'overdue', member, { periodId: stranger.periodId })).toEqual(skipped('gone'));

    await answer(gym, 'upcoming', member, { user: desk });
    await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE auth_user_id = ${desk}`;
    await queue(gym, desk, 'view=upcoming').expect(403).expect(forbiddenBody);
    await state(gym, 'upcoming', member, { user: desk }).expect(403).expect(forbiddenBody);
  });

  it('rejects unknown fields, repeated fields and an invalid membership', async () => {
    const gym = await createGym();
    const member = await createMember(gym, ENDS.upcoming);
    const refused = { statusCode: 400, error: 'Bad Request', code: 'VALIDATION_ERROR', message: 'Invalid request' };
    for (const query of ['view=all', 'view=today&view=today', 'view=today&limit=5', 'siteId=bad']) {
      expect((await queue(gym, gym.owner, query).expect(400)).body).toEqual(refused);
    }
    expect((await state(gym, 'upcoming', member).query({ phone: '1' }).expect(400)).body).toEqual(refused);
    expect((await state(gym, 'upcoming', { ...member, membershipId: 'bad' }).expect(400)).body).toEqual(refused);
  });

  it('stays within the agreed statements and is never cached', async () => {
    const gym = await createGym();
    const member = await createMember(gym, ENDS.upcoming);
    const user = gym.staff.desk;
    expect(await countStatements(async () => {
      const { headers } = await queue(gym, user, 'view=upcoming').expect(200);
      expect(headers['cache-control']).toBe('private, no-store');
    })).toBe(3);
    expect(await countStatements(async () => queue(gym, user, `view=upcoming&siteId=${gym.sites.casa}`).expect(200))).toBe(4);
    expect(await countStatements(async () => {
      const { headers } = await state(gym, 'upcoming', member, { user }).expect(200);
      expect(headers['cache-control']).toBe('private, no-store');
    })).toBe(4);
    await pay(gym, member.periodId);
    expect(await countStatements(async () => state(gym, 'upcoming', member, { user }).expect(200))).toBe(3);
  });
});
