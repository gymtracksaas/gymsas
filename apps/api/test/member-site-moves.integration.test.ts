import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import type { DatabaseService } from '../src/database/database.service.js';
import { GymHistoryService } from '../src/gym-history/gym-history.service.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { RenewalService } from '../src/membership-deadlines/renewal.service.js';
import { addCalendarDays, calendarAnniversary } from '../src/payments/calendar.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import { startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { applyCustomerMigrations } from './support/isolated-customer-db.js';
import { buildRbacTestApp, forbiddenBody, inactiveBody, memberApi, notFoundBody } from './support/member-rbac-support.js';

const MOVE_VERSION = '20261228024000';
const PREVIOUS_VERSION = '20261228014000';
const PHONE = '+212612345678';
const PRICE = '25000';

const DESK_PERMISSIONS = [
  'members.read', 'members.create', 'members.update', 'plans.read', 'memberships.read', 'memberships.create',
  'periods.read', 'periods.generate', 'payments.read', 'payments.collect', 'payments.summary.read',
];
const MOVER_PERMISSIONS = [...DESK_PERMISSIONS, 'members.move'];

type Admin = CustomerPostgresHarness['admin'];
type SiteName = 'casa' | 'rabat' | 'fes';
type StaffMember = { role: 'manager' | readonly string[]; sites: readonly SiteName[] };

const EARLIER_STAFF = {
  managerCasa: { role: 'manager', sites: ['casa'] },
  managerBoth: { role: 'manager', sites: ['casa', 'rabat'] },
  casaDesk: { role: DESK_PERMISSIONS, sites: ['casa'] },
  rabatDesk: { role: DESK_PERMISSIONS, sites: ['rabat'] },
  casaCollector: { role: ['payments.collect', 'periods.read', 'memberships.read', 'members.read'], sites: ['casa'] },
  casaSummary: { role: ['payments.summary.read'], sites: ['casa'] },
  casaPaymentsOnly: { role: ['payments.read'], sites: ['casa'] },
} as const satisfies Record<string, StaffMember>;

const STAFF = {
  ...EARLIER_STAFF,
  mover: { role: MOVER_PERMISSIONS, sites: ['casa', 'rabat'] },
  casaMover: { role: MOVER_PERMISSIONS, sites: ['casa'] },
  blindMover: { role: ['members.move'], sites: ['casa', 'rabat'] },
  plainBoth: { role: DESK_PERMISSIONS, sites: ['casa', 'rabat'] },
  casaReceipts: { role: ['payments.read', 'periods.read'], sites: ['casa'] },
  rabatReceipts: { role: ['payments.read', 'periods.read'], sites: ['rabat'] },
} as const satisfies Record<string, StaffMember>;

async function createGym<T extends Record<string, StaffMember>>(admin: Admin, staff: T) {
  const org = randomUUID();
  const owner = randomUUID();
  const sites = { casa: randomUUID(), rabat: randomUUID(), fes: randomUUID() };
  const plans = { paid: randomUUID(), free: randomUUID() };
  await admin`INSERT INTO auth.users(id) VALUES (${owner})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${org},'Move gym',${`move-${org}`},'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES
    (${sites.casa},${org},'Casa'),(${sites.rabat},${org},'Rabat'),(${sites.fes},${org},'Fes')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES
    (${plans.paid},${org},'Mensuel',1,250),(${plans.free},${org},'Offert',1,0)`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role) VALUES (${randomUUID()},${org},${owner},'owner')`;
  const people: Record<string, string> = {};
  for (const [name, member] of Object.entries(staff)) {
    const [person, membership] = [randomUUID(), randomUUID()];
    people[name] = person;
    await admin`INSERT INTO auth.users(id) VALUES (${person})`;
    if (member.role === 'manager') {
      await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role)
        VALUES (${membership},${org},${person},'manager')`;
    } else {
      const role = randomUUID();
      await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${org},${name},1)`;
      for (const permission of member.role) {
        await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${role},${permission})`;
      }
      await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,custom_role_id)
        VALUES (${membership},${org},${person},${role})`;
    }
    for (const site of member.sites) {
      await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
        VALUES (${org},${membership},${sites[site]})`;
    }
  }
  return { org, owner, sites, plans, staff: people as Record<keyof T, string> };
}

type Gym = { org: string; owner: string; sites: Record<SiteName, string>; plans: { paid: string; free: string } };

const byId = (gym: Gym, target: INestApplication, user: string) => memberApi(target, user, gym.org);

async function register(gym: Gym, target: INestApplication, options: { user?: string; site?: SiteName; free?: boolean; key?: string } = {}) {
  const { user = gym.owner, site = 'casa', free = false, key = randomUUID() } = options;
  const response = await byId(gym, target, user).post('/members/register-and-collect').set('Idempotency-Key', key).send({
    siteId: gym.sites[site], firstName: 'Anas', lastName: 'Berrada', phone: PHONE,
    planId: free ? gym.plans.free : gym.plans.paid,
  }).expect(201);
  const { member, membership, periodId, receipt } = response.body;
  return {
    key, body: response.body, receipt, periodId: String(periodId), memberId: String(member.id), code: String(member.memberCode),
    membershipId: String(membership.id), paymentId: receipt.paymentId === null ? '' : String(receipt.paymentId),
    startDate: String(membership.startDate), endDate: String(membership.endDate),
  };
}

type MoveOptions = { user?: string; from?: string; to?: string; key?: string | null; reason?: string | null; target?: INestApplication };

