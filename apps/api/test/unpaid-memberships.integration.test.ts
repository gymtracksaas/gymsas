import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import type { DatabaseService } from '../src/database/database.service.js';
import { GymHistoryService } from '../src/gym-history/gym-history.service.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import { startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { applyCustomerMigrations } from './support/isolated-customer-db.js';
import { buildRbacTestApp, forbiddenBody, inactiveBody, memberApi, notFoundBody } from './support/member-rbac-support.js';

const UNPAID_VERSION = '20261228113000';
const PREVIOUS_VERSION = '20261228073000';
const DATES = { startDate: '2026-12-01', endDate: '2026-12-31' };
const NEXT_DATES = { startDate: '2027-01-01', endDate: '2027-01-31' };

const LATER_PERMISSIONS = [
  'members.read', 'members.create', 'plans.read', 'memberships.read', 'memberships.create', 'periods.read', 'periods.generate',
];
const STAFF = {
  manager: { permissions: null, site: 'casa' },
  cashier: { permissions: [...LATER_PERMISSIONS, 'payments.read', 'payments.collect'], site: 'casa' },
  desk: { permissions: LATER_PERMISSIONS, site: 'casa' },
  memberDesk: { permissions: ['members.read', 'members.create', 'plans.read'], site: 'casa' },
  rabatCashier: { permissions: [...LATER_PERMISSIONS, 'payments.read', 'payments.collect'], site: 'rabat' },
} as const;
type StaffName = keyof typeof STAFF;
type Admin = CustomerPostgresHarness['admin'];

async function createGym(admin: Admin) {
  const [org, owner] = [randomUUID(), randomUUID()];
  const sites = { casa: randomUUID(), rabat: randomUUID() };
  const plans = { paid: randomUUID(), free: randomUUID(), other: randomUUID() };
  await admin`INSERT INTO auth.users(id) VALUES (${owner})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${org},'Unpaid gym',${`unpaid-${org}`},'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${sites.casa},${org},'Casa'),(${sites.rabat},${org},'Rabat')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES
    (${plans.paid},${org},'Mensuel',1,200),(${plans.free},${org},'Offert',1,0),(${plans.other},${org},'Boxe',1,300)`;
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
  return { org, owner, sites, plans, staff: staff as Record<StaffName, string> };
}
type Gym = Awaited<ReturnType<typeof createGym>>;

const counts = async (admin: Admin, gym: Gym) => {
  const [row] = await admin`SELECT
    (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS members,
    (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${gym.org}) AS memberships,
    (SELECT count(*)::int FROM app.membership_periods WHERE organization_id = ${gym.org}) AS periods,
    (SELECT count(*)::int FROM app.payments WHERE organization_id = ${gym.org}) AS payments,
    (SELECT count(*)::int FROM private.audit_events WHERE organization_id = ${gym.org}) AS events,
    (SELECT count(*)::int FROM private.idempotency_requests WHERE organization_id = ${gym.org}) AS requests`;
  return row;
};

const periodRows = (admin: Admin, membershipId: string) => admin`SELECT origin, status, price_minor::text AS price,
    starts_on::text AS starts, (ends_on_exclusive - 1)::text AS ends, cancel_reason AS reason,
    cancelled_at IS NOT NULL AS dated, cancelled_by_auth_user_id AS canceller
  FROM app.membership_periods WHERE membership_id = ${membershipId}`;

