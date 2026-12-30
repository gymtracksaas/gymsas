import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import { DashboardOverviewService } from '../src/dashboard-overview/dashboard-overview.service.js';
import type { DatabaseService } from '../src/database/database.service.js';
import { GymHistoryService } from '../src/gym-history/gym-history.service.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { addCalendarDays, calendarAnniversary } from '../src/payments/calendar.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import { startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { buildRbacTestApp, forbiddenBody, inactiveBody, memberApi, notFoundBody } from './support/member-rbac-support.js';

const PHONE = '+212612345678';
const PRICE = '25000';
const VIEWS = ['today', 'upcoming', 'overdue', 'expired', 'unpaid', 'renewal'] as const;
const DESK_PERMISSIONS = [
  'members.read', 'members.create', 'members.update', 'plans.read', 'memberships.read', 'memberships.create',
  'periods.read', 'periods.generate', 'payments.read', 'payments.collect', 'payments.summary.read',
];
const STAFF = {
  manager: { permissions: null, site: 'casa' },
  desk: { permissions: DESK_PERMISSIONS, site: 'casa' },
  archiver: { permissions: ['members.read', 'members.archive'], site: 'casa' },
  blindArchiver: { permissions: ['members.archive'], site: 'casa' },
  rabatArchiver: { permissions: ['members.read', 'members.archive'], site: 'rabat' },
} as const;
type StaffName = keyof typeof STAFF;
type Admin = CustomerPostgresHarness['admin'];

async function createGym(admin: Admin) {
  const [org, owner, plan] = [randomUUID(), randomUUID(), randomUUID()];
  const sites = { casa: randomUUID(), rabat: randomUUID() };
  await admin`INSERT INTO auth.users(id) VALUES (${owner})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${org},'Archive gym',${`archive-${org}`},'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${sites.casa},${org},'Casa'),(${sites.rabat},${org},'Rabat')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES (${plan},${org},'Mensuel',1,250)`;
  await admin`INSERT INTO app.staff_memberships(organization_id,auth_user_id,role) VALUES (${org},${owner},'owner')`;
  const staff: Record<string, string> = {};
  for (const [name, { permissions, site }] of Object.entries(STAFF)) {
    const [person, membership, role] = [randomUUID(), randomUUID(), randomUUID()];
    staff[name] = person;
    await admin`INSERT INTO auth.users(id) VALUES (${person})`;
    if (permissions === null) {
      await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role) VALUES (${membership},${org},${person},'manager')`;
    } else {
      await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${org},${name},1)`;
      await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key)
        SELECT ${role}, unnest(string_to_array(${permissions.join(',')}, ','))`;
      await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,custom_role_id)
        VALUES (${membership},${org},${person},${role})`;
    }
    await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES (${org},${membership},${sites[site]})`;
  }
  return { org, owner, plan, sites, staff: staff as Record<StaffName, string> };
}
type Gym = Awaited<ReturnType<typeof createGym>>;
type Answer = { status: number; body: Record<string, unknown> };

const stored = async (admin: Admin, gym: Gym) => (await admin`SELECT
  (SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM app.customers m WHERE organization_id = ${gym.org}) AS members,
  (SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM app.memberships m WHERE organization_id = ${gym.org}) AS memberships,
  (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM app.membership_periods p WHERE organization_id = ${gym.org}) AS periods,
  (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM app.payments p WHERE organization_id = ${gym.org}) AS payments,
  (SELECT count(*)::int FROM app.member_archive_events WHERE organization_id = ${gym.org}) AS archive_events,
  (SELECT count(*)::int FROM private.audit_events WHERE organization_id = ${gym.org}) AS events,
  (SELECT count(*)::int FROM private.idempotency_requests WHERE organization_id = ${gym.org}) AS requests`)[0];

describe('member archive on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: Admin;
  let app: INestApplication;
  let secondApp: INestApplication;
  let database: DatabaseService;
  const rollout = rbacRolloutFromList('*');

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 2 });
    admin = harness.admin;
    database = harness.runtimeDatabases[0];
    const verifyJwt = async (token: string) => ({ id: token });
    app = await buildRbacTestApp({ database, rollout, verifyJwt });
    secondApp = await buildRbacTestApp({ database: harness.runtimeDatabases[1], rollout, verifyJwt });
  });

  afterAll(async () => {
    try {
      await app?.close();
      await secondApp?.close();
    } finally {
      await harness?.close();
    }
  });

  const as = (gym: Gym, user: string = gym.owner, target = app) => memberApi(target, user, gym.org);
  const read = async (gym: Gym, path: string, user: string = gym.owner) => (await as(gym, user).get(path).expect(200)).body;
  const ids = (page: { items: { id: string }[] }) => page.items.map(({ id }) => id);

  type Options = { user?: string; key?: ReturnType<typeof randomUUID>; target?: INestApplication; body?: object };
  const change = (gym: Gym, memberId: string, action: 'archive' | 'return', options: Options = {}) =>
    as(gym, options.user, options.target).post(`/members/${memberId}/${action}`)
      .set('Idempotency-Key', options.key ?? randomUUID()).send(options.body ?? {});
  const archive = (gym: Gym, memberId: string, options?: Options) => change(gym, memberId, 'archive', options);
  const bringBack = (gym: Gym, memberId: string, options?: Options) => change(gym, memberId, 'return', options);

  const addMember = async (gym: Gym, changes: object = {}) => {
    const { body } = await as(gym).post('/members').set('Idempotency-Key', randomUUID())
      .send({ siteId: gym.sites.casa, firstName: 'Salma', lastName: 'Idrissi', phone: PHONE, ...changes }).expect(201);
    return { memberId: String(body.id), code: String(body.memberCode) };
  };
  const addMembership = async (gym: Gym, memberId: string, startDate: string, endDate: string) => {
    const [{ id }] = await admin<{ id: string }[]>`INSERT INTO app.memberships
        (organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES (${gym.org},${gym.sites.casa},${memberId},${gym.plan},${startDate},${endDate}) RETURNING id`;
    return id;
  };
  const addUnpaid = async (gym: Gym, memberId: string) => {
    const membershipId = await addMembership(gym, memberId, '2026-10-01', '2026-10-31');
    const { body } = await as(gym).post('/membership-periods').set('Idempotency-Key', randomUUID())
      .send({ membershipId, periodIndex: 0 }).expect(201);
    return { membershipId, periodId: String(body.id) };
  };
  const collect = (gym: Gym, periodId: string, target = app) =>
    as(gym, gym.owner, target).post('/payments').set('Idempotency-Key', randomUUID()).send({ periodId, amountMinor: PRICE });
  const cash = async (gym: Gym) => (await read(gym, '/payments/summary')).sites;
  const today = async (days: number) => (await admin<{ day: string }[]>`
    SELECT ((now() AT TIME ZONE 'Africa/Casablanca')::date + ${days}::int)::text AS day`)[0].day;

  const dashboard = async (gym: Gym) => {
    const sections: Record<string, unknown> = {};
    const gate = new CredentialGateService(database);
    await new DashboardOverviewService(gate, rollout, new MembershipDeadlinesService(database, rollout, gate),
      new FinancialReadService(database, rollout, gate))
      .read({ id: gym.owner }, gym.org, '/dashboard-overview', new AbortController().signal, () => undefined, async (section) => {
        Object.assign(sections, section);
      });
    return sections;
  };
  const dailyLists = async (gym: Gym, member: { memberId: string; code: string }) => {
    const lists: Record<string, unknown> = {};
    const paths = [
      '/members?limit=25', `/members?limit=25&q=${member.code}`, '/members?limit=25&q=0612345678', '/members?limit=25&q=Salma%20Idrissi',
      '/members?limit=10&include=search&q=Salma', '/memberships?limit=25',
      ...VIEWS.flatMap((view) => [`/membership-deadlines?view=${view}&limit=25`, `/membership-deadlines/reminder-queue?view=${view}`]),
    ];
    for (const path of paths) lists[path] = (await read(gym, path)).items;
    const { upcoming, expired, overdue } = await dashboard(gym);
    return Object.assign(lists, { upcoming, expired, overdue });
  };

  it('leaves every daily list and count, and comes back once with the same dates', async () => {
    const gym = await createGym(admin);
    const member = await addMember(gym);
    const { memberId } = member;
    const { membershipId, periodId } = await addUnpaid(gym, memberId);
    const dayEnds = [await addMembership(gym, memberId, '2026-11-01', await today(0))];
    const other = await addMember(gym, { firstName: 'Omar', lastName: 'Alami', phone: '+212612000001' });
    await addMembership(gym, other.memberId, '2026-11-01', await today(3));
    const [before, cashBefore] = [await dailyLists(gym, member), await cash(gym)];
    const shown = Object.entries(before).filter(([, list]) => JSON.stringify(list).includes(memberId)).map(([name]) => name);
    expect(shown).toEqual(expect.arrayContaining([
      '/members?limit=25', `/members?limit=25&q=${member.code}`, '/members?limit=25&q=0612345678', '/members?limit=25&q=Salma%20Idrissi',
      '/members?limit=10&include=search&q=Salma', '/memberships?limit=25',
      '/membership-deadlines?view=today&limit=25', '/membership-deadlines?view=overdue&limit=25',
      '/membership-deadlines/reminder-queue?view=overdue', 'overdue',
    ]));
    const profile = await read(gym, `/members/${memberId}?include=profile`);

    const archived = await archive(gym, memberId, { body: { confirmsRunningMembership: true } }).expect(200);
    expect(archived.body).toMatchObject({ id: memberId, memberCode: member.code, status: 'active', archivedAt: expect.any(String) });

    const during = await dailyLists(gym, member);
    for (const [name, list] of Object.entries(during)) expect(JSON.stringify(list), name).not.toContain(memberId);
    expect(JSON.stringify(during['/members?limit=25'])).toContain(other.memberId);
    expect(await cash(gym)).toEqual(cashBefore);
    for (const query of ['', `&q=${member.code}`, '&q=0612345678', '&q=Salma', '&include=search&q=Salma']) {
      expect(ids(await read(gym, `/members?archived=true&limit=10${query}`)), query).toEqual([memberId]);
    }
    const kept = await read(gym, `/members/${memberId}?include=profile`);
    expect(kept.membershipSummary).toEqual(profile.membershipSummary);
    expect(kept.membershipSummary).toMatchObject({ dueMembershipId: membershipId, duePeriodId: periodId, dueAmountMinor: PRICE });
    expect(ids(await read(gym, `/memberships?limit=25&memberId=${memberId}`)).sort()).toEqual([membershipId, ...dayEnds].sort());

    const returned = await bringBack(gym, memberId).expect(200);
    expect(returned.body).toMatchObject({ id: memberId, memberCode: member.code, archivedAt: null });
    const after = await dailyLists(gym, member);
    const withoutChangeTime = (value: unknown) => JSON.parse(JSON.stringify(value, (key, entry) =>
      key === 'updatedAt' || key === 'evaluatedAt' ? undefined : entry));
    expect(withoutChangeTime(after)).toEqual(withoutChangeTime(before));
    expect(withoutChangeTime(await read(gym, `/members/${memberId}?include=profile`))).toEqual(withoutChangeTime(profile));
  });

  it('changes nothing but the member, and leaves a second profile of the same person alone', async () => {
    const gym = await createGym(admin);
    const { memberId } = await addMember(gym);
    await collect(gym, (await addUnpaid(gym, memberId)).periodId).expect(201);
    const twin = await as(gym).post('/members').set('Idempotency-Key', randomUUID())
      .send({ siteId: gym.sites.casa, firstName: 'Salma', lastName: 'Idrissi', phone: PHONE, confirmedDuplicateIds: [memberId] }).expect(201);
    const before = await stored(admin, gym);
    await archive(gym, memberId).expect(200);
    const during = await stored(admin, gym);
    expect([during.memberships, during.periods, during.payments]).toEqual([before.memberships, before.periods, before.payments]);
    expect(ids(await read(gym, '/members?limit=25'))).toEqual([twin.body.id]);
    const warning = await as(gym).post('/members').set('Idempotency-Key', randomUUID())
      .send({ siteId: gym.sites.casa, firstName: 'Salma', lastName: 'Idrissi', phone: PHONE, confirmedDuplicateIds: [] }).expect(200);
    const marks = (warning.body.possibleDuplicates as { id: string; archived: boolean }[]).map(({ id, archived }) => [id, archived]);
    expect(Object.fromEntries(marks)).toEqual({ [memberId]: true, [String(twin.body.id)]: false });

    await bringBack(gym, memberId).expect(200);
    const after = await stored(admin, gym);
    expect([after.memberships, after.periods, after.payments]).toEqual([before.memberships, before.periods, before.payments]);
  });

  it('asks before archiving during a membership and keeps its end date', async () => {
    const gym = await createGym(admin);
    const { memberId } = await addMember(gym);
    const membershipId = await addMembership(gym, memberId, '2026-12-01', '2099-12-31');
    const before = await stored(admin, gym);
    for (const body of [{}, { confirmsRunningMembership: false }]) {
      const refused = await archive(gym, memberId, { body }).expect(409);
      expect(refused.body.code).toBe('MEMBERSHIP_STILL_RUNNING');
    }
    expect(await stored(admin, gym)).toEqual(before);
    await archive(gym, memberId, { body: { confirmsRunningMembership: true } }).expect(200);
    await bringBack(gym, memberId).expect(200);
    expect((await read(gym, `/members/${memberId}?include=membership-summary`)).membershipSummary)
      .toMatchObject({ membershipId, membershipEndDate: '2099-12-31', membershipEnded: false });
    expect((await stored(admin, gym)).memberships).toEqual(before.memberships);
  });

  it('saves each archive and each return with its date, origin and author', async () => {
    const gym = await createGym(admin);
    const { memberId, code } = await addMember(gym);
    await archive(gym, memberId, { user: gym.staff.archiver }).expect(200);
    await bringBack(gym, memberId).expect(200);
    await archive(gym, memberId).expect(200);
    const events = await admin`SELECT action, origin, actor_auth_user_id AS actor,
        occurred_at > COALESCE(lag(occurred_at) OVER (ORDER BY id), '-infinity') AS later
      FROM app.member_archive_events WHERE customer_id = ${memberId} ORDER BY id`;
    expect(events).toEqual([
      { action: 'archived', origin: 'manual', actor: gym.staff.archiver, later: true },
      { action: 'returned', origin: 'manual', actor: gym.owner, later: true },
      { action: 'archived', origin: 'manual', actor: gym.owner, later: true },
    ]);
    const [same] = await admin`SELECT m.archived_at = (SELECT max(e.occurred_at) FROM app.member_archive_events e WHERE e.customer_id = m.id) AS same
      FROM app.customers m WHERE id = ${memberId}`;
    expect(same).toEqual({ same: true });

    const history = new GymHistoryService(new CredentialGateService(database));
    const { items } = await history.list({ id: gym.owner }, () => ({ organizationId: gym.org, query: { limit: 25, category: 'member' } }));
    const lines = items.filter(({ action }) => action === 'member.archived' || action === 'member.returned');
    expect(lines.map(({ action }) => action)).toEqual(['member.archived', 'member.returned', 'member.archived']);
    expect(lines[2]).toMatchObject({ siteId: gym.sites.casa, actor: { authUserId: gym.staff.archiver }, member: { id: memberId, code } });

    await expect(admin`UPDATE app.member_archive_events SET occurred_at = now() WHERE customer_id = ${memberId}`).rejects.toThrow();
    await expect(admin`DELETE FROM app.member_archive_events WHERE customer_id = ${memberId}`).rejects.toThrow();
    const visible = (user: string) => database.withIdentity(user, (tx) => tx.execute(sql`SELECT id FROM app.member_archive_events`));
    expect(await visible(gym.owner)).toHaveLength(3);
    expect(await visible(gym.staff.rabatArchiver)).toHaveLength(0);
    expect(await visible((await createGym(admin)).owner)).toHaveLength(0);
    for (const statement of [
      sql`UPDATE app.customers SET archived_at = NULL WHERE id = ${memberId}::uuid`,
      sql`INSERT INTO app.member_archive_events(organization_id, customer_id, action, origin, occurred_at, actor_auth_user_id)
        VALUES (${gym.org}::uuid, ${memberId}::uuid, 'returned', 'manual', now(), ${gym.owner}::uuid)`,
    ]) {
      await expect(database.withIdentityWrite(gym.owner, (tx) => tx.execute(statement))).rejects.toThrow();
    }
  });

  it('collects an old amount from an archived profile and keeps the member archived', async () => {
    const gym = await createGym(admin);
    const { memberId } = await addMember(gym);
    const { periodId } = await addUnpaid(gym, memberId);
    await archive(gym, memberId).expect(200);
    await read(gym, `/membership-periods/${periodId}/checkout`);
    await collect(gym, periodId).expect(201);
    expect((await cash(gym)).find(({ siteId }: { siteId: string }) => siteId === gym.sites.casa).today)
      .toMatchObject({ count: 1, netAmountMinor: PRICE });
    const profile = await read(gym, `/members/${memberId}?include=membership-summary`);
    expect(profile).toMatchObject({ archivedAt: expect.any(String), membershipSummary: { payment: 'paid', dueAmountMinor: null } });
    expect(ids(await read(gym, '/members?limit=25'))).toEqual([]);
  });

  it('refuses a new membership, a renewal and a new period until the member is back', async () => {
    const gym = await createGym(admin);
    const { memberId } = await addMember(gym);
    const membershipId = await addMembership(gym, memberId, '2026-10-01', '2026-10-31');
    await archive(gym, memberId).expect(200);
    const before = await stored(admin, gym);
    const startDate = await today(0);
    const dates = { startDate, endDate: addCalendarDays(calendarAnniversary(startDate, 1), -1) };
    const terms = { planId: gym.plan, price: '250.00', payment: 'later', ...dates };
    const send = (path: string, body: object) => as(gym).post(path).set('Idempotency-Key', randomUUID()).send(body);
    for (const answer of [
      await send('/memberships', { memberId, siteId: gym.sites.casa, planId: gym.plan, ...dates, status: 'active' }),
      await send('/memberships/record', { memberId, siteId: gym.sites.casa, ...terms }),
      await send(`/membership-deadlines/${membershipId}/renewal`, terms),
      await send('/membership-periods', { membershipId, periodIndex: 0 }),
      await send(`/memberships/${membershipId}/settlement`, { price: '250.00', payment: 'later' }),
    ]) {
      expect([answer.status, answer.body.code]).toEqual([409, 'MEMBER_ARCHIVED']);
    }
    const checked = await as(gym).post(`/membership-deadlines/${membershipId}/message-check`).send({
      purpose: 'reminder', phone: PHONE, periodId: null, dateKind: 'membership-end', date: '2026-10-31', ended: true, amountMinor: null,
    });
    expect(checked.status).toBe(404);
    const reminded = await send(`/membership-deadlines/${membershipId}/reminders`, {
      kind: 'expired', language: 'fr', periodId: null,
    });
    expect(reminded.status).toBe(404);
    expect(await stored(admin, gym)).toEqual(before);

    await bringBack(gym, memberId).expect(200);
    await send('/membership-periods', { membershipId, periodIndex: 0 }).expect(201);
  });

  it('refuses everybody without the right or the site, and changes nothing', async () => {
    const [gym, neighbour] = [await createGym(admin), await createGym(admin)];
    const { memberId } = await addMember(gym);
    const before = await stored(admin, gym);
    for (const user of [gym.staff.manager, gym.staff.desk, gym.staff.blindArchiver, neighbour.owner]) {
      for (const action of ['archive', 'return'] as const) await change(gym, memberId, action, { user }).expect(403, forbiddenBody);
      const [row] = await database.withIdentityWrite(user, (tx) => tx.execute<{ state: string }>(sql`
        SELECT private.set_member_archived(${gym.org}::uuid, ${memberId}::uuid, true, true) AS state`));
      expect(row?.state).toBe('denied');
    }
    await archive(gym, memberId, { user: gym.staff.rabatArchiver }).expect(404, notFoundBody);
    await archive(neighbour, memberId).expect(404, notFoundBody);
    await archive(gym, randomUUID()).expect(404, notFoundBody);
    await as(gym).post(`/members/${memberId}/archive`).send({}).expect(400);
    for (const body of [{ other: true }, { confirmsRunningMembership: 'yes' }]) await archive(gym, memberId, { body }).expect(400);
    await bringBack(gym, memberId, { body: { confirmsRunningMembership: true } }).expect(400);
    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    await archive(gym, memberId).expect(409, inactiveBody);
    expect(await stored(admin, gym)).toEqual(before);
    await admin`UPDATE app.organizations SET status = 'active' WHERE id = ${gym.org}`;
    await archive(gym, memberId, { user: gym.staff.archiver }).expect(200);
    expect(ids(await read(gym, '/members?archived=true&limit=25', gym.staff.archiver))).toEqual([memberId]);
    expect(ids(await read(gym, '/members?archived=true&limit=25', gym.staff.rabatArchiver))).toEqual([]);
    expect(ids(await read(neighbour, '/members?archived=true&limit=25'))).toEqual([]);
  });

  it('archives once for the same request, and a late repeat never archives again', async () => {
    const gym = await createGym(admin);
    const { memberId } = await addMember(gym);
    const key = randomUUID();
    const twice = await Promise.all([app, secondApp].map(async (target) => archive(gym, memberId, { key, target })));
    expect(twice.map(({ status }) => status)).toEqual([200, 200]);
    expect(twice[1].body).toEqual(twice[0].body);
    await archive(gym, memberId).expect(200);
    await bringBack(gym, memberId).expect(200);
    expect((await archive(gym, memberId, { key }).expect(200)).body.archivedAt).toBeNull();
    expect(await stored(admin, gym)).toMatchObject({ archive_events: 2 });
  });

  it('finishes a payment and an archive that arrive together, in both orders', async () => {
    const gym = await createGym(admin);
    for (const paymentFirst of [true, false]) {
      const { memberId } = await addMember(gym, { phone: null, firstName: paymentFirst ? 'Zineb' : 'Hamza' });
      const { periodId } = await addUnpaid(gym, memberId);
      const calls = [async (): Promise<Answer> => collect(gym, periodId), async (): Promise<Answer> => archive(gym, memberId, { target: secondApp })];
      const started: Promise<Answer>[] = [];
      await admin.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${gym.org}, 230026))`;
        for (const [index, call] of (paymentFirst ? calls : calls.toReversed()).entries()) {
          started.push(call());
          for (let attempt = 0; ; attempt += 1) {
            const [row] = await tx<{ waiting: number }[]>`SELECT count(*)::int AS waiting FROM pg_locks
              WHERE locktype = 'advisory' AND NOT granted
                AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
            if (row.waiting > index) break;
            if (attempt === 100) throw new Error('The request never reached the gym lock');
            await delay(10);
          }
        }
      });
      expect((await Promise.all(started)).map(({ status }) => status)).toEqual(paymentFirst ? [201, 200] : [200, 201]);
      expect(await read(gym, `/members/${memberId}?include=membership-summary`))
        .toMatchObject({ archivedAt: expect.any(String), membershipSummary: { payment: 'paid' } });
    }
  });

  it('archives with a bounded number of statements', async () => {
    const gym = await createGym(admin);
    const { memberId } = await addMember(gym);
    const previous = getActiveTelemetryRuntime();
    let statements = 0;
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      countDatabaseStatement: () => { statements += 1; },
      traceDatabaseOperation: async (_operation, run) => run(() => undefined),
    });
    try {
      await archive(gym, memberId).expect(200);
    } finally {
      setActiveTelemetryRuntime(previous);
    }
    expect(statements).toBeLessThanOrEqual(8);
  });
});