const recordedRows = async (admin: Admin, gym: Gym) => {
  const rows = async (table: string, dropped: string[] = []) => (await admin<{ row: Record<string, unknown> }[]>`
    SELECT to_jsonb(entry) - string_to_array(${dropped.join(',')}::text, ',') AS row FROM ${admin(`app.${table}`)} AS entry
    WHERE organization_id = ${gym.org} ORDER BY id`).map(({ row }) => row);
  return {
    members: await rows('customers', ['site_id', 'updated_at']),
    memberships: await rows('memberships', ['site_id']),
    periods: await rows('membership_periods', ['site_id']),
    payments: await rows('payments'),
    settlements: await rows('period_settlements'),
    reversals: await rows('payment_reversals'),
  };
};

const everything = async (admin: Admin, gym: Gym) => {
  const [counts] = await admin<{ moves: number; events: number; requests: number; members: unknown[] }[]>`SELECT
    (SELECT count(*)::int FROM app.member_site_moves WHERE organization_id = ${gym.org}) AS moves,
    (SELECT count(*)::int FROM private.audit_events WHERE organization_id = ${gym.org}) AS events,
    (SELECT count(*)::int FROM private.idempotency_requests WHERE organization_id = ${gym.org}) AS requests,
    (SELECT jsonb_agg(to_jsonb(member) ORDER BY id) FROM app.customers member WHERE organization_id = ${gym.org}) AS members`;
  return { ...await recordedRows(admin, gym), ...counts };
};