describe('unpaid memberships on real PostgreSQL', () => {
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

  const gymWithStaff = () => createGym(admin);
  const send = (gym: Gym, user: string, path: string, body: object, key: string = randomUUID(), target = app) =>
    memberApi(target, user, gym.org).post(path).set('Idempotency-Key', key).send(body);

  const terms = (gym: Gym, payment: 'cash' | 'later') => ({ planId: gym.plans.paid, price: '200.00', payment, ...DATES });
  const registration = (gym: Gym, payment: 'cash' | 'later', changes: object = {}) => ({
    siteId: gym.sites.casa, firstName: 'Salma', lastName: 'Idrissi', ...terms(gym, payment), ...changes,
  });
  const register = async (gym: Gym, payment: 'cash' | 'later', changes: object = {}) => {
    const { body } = await send(gym, gym.owner, '/members/register-and-collect', registration(gym, payment, changes)).expect(201);
    return {
      body, memberId: String(body.member.id), membershipId: String(body.membership.id), periodId: String(body.periodId),
      paymentId: String(body.receipt?.paymentId),
    };
  };
  const addMember = async (gym: Gym) => {
    const { body } = await send(gym, gym.owner, '/members', { siteId: gym.sites.casa, firstName: 'Omar', lastName: 'Alami' }).expect(201);
    return String(body.id);
  };
  const recording = (gym: Gym, memberId: string, payment: 'cash' | 'later', changes: object = {}) =>
    ({ memberId, siteId: gym.sites.casa, ...terms(gym, payment), ...changes });
  const collect = (gym: Gym, periodId: string, user: string = gym.owner) =>
    send(gym, user, '/payments', { periodId, amountMinor: '20000' });
  const cancel = (gym: Gym, membershipId: string, user: string = gym.owner, key: string = randomUUID()) =>
    send(gym, user, `/memberships/${membershipId}/cancel-unpaid`, { reason: 'Erreur de saisie' }, key);
  const summary = async (gym: Gym, memberId: string, user: string = gym.owner) =>
    (await memberApi(app, user, gym.org).get(`/members/${memberId}?include=membership-summary`).expect(200)).body.membershipSummary;
  const oldMembership = async (gym: Gym, memberId: string, dates = DATES) => {
    const { body } = await memberApi(app, gym.owner, gym.org).post('/memberships')
      .send({ memberId, siteId: gym.sites.casa, planId: gym.plans.paid, ...dates, status: 'active' }).expect(201);
    return String(body.id);
  };
  const toCollect = async (gym: Gym) => (await new MembershipDeadlinesService(database, rollout)
    .listForRequest({ id: gym.owner }, () => ({ organizationId: gym.org, filters: { view: 'overdue' }, page: { limit: 25, offset: 0 } })))
    .items.map(({ periodId }) => periodId);
  const cash = async (gym: Gym) => {
    const { body } = await memberApi(app, gym.owner, gym.org).get('/payments/summary').expect(200);
    return (body.sites as { siteId: string; today: { count: number; netAmountMinor: string } }[])
      .filter(({ siteId }) => siteId === gym.sites.casa).map(({ today }) => [today.count, today.netAmountMinor])[0];
  };
  const historyLines = async (gym: Gym) => (await new GymHistoryService(new CredentialGateService(database))
    .list({ id: gym.owner }, () => ({ organizationId: gym.org, query: { limit: 25, category: 'membership' } }))).items
    .filter(({ action }) => action.includes('unpaid'));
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

  it('saves exactly what each choice says', async () => {
    const gym = await gymWithStaff();
    const alone = await addMember(gym);
    expect(await summary(gym, alone)).toBeNull();
    expect(await counts(admin, gym)).toMatchObject({ members: 1, memberships: 0, periods: 0, payments: 0 });

    const paid = await register(gym, 'cash');
    expect(paid.body.receipt).toMatchObject({ amountMinor: '20000' });
    expect(await cash(gym)).toEqual([1, '20000']);
    expect(await summary(gym, paid.memberId)).toMatchObject({ payment: 'paid', membershipId: paid.membershipId, dueAmountMinor: null });
    expect(await toCollect(gym)).toEqual([]);

    const unpaid = await register(gym, 'later');
    expect(unpaid.body.receipt).toBeNull();
    expect(await cash(gym)).toEqual([1, '20000']);
    expect(await toCollect(gym)).toEqual([unpaid.periodId]);
    expect(await summary(gym, unpaid.memberId)).toMatchObject({
      payment: 'unpaid', membershipId: unpaid.membershipId, dueMembershipId: unpaid.membershipId,
      duePeriodId: unpaid.periodId, dueAmountMinor: '20000',
    });

    const free = await register(gym, 'later', { planId: gym.plans.free, price: '0.00' });
    expect(free.body.receipt).toBeNull();
    expect(await summary(gym, free.memberId)).toMatchObject({ payment: 'free', dueAmountMinor: null });
    expect(await toCollect(gym)).toEqual([unpaid.periodId]);

    await collect(gym, unpaid.periodId, gym.staff.cashier).expect(201);
    expect(await cash(gym)).toEqual([2, '40000']);
    expect(await toCollect(gym)).toEqual([]);
    expect(await summary(gym, unpaid.memberId)).toMatchObject({ payment: 'paid', membershipEndDate: DATES.endDate });

    const origin = async (id: string) => (await periodRows(admin, id)).map((row) => row.origin);
    expect(await origin(paid.membershipId)).toEqual(['collected']);
    expect(await origin(unpaid.membershipId)).toEqual(['unpaid']);
    expect(await origin(free.membershipId)).toEqual(['free']);
  });

  it('keeps the first price and dates when the plan price rises before the payment', async () => {
    const gym = await gymWithStaff();
    const { memberId, membershipId, periodId } = await register(gym, 'later');
    const before = await periodRows(admin, membershipId);
    await admin`UPDATE app.membership_plans SET price = 250 WHERE id = ${gym.plans.paid}`;
    expect(await summary(gym, memberId)).toMatchObject({ dueAmountMinor: '20000' });
    const detail = await memberApi(app, gym.owner, gym.org).get(`/memberships/${membershipId}?include=relations`).expect(200);
    expect(detail.body.agreedPriceMinor).toBe('20000');

    const received = await collect(gym, periodId).expect(201);
    expect(received.body).toMatchObject({ amountMinor: '20000' });
    expect(await periodRows(admin, membershipId)).toEqual(before);
    const next = await send(gym, gym.owner, '/memberships/record',
      recording(gym, memberId, 'later', { ...NEXT_DATES, price: '250.00' })).expect(201);
    expect(await periodRows(admin, String(next.body.id))).toMatchObject([{ origin: 'unpaid', price: '25000' }]);
  });

  it('saves nothing and answers with the new terms when the plan changed meanwhile', async () => {
    const gym = await gymWithStaff();
    const first = await register(gym, 'later');
    await admin`UPDATE app.membership_plans SET price = 250 WHERE id = ${gym.plans.paid}`;
    const before = await counts(admin, gym);
    const changed = (dates: typeof DATES, planActive = true) => ({ membershipChanged: {
      planId: gym.plans.paid, planName: 'Mensuel', price: '250.00', ...dates, planActive, siteId: gym.sites.casa, offerId: null, offers: [],
      quote: {
        version: expect.stringMatching(/^[0-9a-f]{64}$/), totalMinor: '25000',
        lines: [{ kind: 'membership', label: 'Mensuel', quantity: 1, unitMinor: '25000', amountMinor: '25000' }],
      },
    } });

    const key = randomUUID();
    const routes = [
      ['/members/register-and-collect', registration(gym, 'cash'), DATES],
      ['/memberships/record', recording(gym, first.memberId, 'later', NEXT_DATES), NEXT_DATES],
      [`/membership-deadlines/${first.membershipId}/renewal`, { ...terms(gym, 'later'), ...NEXT_DATES }, NEXT_DATES],
    ] as const;
    for (const [path, body, dates] of routes) {
      expect((await send(gym, gym.owner, path, body, key).expect(200)).body).toEqual(changed(dates));
    }
    const wrongEnd = await send(gym, gym.owner, '/memberships/record',
      recording(gym, first.memberId, 'later', { ...NEXT_DATES, price: '250.00', endDate: '2027-02-28' })).expect(200);
    expect(wrongEnd.body).toEqual(changed(NEXT_DATES));
    expect(await counts(admin, gym)).toEqual(before);
    await send(gym, gym.owner, '/memberships/record',
      recording(gym, first.memberId, 'later', { ...NEXT_DATES, price: '250.00' }), key).expect(201);

    await admin`UPDATE app.membership_plans SET is_active = false WHERE id = ${gym.plans.paid}`;
    const inactive = await send(gym, gym.owner, '/members/register-and-collect', registration(gym, 'later', { price: '250.00' })).expect(200);
    expect(inactive.body).toEqual(changed(DATES, false));
  });

  type Quote = { version: string; totalMinor: string; lines: { label: string | null; amountMinor: string }[] };
  const read = async (gym: Gym, path: string, user: string = gym.owner) =>
    (await memberApi(app, user, gym.org).get(path).expect(200)).body;
  const planQuoteOf = async (gym: Gym): Promise<Quote> =>
    (await read(gym, '/membership-plans?isActive=true')).items.find((plan: { id: string }) => plan.id === gym.plans.paid).quote;
  const renewalQuoteOf = async (gym: Gym, membershipId: string): Promise<Quote> =>
    (await read(gym, `/membership-deadlines/${membershipId}/renewal`)).plans.find((plan: { id: string }) => plan.id === gym.plans.paid).quote;
  const periodQuoteOf = async (gym: Gym, periodId: string, user?: string): Promise<Quote> =>
    (await read(gym, `/membership-periods/${periodId}/checkout`, user)).quote;
  const agreementQuoteOf = async (gym: Gym, membershipId: string): Promise<Quote> =>
    (await read(gym, `/memberships/${membershipId}?include=relations`)).quote;
  const moveToRabat = (gym: Gym, memberId: string) =>
    admin`UPDATE app.customers SET site_id = ${gym.sites.rabat} WHERE id = ${memberId}`;

  it('shows the same line and total in every payment journey and saves with the confirmed version', async () => {
    const gym = await gymWithStaff();
    const plan = await planQuoteOf(gym);
    const first = await register(gym, 'later', { quoteVersion: plan.version });
    const renewal = await renewalQuoteOf(gym, first.membershipId);
    const owed = await periodQuoteOf(gym, first.periodId);
    const old = await oldMembership(gym, await addMember(gym));
    const agreed = await agreementQuoteOf(gym, old);
    for (const { lines, totalMinor } of [plan, renewal, owed, agreed]) {
      expect(totalMinor).toBe('20000');
      expect(lines).toEqual([{ kind: 'membership', label: 'Mensuel', quantity: 1, unitMinor: '20000', amountMinor: '20000' }]);
    }

    const collected = await send(gym, gym.owner, '/payments',
      { periodId: first.periodId, amountMinor: '20000', quoteVersion: owed.version }).expect(201);
    const [saved] = await admin`SELECT label, amount_minor::text AS amount FROM app.payment_lines WHERE payment_id = ${collected.body.id}`;
    expect(saved).toEqual({ label: owed.lines[0].label, amount: owed.lines[0].amountMinor });
    expect(await periodQuoteOf(gym, first.periodId)).toBeNull();
    await send(gym, gym.owner, `/membership-deadlines/${first.membershipId}/renewal`,
      { ...terms(gym, 'cash'), ...NEXT_DATES, quoteVersion: renewal.version }).expect(201);
    await send(gym, gym.owner, `/memberships/${old}/settlement`, { price: '200.00', payment: 'cash', quoteVersion: agreed.version }).expect(201);
    await send(gym, gym.owner, '/memberships/record',
      recording(gym, await addMember(gym), 'cash', { quoteVersion: plan.version })).expect(201);
  });

  it('asks again when the member moved to another site, with the same total', async () => {
    const gym = await gymWithStaff();
    const owing = await register(gym, 'later');
    const paid = await register(gym, 'cash');
    const settledLater = await addMember(gym);
    const old = await oldMembership(gym, settledLater);
    const newcomer = await addMember(gym);
    const [plan, owed, renewal, agreed] = [
      await planQuoteOf(gym), await periodQuoteOf(gym, owing.periodId),
      await renewalQuoteOf(gym, paid.membershipId), await agreementQuoteOf(gym, old),
    ];
    for (const memberId of [owing.memberId, paid.memberId, settledLater, newcomer]) await moveToRabat(gym, memberId);
    const before = await counts(admin, gym);
    const collection = { periodId: owing.periodId, amountMinor: '20000' };
    const key = randomUUID();
    const refused = await send(gym, gym.owner, '/payments', { ...collection, quoteVersion: owed.version }, key).expect(200);
    expect(refused.body.quoteChanged).toMatchObject({ siteId: gym.sites.rabat, ...DATES, quote: { totalMinor: '20000' } });
    const settlement = await send(gym, gym.owner, `/memberships/${old}/settlement`,
      { price: '200.00', payment: 'cash', quoteVersion: agreed.version }).expect(200);
    expect(settlement.body.quoteChanged).toMatchObject({ siteId: gym.sites.rabat, quote: { totalMinor: '20000' } });
    const renewed = await send(gym, gym.owner, `/membership-deadlines/${paid.membershipId}/renewal`,
      { ...terms(gym, 'cash'), ...NEXT_DATES, quoteVersion: renewal.version }).expect(200);
    expect(renewed.body.membershipChanged).toMatchObject({ siteId: gym.sites.rabat, price: '200.00' });
    const recorded = await send(gym, gym.owner, '/memberships/record',
      recording(gym, newcomer, 'cash', { quoteVersion: plan.version })).expect(200);
    expect(recorded.body.membershipChanged).toMatchObject({ siteId: gym.sites.rabat, price: '200.00' });
    expect(await counts(admin, gym)).toEqual(before);

    await send(gym, gym.owner, '/payments',
      { ...collection, quoteVersion: refused.body.quoteChanged.quote.version }, key).expect(201);
    await send(gym, gym.owner, '/memberships/record', recording(gym, newcomer, 'cash',
      { siteId: gym.sites.rabat, quoteVersion: recorded.body.membershipChanged.quote.version })).expect(201);
  });

  it('keeps the unpaid amount of that day and finds the same payment after a lost answer', async () => {
    const gym = await gymWithStaff();
    const { periodId } = await register(gym, 'later');
    await admin`UPDATE app.membership_plans SET price = 250 WHERE id = ${gym.plans.paid}`;
    const owed = await periodQuoteOf(gym, periodId, gym.staff.cashier);
    expect(owed.totalMinor).toBe('20000');
    const body = { periodId, amountMinor: '20000', quoteVersion: owed.version };
    await send(gym, gym.owner, '/payments', { ...body, amountMinor: '25000' }).expect(409);
    const key = randomUUID();
    const first = await send(gym, gym.staff.cashier, '/payments', body, key).expect(201);
    const second = await send(gym, gym.staff.cashier, '/payments', body, key).expect(201);
    expect(second.body.id).toBe(first.body.id);
    expect(await counts(admin, gym)).toMatchObject({ payments: 1 });
  });

  it('gives no detail of a payment to another gym, another site or a role without the right', async () => {
    const [gym, other] = [await gymWithStaff(), await gymWithStaff()];
    const { periodId } = await register(gym, 'later');
    const { version } = await periodQuoteOf(gym, periodId);
    const { version: planVersion } = await planQuoteOf(gym);
    const movedAway = await addMember(gym);
    await moveToRabat(gym, movedAway);
    const before = await counts(admin, gym);
    const body = { periodId, amountMinor: '20000', quoteVersion: 'a'.repeat(64) };
    await send(other, other.owner, '/payments', body).expect(404, notFoundBody);
    await send(gym, gym.staff.rabatCashier, '/payments', body).expect(404, notFoundBody);
    await send(gym, gym.staff.desk, '/payments', { ...body, quoteVersion: version }).expect(403, forbiddenBody);
    await memberApi(app, other.owner, other.org).get(`/membership-periods/${periodId}/checkout`).expect(404, notFoundBody);
    await send(gym, gym.staff.cashier, '/memberships/record',
      recording(gym, movedAway, 'cash', { quoteVersion: planVersion })).expect(404, notFoundBody);
    expect(await counts(admin, gym)).toEqual(before);
  });

  it('saves one member, one membership and one amount for the same request key', async () => {
    const gym = await gymWithStaff();
    const key = randomUUID();
    const both = await Promise.all([app, secondApp].map((target) =>
      send(gym, gym.owner, '/members/register-and-collect', registration(gym, 'later'), key, target).expect(201)));
    expect(both[0].body).toEqual(both[1].body);
    const retry = await send(gym, gym.owner, '/members/register-and-collect', registration(gym, 'later'), key).expect(201);
    expect(retry.body).toEqual(both[0].body);
    expect(await counts(admin, gym)).toMatchObject({ members: 1, memberships: 1, periods: 1, payments: 0 });
    await send(gym, gym.owner, '/members/register-and-collect', registration(gym, 'cash'), key).expect(409);

    const { member, membership } = both[0].body;
    const renewalKey = randomUUID();
    const renewals = await Promise.all([app, secondApp].map((target) => send(gym, gym.owner,
      `/membership-deadlines/${membership.id}/renewal`, { ...terms(gym, 'later'), ...NEXT_DATES }, renewalKey, target).expect(201)));
    expect(renewals[0].body).toEqual(renewals[1].body);
    expect(renewals[0].body.receipt).toBeNull();
    expect(await counts(admin, gym)).toMatchObject({ memberships: 2, periods: 2, payments: 0 });
    expect(await summary(gym, String(member.id))).toMatchObject({ dueMembershipId: membership.id, membershipId: renewals[0].body.id });
  });

  it('lets one of two people save the same membership', async () => {
    const gym = await gymWithStaff();
    const memberId = await addMember(gym);
    const answers = await Promise.all([
      send(gym, gym.staff.desk, '/memberships/record', recording(gym, memberId, 'later')),
      send(gym, gym.staff.cashier, '/memberships/record', recording(gym, memberId, 'cash'), randomUUID(), secondApp),
    ]);
    expect(answers.map(({ status }) => status).sort((left, right) => left - right)).toEqual([201, 409]);
    expect(await counts(admin, gym)).toMatchObject({ memberships: 1, periods: 1 });
    await send(gym, gym.owner, '/memberships/record',
      recording(gym, memberId, 'later', { planId: gym.plans.other, price: '300.00' })).expect(409);
    expect(await counts(admin, gym)).toMatchObject({ memberships: 1, periods: 1 });
  });

  it('follows the rights of each role, also when the API is called directly', async () => {
    const [gym, other] = [await gymWithStaff(), await gymWithStaff()];
    const memberId = await addMember(gym);
    const { membershipId } = await register(gym, 'later');
    const old = await oldMembership(gym, await addMember(gym));
    const before = await counts(admin, gym);
    const settlement = { price: '200.00', payment: 'later' };

    for (const user of [gym.staff.memberDesk, other.owner]) {
      await send(gym, user, '/members/register-and-collect', registration(gym, 'later')).expect(403, forbiddenBody);
      await send(gym, user, '/memberships/record', recording(gym, memberId, 'later')).expect(403, forbiddenBody);
      await send(gym, user, `/memberships/${old}/settlement`, settlement).expect(403, forbiddenBody);
    }
    await send(gym, gym.staff.desk, '/members/register-and-collect', registration(gym, 'cash')).expect(403, forbiddenBody);
    await send(gym, gym.staff.desk, '/memberships/record', recording(gym, memberId, 'cash')).expect(403, forbiddenBody);
    await send(gym, gym.staff.desk, `/memberships/${old}/settlement`, { ...settlement, payment: 'cash' }).expect(403, forbiddenBody);
    await send(gym, gym.staff.rabatCashier, '/memberships/record', recording(gym, memberId, 'later')).expect(403, forbiddenBody);
    await send(gym, gym.staff.rabatCashier, `/memberships/${old}/settlement`, settlement).expect(404, notFoundBody);
    for (const user of [gym.staff.manager, gym.staff.cashier, gym.staff.rabatCashier, other.owner]) {
      await cancel(gym, membershipId, user).expect(403, forbiddenBody);
    }
    await cancel(other, membershipId).expect(404, notFoundBody);
    await send(other, other.owner, `/memberships/${old}/settlement`, settlement).expect(404, notFoundBody);
    expect(await counts(admin, gym)).toEqual(before);

    const { body: seen } = await memberApi(app, gym.staff.memberDesk, gym.org)
      .get(`/members/${memberId}?include=membership-summary`).expect(200);
    expect(seen).not.toHaveProperty('membershipSummary');
    await send(gym, gym.staff.desk, '/memberships/record', recording(gym, memberId, 'later')).expect(201);
    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    await cancel(gym, membershipId).expect(409, inactiveBody);
  });

  it('writes one history line for each unpaid membership, or saves nothing', async () => {
    const gym = await gymWithStaff();
    const { memberId, membershipId } = await register(gym, 'later');
    await register(gym, 'later', { planId: gym.plans.free, price: '0.00' });
    await register(gym, 'cash');
    expect(await historyLines(gym)).toEqual([expect.objectContaining({
      action: 'membership.recorded_unpaid', siteId: gym.sites.casa, membershipId,
      actor: expect.objectContaining({ authUserId: gym.owner }), member: expect.objectContaining({ id: memberId, code: '100' }),
      membershipTerms: { planName: 'Mensuel', priceMinor: '20000', ...DATES },
    })]);

    const before = await counts(admin, gym);
    await admin.unsafe(`CREATE FUNCTION private.reject_unpaid_line() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic history failure'; END $$;
      CREATE TRIGGER reject_unpaid_line BEFORE INSERT ON private.audit_events
      FOR EACH ROW WHEN (NEW.event_type = 'membership.recorded_unpaid') EXECUTE FUNCTION private.reject_unpaid_line()`);
    try {
      await send(gym, gym.owner, '/members/register-and-collect', registration(gym, 'later')).expect(500);
      await send(gym, gym.owner, '/memberships/record', recording(gym, memberId, 'later', NEXT_DATES)).expect(500);
      await send(gym, gym.owner, `/membership-deadlines/${membershipId}/renewal`, { ...terms(gym, 'later'), ...NEXT_DATES }).expect(500);
    } finally {
      await admin.unsafe('DROP TRIGGER reject_unpaid_line ON private.audit_events; DROP FUNCTION private.reject_unpaid_line()');
    }
    expect(await counts(admin, gym)).toEqual(before);
  });

  it('lets the owner cancel an unpaid membership and use the dates again', async () => {
    const gym = await gymWithStaff();
    const { memberId, membershipId } = await register(gym, 'later');
    const key = randomUUID();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await cancel(gym, membershipId, gym.owner, key).expect(200, { id: membershipId, status: 'cancelled' });
    }
    expect(await periodRows(admin, membershipId)).toEqual([{
      origin: 'unpaid', status: 'cancelled', price: '20000', starts: DATES.startDate, ends: DATES.endDate,
      reason: 'Erreur de saisie', dated: true, canceller: gym.owner,
    }]);
    expect(await summary(gym, memberId)).toBeNull();
    expect(await toCollect(gym)).toEqual([]);
    expect((await historyLines(gym)).map(({ action, reason, membershipTerms }) => ({ action, reason, membershipTerms }))).toEqual([
      { action: 'membership.unpaid_cancelled', reason: 'Erreur de saisie', membershipTerms: { planName: 'Mensuel', priceMinor: '20000', ...DATES } },
      { action: 'membership.recorded_unpaid', reason: null, membershipTerms: { planName: 'Mensuel', priceMinor: '20000', ...DATES } },
    ]);
    await cancel(gym, membershipId).expect(409);

    const again = await send(gym, gym.owner, '/memberships/record', recording(gym, memberId, 'cash')).expect(201);
    expect(again.body.receipt).toMatchObject({ amountMinor: '20000' });
    await cancel(gym, String(again.body.id)).expect(409);
  });

  it('leaves nothing to cancel after the payment of a registration was cancelled, and a cancelled renewal can be made again', async () => {
    const gym = await gymWithStaff();
    const mistake = await register(gym, 'cash');
    await cancel(gym, mistake.membershipId).expect(409);
    await send(gym, gym.owner, `/payments/${mistake.paymentId}/reversals`, { reason: 'Mauvais membre' }).expect(201);
    await cancel(gym, mistake.membershipId).expect(409);
    expect(await toCollect(gym)).toEqual([]);
    expect(await cash(gym)).toEqual([0, '0']);

    const { membershipId } = await register(gym, 'cash');
    const renew = () => send(gym, gym.staff.desk, `/membership-deadlines/${membershipId}/renewal`, { ...terms(gym, 'later'), ...NEXT_DATES });
    const first = await renew().expect(201);
    await renew().expect(409);
    await cancel(gym, String(first.body.id)).expect(200);
    const second = await renew().expect(201);
    expect(second.body.id).not.toBe(first.body.id);
  });

  it('settles an old membership only when staff choose, with its own price and dates', async () => {
    const gym = await gymWithStaff();
    const [first, second] = [await addMember(gym), await addMember(gym)];
    const [unpaidOld, paidOld] = [await oldMembership(gym, first), await oldMembership(gym, second)];
    expect(await summary(gym, first)).toMatchObject({ payment: 'unrecorded', membershipId: unpaidOld, dueAmountMinor: null });
    expect(await toCollect(gym)).toEqual([]);
    await admin`UPDATE app.membership_plans SET price = 250 WHERE id = ${gym.plans.paid}`;

    const settle = (id: string, payment: 'cash' | 'later', price = '200.00', user: string = gym.owner) =>
      send(gym, user, `/memberships/${id}/settlement`, { price, payment });
    await settle(unpaidOld, 'later', '250.00').expect(409);
    const later = await settle(unpaidOld, 'later', '200.00', gym.staff.desk).expect(201);
    expect(later.body).toMatchObject({ id: unpaidOld, receipt: null });
    expect(await periodRows(admin, unpaidOld)).toMatchObject([{ origin: 'unpaid', price: '20000', starts: DATES.startDate, ends: DATES.endDate }]);
    await settle(unpaidOld, 'cash').expect(409);
    const paid = await settle(paidOld, 'cash', '200.00', gym.staff.cashier).expect(201);
    expect(paid.body.receipt).toMatchObject({ amountMinor: '20000' });
    expect(await periodRows(admin, paidOld)).toMatchObject([{ origin: 'collected' }]);
    expect(await cash(gym)).toEqual([1, '20000']);

    const short = await oldMembership(gym, await addMember(gym), { startDate: '2026-12-01', endDate: '2026-12-15' });
    const before = await counts(admin, gym);
    await settle(short, 'later', '250.00').expect(409);
    await settle(short, 'cash', '250.00').expect(409);
    expect(await counts(admin, gym)).toEqual(before);
  });

  it('refuses every other change of an amount from the database itself', async () => {
    const [gym, other] = [await gymWithStaff(), await gymWithStaff()];
    const { membershipId, periodId } = await register(gym, 'later');
    const paid = await register(gym, 'cash');
    const asRuntime = (user: string, statement: ReturnType<typeof sql>) =>
      database.withIdentityWrite(user, (tx) => tx.execute(statement));
    const denied = { cause: { code: '42501' } };
    for (const statement of [
      sql`UPDATE app.membership_periods SET status = 'cancelled' WHERE id = ${periodId}`,
      sql`UPDATE app.membership_periods SET price_minor = 1 WHERE id = ${periodId}`,
      sql`UPDATE app.membership_periods SET origin = 'collected' WHERE id = ${periodId}`,
      sql`INSERT INTO app.membership_periods(origin) VALUES ('collected')`,
    ]) await expect(asRuntime(gym.owner, statement)).rejects.toMatchObject(denied);

    const cancelAs = async (user: string, id: string) => (await asRuntime(user, sql`
      SELECT private.cancel_unpaid_membership(${gym.org}::uuid, ${id}::uuid, 'Test') ->> 'state' AS state`))[0]?.state;
    for (const user of [gym.staff.manager, gym.staff.cashier, other.owner]) expect(await cancelAs(user, membershipId)).toBe('denied');
    expect(await cancelAs(gym.owner, paid.membershipId)).toBe('conflict');
    expect(await cancelAs(gym.owner, randomUUID())).toBe('not_found');

    const immutable = { code: '23514' };
    const cancelled = admin`status = 'cancelled', cancelled_at = now(), cancelled_by_auth_user_id = ${gym.owner}, cancel_reason = 'Test'`;
    for (const change of [
      admin`origin = 'collected'`,
      admin`price_minor = 1`,
      admin`status = 'cancelled'`,
      admin`${cancelled}, price_minor = 1`,
      admin`${cancelled}, due_date = due_date + 1`,
    ]) await expect(admin`UPDATE app.membership_periods SET ${change} WHERE id = ${periodId}`).rejects.toMatchObject(immutable);
    await expect(admin`UPDATE app.membership_periods SET ${cancelled} WHERE id = ${paid.periodId}`).rejects.toMatchObject(immutable);
    expect(await periodRows(admin, membershipId)).toMatchObject([{ status: 'expected', price: '20000', origin: 'unpaid' }]);
  });

  it('gives each member of a list its own summary, at the price of one statement', async () => {
    const gym = await gymWithStaff();
    const [paid, unpaid] = [await register(gym, 'cash'), await register(gym, 'later')];
    const alone = await addMember(gym);
    const list = (query: string) => memberApi(app, gym.owner, gym.org).get(`/members${query}`).expect(200);
    const { body } = await list('?include=membership-summary');
    const words = Object.fromEntries((body.items as { id: string; membershipSummary: { payment: string } | null }[])
      .map(({ id, membershipSummary }) => [id, membershipSummary?.payment ?? null]));
    expect(words).toEqual({ [paid.memberId]: 'paid', [unpaid.memberId]: 'unpaid', [alone]: null });
    expect((await list('')).body.items[0]).not.toHaveProperty('membershipSummary');
    expect(await statementsOf(async () => list('?include=membership-summary'))).toBe(await statementsOf(async () => list('')));
    const searchCount = await statementsOf(async () => list('?include=search&q=A&limit=10'));
    expect(searchCount).toBe(await statementsOf(async () => list('?q=A&limit=10')));
    await addMember(gym);
    expect(await statementsOf(async () => list('?include=search&q=A&limit=10'))).toBe(searchCount);

    const single = (query = '') => memberApi(app, gym.owner, gym.org).get(`/members/${unpaid.memberId}${query}`).expect(200);
    expect(await statementsOf(async () => single('?include=profile'))).toBe(await statementsOf(async () => single('?include=reminders')));
  });

  it('stays within the agreed statements for each write', async () => {
    const gym = await gymWithStaff();
    const members = [await addMember(gym), await addMember(gym)];
    const old = await oldMembership(gym, await addMember(gym));
    const cashRegistration = await statementsOf(async () => register(gym, 'cash'));
    const laterRegistration = await statementsOf(async () => register(gym, 'later'));
    expect(laterRegistration).toBeLessThan(cashRegistration);
    const recorded = await statementsOf(async () =>
      send(gym, gym.owner, '/memberships/record', recording(gym, members[0], 'later')).expect(201));
    const collected = await statementsOf(async () =>
      send(gym, gym.owner, '/memberships/record', recording(gym, members[1], 'cash')).expect(201));
    const settled = await statementsOf(async () =>
      send(gym, gym.owner, `/memberships/${old}/settlement`, { price: '200.00', payment: 'later' }).expect(201));
    const { membershipId } = await register(gym, 'later');
    const cancelled = await statementsOf(async () => cancel(gym, membershipId).expect(200));
    expect(recorded).toBeLessThanOrEqual(11);
    expect(collected).toBeLessThanOrEqual(13);
    expect(settled).toBeLessThanOrEqual(9);
    expect(cancelled).toBeLessThanOrEqual(7);

    const [plain, confirmed] = [await register(gym, 'later'), await register(gym, 'later')];
    const { version } = await periodQuoteOf(gym, confirmed.periodId);
    const withoutVersion = await statementsOf(async () => collect(gym, plain.periodId).expect(201));
    const withVersion = await statementsOf(async () => send(gym, gym.owner, '/payments',
      { periodId: confirmed.periodId, amountMinor: '20000', quoteVersion: version }).expect(201));
    expect(withVersion).toBe(withoutVersion);
    const period = await register(gym, 'later');
    expect(await statementsOf(async () => read(gym, `/membership-periods/${period.periodId}/checkout`)))
      .toBe(await statementsOf(async () => read(gym, `/membership-periods/${period.periodId}`)));
  });
});