describe('member site moves on real PostgreSQL', () => {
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

  const gymWithStaff = () => createGym(admin, STAFF);
  const as = (gym: Gym, user: string, target = app) => byId(gym, target, user);

  const move = (gym: Gym, memberId: string, options: MoveOptions = {}) => {
    const { user = gym.owner, from = gym.sites.casa, to = gym.sites.rabat, key = randomUUID(), reason, target = app } = options;
    const call = as(gym, user, target).post(`/members/${memberId}/site`);
    return (key === null ? call : call.set('Idempotency-Key', key))
      .send({ fromSiteId: from, toSiteId: to, ...(reason === undefined ? {} : { reason }) });
  };

  const unpaidPeriod = async (gym: Gym, memberId: string, site: SiteName = 'casa') => {
    const membershipId = randomUUID();
    await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES (${membershipId},${gym.org},${gym.sites[site]},${memberId},${gym.plans.paid},'2026-10-01','2026-10-31')`;
    const { body } = await as(gym, gym.owner).post('/membership-periods').set('Idempotency-Key', randomUUID())
      .send({ membershipId, periodIndex: 0 }).expect(201);
    return { membershipId, periodId: String(body.id) };
  };

  const collect = (gym: Gym, periodId: string, user: string, key: string = randomUUID(), target = app) =>
    as(gym, user, target).post('/payments').set('Idempotency-Key', key).send({ periodId, amountMinor: PRICE });

  const renewal = async (gym: Gym, membershipId: string, user = gym.owner) => {
    const service = new RenewalService(database, rollout);
    const { start } = await service.optionsForRequest({ id: user }, () => ({ organizationId: gym.org, id: membershipId }));
    const body = {
      planId: gym.plans.paid, startDate: start, endDate: addCalendarDays(calendarAnniversary(start, 1), -1),
      price: '250.00', collectCash: true,
    };
    return (key: string) => service.renew({ id: user }, gym.org, membershipId, body, key);
  };

  const cash = async (gym: Gym) => {
    const { body } = await as(gym, gym.owner).get('/payments/summary').expect(200);
    return Object.fromEntries((body.sites as { siteName: string; today: Record<string, unknown> }[])
      .map(({ siteName, today }) => [siteName, today]));
  };

  const payments = async (gym: Gym, user: string, query = '') =>
    (await as(gym, user).get(`/payments${query}`).expect(200)).body.items as Record<string, unknown>[];

  const countStatements = async <T>(work: () => Promise<T>) => {
    const previous = getActiveTelemetryRuntime();
    let statements = 0;
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      countDatabaseStatement: () => { statements += 1; },
      traceDatabaseOperation: async (_operation, run) => run(() => undefined),
    });
    try {
      return { result: await work(), statements };
    } finally {
      setActiveTelemetryRuntime(previous);
    }
  };

  it('moves a paid member and keeps every code, date, price, state and receipt', async () => {
    const [gym, neighbour] = [await gymWithStaff(), await gymWithStaff()];
    const paid = await register(gym, app);
    const stranger = await register(neighbour, app);
    const { membershipId } = await unpaidPeriod(gym, paid.memberId);
    await admin.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`INSERT INTO app.membership_periods(organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
        VALUES (${gym.org},${gym.sites.casa},${paid.memberId},${membershipId},'2025-01-05','2025-02-07','2025-01-05',19900)`;
    });
    const before = await recordedRows(admin, gym);
    const receiptBefore = (await as(gym, gym.owner).get(`/payments/${paid.paymentId}`).expect(200)).body;
    const neighbourBefore = await everything(admin, neighbour);

    const moved = await move(gym, paid.memberId, { user: gym.staff.mover }).expect(200);

    expect(moved.body).toMatchObject({
      id: paid.memberId, siteId: gym.sites.rabat, memberCode: paid.code, phone: PHONE, status: 'active',
    });
    expect(Object.keys(moved.body).sort()).toEqual(Object.keys(paid.body.member).sort());
    expect(await recordedRows(admin, gym)).toEqual(before);
    const [places] = await admin`SELECT
      ARRAY(SELECT DISTINCT site_id::text FROM app.memberships WHERE customer_id = ${paid.memberId}) AS memberships,
      ARRAY(SELECT DISTINCT site_id::text FROM app.membership_periods WHERE customer_id = ${paid.memberId}) AS periods,
      (SELECT count(*)::int FROM app.membership_periods WHERE customer_id = ${paid.memberId}) AS total`;
    expect(places).toEqual({ memberships: [gym.sites.rabat], periods: [gym.sites.rabat], total: 3 });
    expect((await as(gym, gym.owner).get(`/payments/${paid.paymentId}`).expect(200)).body).toEqual(receiptBefore);
    expect(receiptBefore).toMatchObject({ siteId: gym.sites.casa, periodState: 'paid', receiptDetails: null });
    expect(await admin`SELECT customer_id, from_site_id, to_site_id, moved_by_auth_user_id
      FROM app.member_site_moves WHERE organization_id = ${gym.org}`).toEqual([{
      customer_id: paid.memberId, from_site_id: gym.sites.casa, to_site_id: gym.sites.rabat, moved_by_auth_user_id: gym.staff.mover,
    }]);
    expect(await everything(admin, neighbour)).toEqual(neighbourBefore);
    await as(neighbour, neighbour.owner).get(`/members/${paid.memberId}`).expect(404);
    await as(neighbour, neighbour.owner).get(`/members/${stranger.memberId}`).expect(200);
  });

  it('moves an inactive member without changing the status', async () => {
    const gym = await gymWithStaff();
    const { memberId } = await register(gym, app);
    await as(gym, gym.owner).patch(`/members/${memberId}`).send({ status: 'inactive' }).expect(200);
    expect((await move(gym, memberId).expect(200)).body).toMatchObject({ status: 'inactive', siteId: gym.sites.rabat });
  });

  it('leaves received cash at the old site and puts the next cash at the new one, even after a cancellation', async () => {
    const gym = await gymWithStaff();
    const paid = await register(gym, app);
    const before = await cash(gym);
    expect(before.Casa).toMatchObject({ count: 1, netAmountMinor: PRICE });

    await move(gym, paid.memberId).expect(200);
    expect(await cash(gym)).toEqual(before);

    const renewed = await (await renewal(gym, paid.membershipId))(randomUUID());
    expect(renewed).toHaveProperty('receipt.site', { id: gym.sites.rabat, name: 'Rabat' });
    const after = await cash(gym);
    expect(after.Casa).toEqual(before.Casa);
    expect(after.Rabat).toMatchObject({ count: 1, netAmountMinor: PRICE });

    await as(gym, gym.owner).post(`/payments/${paid.paymentId}/reversals`).set('Idempotency-Key', randomUUID())
      .send({ reason: 'Erreur de caisse' }).expect(201);
    const cancelled = await cash(gym);
    expect(cancelled.Rabat).toEqual(after.Rabat);
    expect(cancelled.Casa).toMatchObject({ reversedCount: 1, reversedAmountMinor: PRICE });
  });

  it('lists an unpaid period once, at the new site only', async () => {
    const gym = await gymWithStaff();
    const { memberId } = await register(gym, app);
    const unpaid = await unpaidPeriod(gym, memberId);
    await move(gym, memberId).expect(200);

    const deadlines = new MembershipDeadlinesService(database, rollout);
    const overdue = async (user: string, siteId?: string) => (await deadlines.listForRequest({ id: user }, () => ({
      organizationId: gym.org, filters: { view: 'overdue', ...(siteId === undefined ? {} : { siteId }) }, page: { limit: 25, offset: 0 },
    }))).items.map(({ periodId }) => periodId);
    expect(await overdue(gym.owner)).toEqual([unpaid.periodId]);
    expect(await overdue(gym.owner, gym.sites.rabat)).toEqual([unpaid.periodId]);
    expect(await overdue(gym.owner, gym.sites.casa)).toEqual([]);

    const periods = async (user: string, query = '') =>
      ((await as(gym, user).get(`/membership-periods?state=overdue${query}`).expect(200)).body.items as { id: string }[]).map(({ id }) => id);
    expect(await periods(gym.staff.rabatDesk)).toEqual([unpaid.periodId]);
    expect(await periods(gym.staff.casaDesk)).toEqual([]);
    expect(await periods(gym.owner, `&siteId=${gym.sites.casa}`)).toEqual([]);

    const collected = await collect(gym, unpaid.periodId, gym.staff.rabatDesk).expect(201);
    expect(collected.body).toMatchObject({ siteId: gym.sites.rabat, collectedSiteId: gym.sites.rabat, receiptDetails: null });
  });

  it('keeps each payment at its site and the unpaid period once after a move there and back', async () => {
    const gym = await gymWithStaff();
    const paid = await register(gym, app);
    const unpaid = await unpaidPeriod(gym, paid.memberId);
    await move(gym, paid.memberId).expect(200);
    await (await renewal(gym, paid.membershipId))(randomUUID());
    const between = await cash(gym);
    await move(gym, paid.memberId, { from: gym.sites.rabat, to: gym.sites.casa }).expect(200);

    expect(await cash(gym)).toEqual(between);
    const collectedAt = async (site: SiteName) => (await payments(gym, gym.owner, `?siteId=${gym.sites[site]}`)).map(({ id }) => id);
    expect(await collectedAt('casa')).toEqual([paid.paymentId]);
    expect(await collectedAt('rabat')).toHaveLength(1);
    const overdue = await as(gym, gym.owner).get('/membership-periods?state=overdue').expect(200);
    expect(overdue.body.items).toMatchObject([{ id: unpaid.periodId, siteId: gym.sites.casa }]);
    expect((await everything(admin, gym)).moves).toBe(2);
  });

  it('gives the site of a member on any past day, also with two moves in one day', async () => {
    const gym = await gymWithStaff();
    const { memberId } = await register(gym, app);
    await move(gym, memberId).expect(200);
    await move(gym, memberId, { from: gym.sites.rabat, to: gym.sites.casa }).expect(200);
    await move(gym, memberId, { to: gym.sites.fes }).expect(200);
    const moves = await admin<{ id: string }[]>`SELECT id::text FROM app.member_site_moves WHERE customer_id = ${memberId} ORDER BY id`;
    await admin.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      for (const [index, local] of ['2026-09-03 23:59:59', '2026-09-10 09:00', '2026-09-10 18:00'].entries()) {
        await tx`UPDATE app.member_site_moves SET moved_at = ${local}::text::timestamp AT TIME ZONE 'Africa/Casablanca'
          WHERE id = ${moves[index].id}::bigint`;
      }
    });
    const siteOn = async (day: string) => (await admin<{ site: string }[]>`SELECT COALESCE((
        SELECT past.from_site_id FROM app.member_site_moves past
        WHERE past.organization_id = member.organization_id AND past.customer_id = member.id
          AND past.moved_at >= (${day}::text::date + 1)::timestamp AT TIME ZONE gym.timezone
        ORDER BY past.id LIMIT 1), member.site_id) AS site
      FROM app.customers member JOIN app.organizations gym ON gym.id = member.organization_id
      WHERE member.id = ${memberId}`)[0].site;
    expect(await Promise.all(['2026-08-31', '2026-09-02', '2026-09-03', '2026-09-04', '2026-09-09', '2026-09-10'].map(siteOn)))
      .toEqual([gym.sites.casa, gym.sites.casa, gym.sites.rabat, gym.sites.rabat, gym.sites.rabat, gym.sites.fes]);
  });

  it('refuses everybody without the right or without both sites, and changes nothing', async () => {
    const [gym, neighbour] = [await gymWithStaff(), await gymWithStaff()];
    const { memberId } = await register(gym, app);
    const revoked = await createGym(admin, { mover: STAFF.mover });
    const lost = await register(revoked, app);
    await admin`UPDATE app.site_assignments SET revoked_at = now()
      WHERE organization_id = ${revoked.org} AND site_id = ${revoked.sites.rabat}`;
    const [before, revokedBefore] = [await everything(admin, gym), await everything(admin, revoked)];

    for (const user of ['managerCasa', 'managerBoth', 'casaDesk', 'rabatDesk', 'casaMover', 'blindMover', 'plainBoth'] as const) {
      const { body } = await move(gym, memberId, { user: gym.staff[user] }).expect(403);
      expect(body, user).toEqual(forbiddenBody);
      const [result] = await database.withIdentityWrite(gym.staff[user], (tx) => tx.execute<{ state: string }>(sql`
        SELECT private.move_member_site(${gym.org}::uuid, ${memberId}::uuid, ${gym.sites.casa}::uuid, ${gym.sites.rabat}::uuid)
          ->> 'state' AS state`));
      expect(result?.state, user).toBe('denied');
    }
    await move(revoked, lost.memberId, { user: revoked.staff.mover }).expect(403).expect(forbiddenBody);
    await as(gym, neighbour.owner).post(`/members/${memberId}/site`).set('Idempotency-Key', randomUUID())
      .send({ fromSiteId: gym.sites.casa, toSiteId: gym.sites.rabat }).expect(403).expect(forbiddenBody);
    await move(neighbour, memberId, { from: neighbour.sites.casa, to: neighbour.sites.rabat }).expect(404).expect(notFoundBody);

    expect(await everything(admin, gym)).toEqual(before);
    expect(await everything(admin, revoked)).toEqual(revokedBefore);
  });

  it('answers the same for an unknown site and for a site of another gym', async () => {
    const [gym, neighbour] = [await gymWithStaff(), await gymWithStaff()];
    const { memberId } = await register(gym, app);
    const before = await everything(admin, gym);
    for (const user of [gym.owner, gym.staff.mover]) {
      const answers = [];
      for (const to of [randomUUID(), neighbour.sites.rabat]) {
        const { result, statements } = await countStatements(async () => move(gym, memberId, { user, to }));
        answers.push({ status: result.status, body: result.body, statements });
      }
      expect(answers[0]).toMatchObject({ status: 403, body: forbiddenBody });
      expect(answers[1]).toEqual(answers[0]);
    }
    await move(gym, memberId, { user: gym.staff.mover, to: gym.sites.fes }).expect(403).expect(forbiddenBody);
    expect(await everything(admin, gym)).toEqual(before);
  });

  it('refuses an invalid request, an inactive gym, an old page and a member the person cannot see', async () => {
    const gym = await gymWithStaff();
    const { memberId } = await register(gym, app);
    const valid = { fromSiteId: gym.sites.casa, toSiteId: gym.sites.rabat };
    await move(gym, memberId, { key: null }).expect(400);
    for (const body of [
      {}, { fromSiteId: gym.sites.casa }, { ...valid, toSiteId: gym.sites.casa }, { ...valid, other: true },
      { ...valid, reason: 'a'.repeat(501) }, { ...valid, reason: 12 }, { ...valid, toSiteId: 'rabat' },
    ]) {
      await as(gym, gym.owner).post(`/members/${memberId}/site`).set('Idempotency-Key', randomUUID()).send(body).expect(400);
    }
    await move(gym, randomUUID()).expect(404).expect(notFoundBody);

    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    await move(gym, memberId).expect(409).expect(inactiveBody);
    await admin`UPDATE app.organizations SET status = 'active' WHERE id = ${gym.org}`;

    await move(gym, memberId).expect(200);
    const stale = await move(gym, memberId, { user: gym.staff.mover }).expect(409);
    expect(stale.body.code).toBe('BUSINESS_CONFLICT');
    await move(gym, memberId, { from: gym.sites.rabat, to: gym.sites.fes }).expect(200);
    await move(gym, memberId, { user: gym.staff.mover }).expect(404).expect(notFoundBody);
    expect((await everything(admin, gym)).moves).toBe(2);
  });

  it('moves once for the same request and never again after a later move', async () => {
    const gym = await gymWithStaff();
    const { memberId } = await register(gym, app);
    const key = randomUUID();
    const twice = await Promise.all([app, secondApp].map(async (target) => move(gym, memberId, { key, target })));
    expect(twice.map(({ status }) => status)).toEqual([200, 200]);
    expect(twice[1].body).toEqual(twice[0].body);
    expect(await everything(admin, gym)).toMatchObject({ moves: 1 });
    await move(gym, memberId, { key, reason: 'Autre demande' }).expect(409);

    await move(gym, memberId, { from: gym.sites.rabat, to: gym.sites.casa }).expect(200);
    expect((await move(gym, memberId, { key }).expect(200)).body.siteId).toBe(gym.sites.casa);
    const moves = await admin<{ from: string; to: string; ordered: boolean }[]>`
      SELECT from_site_id AS from, to_site_id AS to,
        moved_at >= COALESCE(lag(moved_at) OVER (ORDER BY id), moved_at) AS ordered
      FROM app.member_site_moves WHERE customer_id = ${memberId} ORDER BY id`;
    expect(moves).toEqual([
      { from: gym.sites.casa, to: gym.sites.rabat, ordered: true },
      { from: gym.sites.rabat, to: gym.sites.casa, ordered: true },
    ]);
  });

  it('keeps past moves unchangeable and shows them only to who sees the member', async () => {
    const gym = await gymWithStaff();
    const { memberId } = await register(gym, app);
    await move(gym, memberId).expect(200);
    await expect(admin`UPDATE app.member_site_moves SET moved_at = now() WHERE customer_id = ${memberId}`).rejects.toThrow();
    await expect(admin`DELETE FROM app.member_site_moves WHERE customer_id = ${memberId}`).rejects.toThrow();
    const visible = (user: string) => database.withIdentity(user, (tx) =>
      tx.execute(sql`SELECT id FROM app.member_site_moves`));
    expect(await visible(gym.owner)).toHaveLength(1);
    expect(await visible(gym.staff.rabatDesk)).toHaveLength(1);
    expect(await visible(gym.staff.casaDesk)).toHaveLength(0);
    expect(await visible((await gymWithStaff()).owner)).toHaveLength(0);
    await expect(database.withIdentityWrite(gym.owner, (tx) => tx.execute(sql`
      UPDATE app.customers SET site_id = ${gym.sites.casa}::uuid WHERE id = ${memberId}::uuid`))).rejects.toThrow();
  });

  it('writes one history line with both sites and the optional reason', async () => {
    const gym = await gymWithStaff();
    const { memberId, code } = await register(gym, app);
    await move(gym, memberId, { user: gym.staff.mover, reason: '  Déménagement  ' }).expect(200);
    await move(gym, memberId, { from: gym.sites.rabat, to: gym.sites.casa, reason: '  ' }).expect(200);
    const history = new GymHistoryService(new CredentialGateService(database));
    const { items } = await history.list({ id: gym.owner }, () => ({ organizationId: gym.org, query: { limit: 25, category: 'member' } }));
    const moves = items.filter(({ action }) => action === 'member.site_moved');
    expect(moves).toHaveLength(2);
    expect(moves[0]).toMatchObject({
      siteId: gym.sites.casa, sites: { removedIds: [gym.sites.rabat], addedIds: [gym.sites.casa] }, reason: null,
    });
    expect(moves[1]).toMatchObject({
      siteId: gym.sites.rabat, sites: { removedIds: [gym.sites.casa], addedIds: [gym.sites.rabat] }, reason: 'Déménagement',
      actor: { authUserId: gym.staff.mover }, member: { id: memberId, code },
    });
    const [line] = await admin`SELECT count(*)::int AS lines FROM private.audit_events
      WHERE organization_id = ${gym.org} AND metadata::text LIKE '%Déménagement%'`;
    expect(line).toEqual({ lines: 0 });
  });

  describe('a payment and a move at the same moment', () => {
    const inOrder = async (gym: Gym, calls: (() => Promise<{ status: number; body: Record<string, unknown> }>)[]) => {
      const started: Promise<{ status: number; body: Record<string, unknown> }>[] = [];
      await admin.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${gym.org}, 230026))`;
        for (const [index, call] of calls.entries()) {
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
      return Promise.all(started);
    };

    it('collects at the old site when the payment comes first', async () => {
      const gym = await gymWithStaff();
      const { memberId } = await register(gym, app);
      const { periodId } = await unpaidPeriod(gym, memberId);
      const [collected, moved] = await inOrder(gym, [
        async () => collect(gym, periodId, gym.staff.casaDesk),
        async () => move(gym, memberId, { target: secondApp }),
      ]);
      expect([collected.status, moved.status]).toEqual([201, 200]);
      expect(await admin`SELECT collected_site_id FROM app.payments WHERE membership_period_id = ${periodId}`)
        .toEqual([{ collected_site_id: gym.sites.casa }]);
    });

    it('collects at the new site, or refuses the old one, when the move comes first', async () => {
      const gym = await gymWithStaff();
      for (const [user, status] of [[gym.owner, 201], [gym.staff.casaDesk, 404]] as const) {
        const { memberId } = await register(gym, app);
        const { periodId } = await unpaidPeriod(gym, memberId);
        const [moved, collected] = await inOrder(gym, [
          async () => move(gym, memberId, { target: secondApp }),
          async () => collect(gym, periodId, user),
        ]);
        expect([moved.status, collected.status]).toEqual([200, status]);
        expect(await admin`SELECT collected_site_id FROM app.payments WHERE membership_period_id = ${periodId}`)
          .toEqual(status === 201 ? [{ collected_site_id: gym.sites.rabat }] : []);
      }
    });
  });

  it('refuses every action of the old site on an open page and gives no phone', async () => {
    const gym = await gymWithStaff();
    const paid = await register(gym, app, { user: gym.staff.casaDesk });
    const unpaid = await unpaidPeriod(gym, paid.memberId);
    const renew = await renewal(gym, paid.membershipId, gym.staff.casaDesk);
    await move(gym, paid.memberId).expect(200);
    const before = await everything(admin, gym);

    for (const user of [gym.staff.casaDesk, gym.staff.managerCasa]) {
      const desk = as(gym, user);
      const answers = [
        await collect(gym, unpaid.periodId, user),
        await desk.patch(`/members/${paid.memberId}`).send({ phone: '+212600000009' }),
        await desk.get(`/members/${paid.memberId}`),
        await desk.get(`/membership-periods/${unpaid.periodId}/checkout`),
      ];
      for (const { status, body } of answers) {
        expect(status).toBe(404);
        expect(body).toEqual(notFoundBody);
      }
      const check = new MembershipDeadlinesService(database, rollout).checkMessageForRequest({ id: user }, () => ({
        organizationId: gym.org, id: paid.membershipId, check: {
          purpose: 'receipt', phone: PHONE, paymentId: paid.paymentId, startDate: paid.startDate, endDate: paid.endDate,
        },
      }));
      await expect(check).rejects.toMatchObject({ response: notFoundBody });
    }
    await expect(renew(randomUUID())).rejects.toMatchObject({ response: notFoundBody });
    expect(await everything(admin, gym)).toEqual(before);
  });

  it('keeps an old receipt at the old site with the name, code and dates only', async () => {
    const gym = await gymWithStaff();
    const paid = await register(gym, app);
    await move(gym, paid.memberId).expect(200);
    const details = {
      siteName: 'Casa', timezone: 'Africa/Casablanca', memberCode: paid.code, fullName: 'Anas Berrada', firstName: 'Anas', lastName: 'Berrada',
      periodStart: paid.startDate, periodEnd: paid.endDate,
    };
    for (const user of [gym.staff.casaDesk, gym.staff.managerCasa]) {
      const rows = await payments(gym, user);
      const single = (await as(gym, user).get(`/payments/${paid.paymentId}`).expect(200)).body;
      const filtered = await payments(gym, user, `?siteId=${gym.sites.casa}&receivedFrom=2026-01-01`);
      for (const row of [...rows, single, ...filtered]) {
        expect(row).toMatchObject({
          id: paid.paymentId, siteId: gym.sites.casa, membershipPeriodId: paid.periodId, amountMinor: PRICE,
          memberId: null, membershipId: null, periodState: null, memberCode: paid.code, receiptDetails: details,
          receiptNumber: expect.stringMatching(/^\d{3,}$/),
        });
        for (const secret of [PHONE, paid.memberId, paid.membershipId, gym.sites.rabat]) {
          expect(JSON.stringify(row)).not.toContain(secret);
        }
      }
      expect([rows.length, filtered.length]).toEqual([1, 1]);
      for (const query of [`?memberId=${paid.memberId}`, `?periodId=${paid.periodId}`, '?state=paid', '?dateFrom=2026-01-01']) {
        expect(await payments(gym, user, query), query).toEqual([]);
      }
    }
    await as(gym, gym.staff.casaSummary).get(`/payments/${paid.paymentId}`).expect(403).expect(forbiddenBody);
  });

  it('shows the old payment at the new site with the member and the collecting site', async () => {
    const gym = await gymWithStaff();
    const paid = await register(gym, app);
    await move(gym, paid.memberId).expect(200);
    const user = gym.staff.rabatDesk;
    expect(await payments(gym, user)).toEqual([]);
    for (const query of [`?memberId=${paid.memberId}`, `?memberId=${paid.memberId}&receivedFrom=2026-01-01`, `?periodId=${paid.periodId}`]) {
      const rows = await payments(gym, user, query);
      expect(rows, query).toHaveLength(1);
      expect(rows[0], query).toMatchObject({
        siteId: gym.sites.casa, memberId: paid.memberId, membershipId: paid.membershipId, periodState: 'paid',
        memberCode: paid.code, receiptDetails: { siteName: 'Casa' },
      });
    }
    const site = { id: gym.sites.casa, name: 'Casa', timezone: 'Africa/Casablanca' };
    for (const viewer of [user, gym.owner]) {
      const { body } = await as(gym, viewer).get(`/membership-periods/${paid.periodId}/checkout`).expect(200);
      expect(body.receipt).toMatchObject({ id: paid.paymentId, reversed: false, site });
    }
    const [row] = await payments(gym, gym.owner, `?siteId=${gym.sites.casa}`);
    expect(row).toMatchObject({ siteId: gym.sites.casa, memberId: paid.memberId, periodState: 'paid', receiptDetails: null });
    expect(await payments(gym, gym.owner, `?siteId=${gym.sites.rabat}`)).toEqual([]);
  });

  it('never gives the name or code to a role that cannot read members', async () => {
    const gym = await gymWithStaff();
    const paid = await register(gym, app);
    const read = async (user: string) => (await as(gym, user).get(`/payments/${paid.paymentId}`).expect(200)).body;
    expect(await read(gym.staff.casaReceipts)).toMatchObject({
      memberCode: null, receiptDetails: null, receiptNumber: expect.stringMatching(/^\d{3,}$/),
    });
    await move(gym, paid.memberId).expect(200);
    const receiptDetails = {
      siteName: 'Casa', timezone: 'Africa/Casablanca', memberCode: null, fullName: null, firstName: null, lastName: null,
      periodStart: paid.startDate, periodEnd: paid.endDate,
    };
    const rows = [
      await read(gym.staff.casaReceipts),
      ...await payments(gym, gym.staff.casaReceipts),
      await read(gym.staff.rabatReceipts),
      ...await payments(gym, gym.staff.rabatReceipts, `?periodId=${paid.periodId}`),
    ];
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row).toMatchObject({ id: paid.paymentId, siteId: gym.sites.casa, memberCode: null, receiptDetails, receiptNumber: expect.stringMatching(/^\d{3,}$/) });
      for (const secret of [PHONE, 'Anas', 'Berrada']) expect(JSON.stringify(row)).not.toContain(secret);
    }
  });

  it('gives receipt details only to people who may read that payment', async () => {
    const gym = await gymWithStaff();
    const paid = await register(gym, app);
    await move(gym, paid.memberId).expect(200);
    const details = (user: string, ids = [paid.paymentId]) => database.withIdentity(user, (tx) => tx.execute(sql`
      SELECT * FROM private.payment_receipt_details(${gym.org}::uuid, string_to_array(${ids.join(',')}::text, ',')::uuid[])`));
    for (const user of ['casaDesk', 'managerCasa', 'rabatDesk'] as const) {
      const rows = await details(gym.staff[user]);
      expect(rows, user).toHaveLength(1);
      expect(Object.keys(rows[0]).sort()).toEqual([
        'collected_site_id', 'first_name', 'full_name', 'last_name', 'member_code', 'payment_id', 'period_end', 'period_start',
        'receipt_number', 'site_name', 'timezone',
      ]);
    }
    for (const user of ['casaSummary', 'casaPaymentsOnly', 'casaCollector', 'blindMover'] as const) {
      expect(await details(gym.staff[user]), user).toHaveLength(0);
    }
    expect(await details((await gymWithStaff()).owner)).toHaveLength(0);
    expect(await details(gym.owner, [paid.paymentId, ...Array.from({ length: 101 }, () => randomUUID())])).toHaveLength(0);
  });

  it('replays a payment, a registration and a renewal after a move without a second payment', async () => {
    const gym = await gymWithStaff();
    const paid = await register(gym, app);
    const unpaid = await unpaidPeriod(gym, paid.memberId);
    const collectKey = randomUUID();
    const collected = await collect(gym, unpaid.periodId, gym.staff.casaCollector, collectKey).expect(201);
    const renew = await renewal(gym, paid.membershipId);
    const renewKey = randomUUID();
    const renewed = await renew(renewKey);
    await move(gym, paid.memberId).expect(200);
    const before = await everything(admin, gym);

    const replayed = await collect(gym, unpaid.periodId, gym.staff.casaCollector, collectKey).expect(201);
    expect(replayed.body).toMatchObject({
      id: collected.body.id, siteId: gym.sites.casa, memberId: null, periodState: null, receiptDetails: { siteName: 'Casa' },
    });
    expect((await register(gym, app, { key: paid.key })).receipt).toEqual(paid.receipt);
    expect(await renew(renewKey)).toEqual(renewed);
    expect(await everything(admin, gym)).toEqual(before);
  });

  it('finds an interrupted registration at its first site and never calls a hidden one unconfirmed', async () => {
    const gym = await gymWithStaff();
    const user = gym.staff.casaDesk;
    const lookup = (key: string) => as(gym, user).get('/members/register-and-collect/receipt').set('Idempotency-Key', key);
    const paid = await register(gym, app, { user });
    const free = await register(gym, app, { user, free: true });
    await move(gym, paid.memberId).expect(200);
    await move(gym, free.memberId).expect(200);
    await lookup(paid.key).expect(404).expect(notFoundBody);
    await lookup(free.key).expect(404).expect(notFoundBody);
    expect((await lookup(randomUUID()).expect(200)).body).toEqual({ status: 'unconfirmed' });
    const before = await everything(admin, gym);
    await as(gym, user).post('/members/register-and-collect').set('Idempotency-Key', paid.key).send({
      siteId: gym.sites.casa, firstName: 'Anas', lastName: 'Berrada', phone: PHONE, planId: gym.plans.paid,
    }).expect(404).expect(notFoundBody);
    expect(await everything(admin, gym)).toEqual(before);

    const [membership] = await admin<{ id: string }[]>`SELECT id FROM app.staff_memberships WHERE auth_user_id = ${user}`;
    const assignRabat = () => admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
      VALUES (${gym.org},${membership.id},${gym.sites.rabat})`;
    await assignRabat();
    for (const { key, receipt } of [paid, free]) {
      expect((await lookup(key).expect(200)).body).toEqual({ status: 'found', receipt });
    }
    await admin`UPDATE app.site_assignments SET revoked_at = now()
      WHERE staff_membership_id = ${membership.id} AND site_id = ${gym.sites.casa}`;
    expect((await lookup(paid.key).expect(200)).body).toEqual({ status: 'found', receipt: paid.receipt });
    await lookup(free.key).expect(404).expect(notFoundBody);
  });

  it('stays within the agreed statements', async () => {
    const gym = await gymWithStaff();
    const [first, second] = [await register(gym, app), await register(gym, app)];
    const user = gym.staff.casaDesk;
    const reads = async (id: string) => ({
      list: (await countStatements(() => payments(gym, user))).statements,
      single: (await countStatements(async () => as(gym, user).get(`/payments/${id}`).expect(200))).statements,
    });
    const before = await reads(first.paymentId);
    const { statements } = await countStatements(async () => move(gym, first.memberId).expect(200));
    expect(statements).toBeLessThanOrEqual(7);
    await move(gym, second.memberId).expect(200);
    const after = await reads(first.paymentId);
    expect(after.list).toBe(before.list + 1);
    expect(after.single).toBe(before.single + 1);
  });
});

describe('the migration on a gym that already works', () => {
  let harness: CustomerPostgresHarness;

  const waitForMigrationLock = async (observer: CustomerPostgresHarness['observer']) => {
    if (!observer) throw new Error('The migration test needs an observer');
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const [row] = await observer<{ waiting: number }[]>`SELECT count(*)::int AS waiting FROM pg_locks
        WHERE relation = 'app.staff_role_permissions'::regclass AND NOT granted`;
      if (row.waiting > 0) return;
      await delay(10);
    }
    throw new Error('The migration never waited for the open request');
  };

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'cluster', observer: true, throughVersion: PREVIOUS_VERSION });
  }, 180_000);

  afterAll(async () => harness?.close());

  it('keeps every row and every payment right, and only adds the cascade', async () => {
    const { admin, database } = harness;
    const gym = await createGym(admin, EARLIER_STAFF);
    const seedPayment = async (site: 'casa' | 'rabat', recordedBy: string) => {
      const [member, membership, period, payment] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name)
        VALUES (${member},${gym.org},${gym.sites[site]},'Lina','Fassi')`;
      await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
        VALUES (${membership},${gym.org},${gym.sites[site]},${member},${gym.plans.paid},'2026-10-01','2026-10-31')`;
      await admin`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
        VALUES (${period},${gym.org},${gym.sites[site]},${member},${membership},'2026-10-01','2026-11-01','2026-10-01',25000)`;
      await admin`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
        VALUES (${payment},${gym.org},${period},25000,'2026-10-02Z',${recordedBy},${gym.sites[site]})`;
      return member;
    };
    const memberId = await seedPayment('casa', gym.staff.casaCollector);
    await seedPayment('casa', gym.owner);
    await seedPayment('rabat', gym.owner);

    const visible = async () => {
      const rows: Record<string, unknown[]> = {};
      for (const [name, user] of Object.entries({ owner: gym.owner, ...gym.staff })) {
        rows[name] = [...await database.withIdentity(user, (tx) => tx.execute(sql`SELECT id FROM app.payments ORDER BY id`))];
      }
      return rows;
    };
    const [rowsBefore, visibleBefore] = [await recordedRows(admin, gym), await visible()];
    expect(Object.fromEntries(Object.entries(visibleBefore).map(([name, rows]) => [name, rows.length]))).toEqual({
      owner: 3, managerCasa: 2, managerBoth: 3, casaDesk: 2, rabatDesk: 1, casaCollector: 2, casaSummary: 2, casaPaymentsOnly: 0,
    });

    let migration: Promise<void> | undefined;
    const membersReadMeanwhile = await database.withIdentity(gym.owner, async (tx) => {
      await tx.execute(sql`SELECT count(*) FROM app.staff_role_permissions`);
      migration = applyCustomerMigrations(admin, { afterVersion: PREVIOUS_VERSION, throughVersion: MOVE_VERSION });
      migration.catch(() => undefined);
      await waitForMigrationLock(harness.observer);
      return tx.execute(sql`SELECT id FROM app.customers`);
    });
    expect(membersReadMeanwhile).toHaveLength(3);
    await migration;

    expect(await recordedRows(admin, gym)).toEqual(rowsBefore);
    expect(await visible()).toEqual(visibleBefore);
    expect(await admin`SELECT conname, confupdtype::text AS on_update, confdeltype::text AS on_delete, convalidated
      FROM pg_constraint WHERE conname IN ('memberships_customer_fkey', 'membership_periods_membership_fkey') ORDER BY conname`)
      .toEqual(['membership_periods_membership_fkey', 'memberships_customer_fkey']
        .map((conname) => ({ conname, on_update: 'c', on_delete: 'r', convalidated: true })));

    const [moved] = await database.withIdentityWrite(gym.owner, (tx) => tx.execute<{ state: string }>(sql`
      SELECT private.move_member_site(${gym.org}::uuid, ${memberId}::uuid, ${gym.sites.casa}::uuid, ${gym.sites.rabat}::uuid)
        ->> 'state' AS state`));
    expect(moved?.state).toBe('moved');
    expect(await recordedRows(admin, gym)).toEqual(rowsBefore);
  });
});