describe('the migration on a gym that already works', () => {
  let harness: CustomerPostgresHarness;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'cluster', throughVersion: PREVIOUS_VERSION });
  }, 180_000);

  afterAll(async () => harness?.close());

  it('keeps every state and total and gives each amount its origin', async () => {
    const { admin } = harness;
    const gym = await createGym(admin);
    const agreement = async (tx: Admin, plan: 'paid' | 'free' = 'paid') => {
      const [member, membership, period] = [randomUUID(), randomUUID(), randomUUID()];
      await tx`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name)
        VALUES (${member},${gym.org},${gym.sites.casa},'Lina','Fassi')`;
      await tx`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
        VALUES (${membership},${gym.org},${gym.sites.casa},${member},${gym.plans[plan]},${DATES.startDate},${DATES.endDate})`;
      return { member, membership, period };
    };
    const amount = async (tx: Admin, ids: Awaited<ReturnType<typeof agreement>>, exempt: string | null = null) => {
      await tx`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status,exempt_reason)
        VALUES (${ids.period},${gym.org},${gym.sites.casa},${ids.member},${ids.membership},${DATES.startDate},'2027-01-01',${DATES.startDate},
          ${exempt === null ? 20000 : 0},${exempt === null ? 'expected' : 'exempt'},${exempt})`;
      return ids;
    };
    const pay = async (tx: Admin, { period }: { period: string }) => {
      const payment = randomUUID();
      await tx`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
        VALUES (${payment},${gym.org},${period},20000,now(),${gym.owner},${gym.sites.casa})`;
      await tx`INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id) VALUES (${gym.org},${period},${payment})`;
      return payment;
    };
    const atOnce = () => admin.begin(async (tx) => {
      const ids = await amount(tx as unknown as Admin, await agreement(tx as unknown as Admin));
      return { ...ids, payment: await pay(tx as unknown as Admin, ids) };
    });

    const collected = await atOnce();
    const reversed = await atOnce();
    await admin`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason)
      VALUES (${gym.org},${reversed.payment},${gym.owner},'Erreur')`;
    const paidLater = await amount(admin, await agreement(admin));
    await pay(admin, paidLater);
    const unpaid = await amount(admin, await agreement(admin));
    const free = await amount(admin, await agreement(admin, 'free'), 'Free plan');
    await agreement(admin);

    const recorded = async () => {
      const rows = async (table: string) => (await admin<{ row: unknown }[]>`
        SELECT to_jsonb(entry) - ARRAY['origin','cancelled_at','cancelled_by_auth_user_id','cancel_reason'] AS row
        FROM ${admin(`app.${table}`)} AS entry WHERE organization_id = ${gym.org} ORDER BY to_jsonb(entry)::text`).map(({ row }) => row);
      return {
        memberships: await rows('memberships'), periods: await rows('membership_periods'), payments: await rows('payments'),
        settlements: await rows('period_settlements'), reversals: await rows('payment_reversals'),
      };
    };
    const before = await recorded();
    expect({ periods: before.periods.length, settlements: before.settlements.length }).toEqual({ periods: 5, settlements: 2 });

    await applyCustomerMigrations(admin, { afterVersion: PREVIOUS_VERSION, throughVersion: UNPAID_VERSION });

    const after = await recorded();
    expect(new Set(after.periods.map((row) => JSON.stringify(row)))).toEqual(new Set(before.periods.map((row) => JSON.stringify(row))));
    expect({ ...after, periods: [] }).toEqual({ ...before, periods: [] });
    const origins = Object.fromEntries((await admin<{ id: string; origin: string }[]>`SELECT id, origin
      FROM app.membership_periods WHERE organization_id = ${gym.org}`).map(({ id, origin }) => [id, origin]));
    expect(origins).toEqual({
      [collected.period]: 'collected', [reversed.period]: 'collected', [paidLater.period]: 'unpaid',
      [unpaid.period]: 'unpaid', [free.period]: 'free',
    });
    await expect(admin`UPDATE app.membership_periods SET price_minor = 1 WHERE id = ${unpaid.period}`).rejects.toMatchObject({ code: '23514' });
  });
});
