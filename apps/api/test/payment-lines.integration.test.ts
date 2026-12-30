import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import { addCalendarDays } from '../src/payments/calendar.js';
import { insuranceWindow } from '../src/insurance/insurance-window.js';
import type { DatabaseService } from '../src/database/database.service.js';
import { expectDatabaseCode, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { applyCustomerMigrations } from './support/isolated-customer-db.js';
import { buildRbacTestApp, memberApi } from './support/member-rbac-support.js';

const PREVIOUS_VERSION = '20261230023000';
const LINES_VERSION = '20261230033000';
const DATES = { startDate: '2026-12-01', endDate: '2026-12-31' };
const NEXT_DATES = { startDate: '2027-01-01', endDate: '2027-01-31' };

type Admin = CustomerPostgresHarness['admin'];
type Connection = postgres.ISql;
type Line = { kind: string; amount: number; position?: number; period?: string | null; label?: string };

async function createGym(admin: Admin) {
  const gym = {
    org: randomUUID(), owner: randomUUID(), manager: randomUUID(), casa: randomUUID(), rabat: randomUUID(),
    paid: randomUUID(), free: randomUUID(),
  };
  const managerMembership = randomUUID();
  await admin`INSERT INTO auth.users(id) VALUES (${gym.owner}), (${gym.manager})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${gym.org},'Lines gym',${`lines-${gym.org}`},'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${gym.casa},${gym.org},'Casa'), (${gym.rabat},${gym.org},'Rabat')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES
    (${gym.paid},${gym.org},'Mensuel',1,300), (${gym.free},${gym.org},'Offert',1,0)`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role) VALUES
    (${randomUUID()},${gym.org},${gym.owner},'owner'), (${managerMembership},${gym.org},${gym.manager},'manager')`;
  await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
    VALUES (${gym.org},${managerMembership},${gym.casa})`;
  return gym;
}
type Gym = Awaited<ReturnType<typeof createGym>>;

async function createPeriod(admin: Admin, gym: Gym, site: string = gym.casa) {
  const [member, membership, period] = [randomUUID(), randomUUID(), randomUUID()];
  await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name)
    VALUES (${member},${gym.org},${site},'Lina','Fassi')`;
  await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
    VALUES (${membership},${gym.org},${site},${member},${gym.paid},${DATES.startDate},${DATES.endDate})`;
  await admin`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status)
    VALUES (${period},${gym.org},${site},${member},${membership},${DATES.startDate},'2027-01-01',${DATES.startDate},30000,'expected')`;
  return { member, membership, period };
}

async function payOldWay(
  tx: Connection, gym: Gym, period: string,
  { site = gym.casa, collector = gym.owner, daysAgo = 0 }: { site?: string; collector?: string; daysAgo?: number } = {},
) {
  const payment = randomUUID();
  await tx`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id,backdate_reason)
    VALUES (${payment},${gym.org},${period},30000,now() - ${daysAgo} * interval '1 day',${collector},${site},${daysAgo > 0 ? 'Saisie tardive' : null})`;
  await tx`INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id) VALUES (${gym.org},${period},${payment})`;
  return payment;
}

async function addLines(tx: Connection, gym: Gym, payment: string, lines: readonly Line[]) {
  for (const [index, line] of lines.entries()) {
    await tx`INSERT INTO app.payment_lines(organization_id,payment_id,position,kind,label,amount_minor,membership_period_id)
      VALUES (${gym.org},${payment},${line.position ?? index + 1},${line.kind},${line.label ?? line.kind},${line.amount},${line.period ?? null})`;
  }
}

async function payWithLines(
  admin: Admin, gym: Gym, amount: number, target: { period?: string; member?: string }, lines: readonly Line[],
  { settle = false, lineCount = lines.length }: { settle?: boolean; lineCount?: number } = {},
) {
  const payment = randomUUID();
  await admin.begin(async (tx) => {
    await tx`INSERT INTO app.payments(id,organization_id,membership_period_id,customer_id,line_count,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
      VALUES (${payment},${gym.org},${target.period ?? null},${target.member ?? null},${lineCount},${amount},now(),${gym.owner},${gym.casa})`;
    await addLines(tx, gym, payment, lines);
    if (settle) {
      await tx`INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id)
        VALUES (${gym.org},${target.period ?? null},${payment})`;
    }
  });
  return payment;
}

const linesOf = (admin: Admin, payment: string) => admin`SELECT position::int AS position, kind, label,
  amount_minor::text AS amount, membership_period_id AS period FROM app.payment_lines WHERE payment_id = ${payment} ORDER BY position`;

async function paymentsAndLines(admin: Admin, gym: Gym) {
  const [row] = await admin<{ payments: number; lines: number }[]>`SELECT
    (SELECT count(*)::int FROM app.payments WHERE organization_id = ${gym.org}) AS payments,
    (SELECT count(*)::int FROM app.payment_lines WHERE organization_id = ${gym.org}) AS lines`;
  return row;
}

async function refused(work: Promise<unknown>, code: string) {
  await expect(work).rejects.toSatisfy((error: unknown) => {
    expectDatabaseCode(error, code);
    return true;
  });
}

describe('payment lines on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: Admin;
  let database: DatabaseService;
  let app: INestApplication;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template' });
    admin = harness.admin;
    database = harness.database;
    app = await buildRbacTestApp({ database, rollout: rbacRolloutFromList('*'), verifyJwt: async (token: string) => ({ id: token }) });
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  const send = (gym: Gym, path: string, body: object, key: string = randomUUID()) =>
    memberApi(app, gym.owner, gym.org).post(path).set('Idempotency-Key', key).send(body);
  const registration = (gym: Gym, payment: 'cash' | 'later', changes: object = {}) => ({
    siteId: gym.casa, firstName: 'Salma', lastName: 'Idrissi', planId: gym.paid, price: '300.00', payment, ...DATES, ...changes,
  });

  it('AC6 saves one membership line for a registration, a renewal and a late payment', async () => {
    const gym = await createGym(admin);
    const { body: registered } = await send(gym, '/members/register-and-collect', registration(gym, 'cash')).expect(201);
    const { body: renewed } = await send(gym, `/membership-deadlines/${registered.membership.id}/renewal`,
      { planId: gym.paid, price: '300.00', payment: 'cash', ...NEXT_DATES }).expect(201);
    const { body: later } = await send(gym, '/members/register-and-collect', registration(gym, 'later', { lastName: 'Alami' })).expect(201);
    expect(await paymentsAndLines(admin, gym)).toEqual({ payments: 2, lines: 2 });
    const { body: collected } = await send(gym, '/payments', { periodId: later.periodId, amountMinor: '30000' }).expect(201);

    expect(await admin`SELECT payment.membership_period_id = line.membership_period_id AS same_period, line.position::int AS position,
        line.kind, line.label, line.amount_minor::text AS amount
      FROM app.payments payment JOIN app.payment_lines line ON line.payment_id = payment.id
      WHERE payment.organization_id = ${gym.org}`)
      .toEqual(Array.from({ length: 3 }, () => ({ same_period: true, position: 1, kind: 'membership', label: 'Mensuel', amount: '30000' })));
    expect(await linesOf(admin, String(registered.receipt.paymentId))).toHaveLength(1);
    expect(await linesOf(admin, String(renewed.receipt.paymentId))).toHaveLength(1);
    expect(await linesOf(admin, String(collected.id))).toHaveLength(1);
    expect(collected).not.toHaveProperty('customerId');
    expect(collected).not.toHaveProperty('lineCount');
  });

  it('AC7 saves one payment and one set of lines for the same request', async () => {
    const gym = await createGym(admin);
    const key = randomUUID();
    const first = await send(gym, '/members/register-and-collect', registration(gym, 'cash'), key).expect(201);
    const second = await send(gym, '/members/register-and-collect', registration(gym, 'cash'), key).expect(201);
    expect(second.body.receipt.paymentId).toBe(first.body.receipt.paymentId);
    expect(await paymentsAndLines(admin, gym)).toEqual({ payments: 1, lines: 1 });
  });

  it('AC8 creates no payment and no line for a free plan', async () => {
    const gym = await createGym(admin);
    const free = { planId: gym.free, price: '0.00' };
    const { body } = await send(gym, '/members/register-and-collect', registration(gym, 'later', free)).expect(201);
    await send(gym, `/membership-deadlines/${body.membership.id}/renewal`, { ...free, payment: 'later', ...NEXT_DATES }).expect(201);
    expect(await paymentsAndLines(admin, gym)).toEqual({ payments: 0, lines: 0 });
  });

  it('AC2 refuses lines that do not make the payment', async () => {
    const gym = await createGym(admin);
    const { member, period } = await createPeriod(admin, gym);
    const membership = (amount: number, changes: Partial<Line> = {}): Line => ({ kind: 'membership', amount, period, ...changes });
    const insurance: Line = { kind: 'insurance', amount: 10000 };

    await refused(payWithLines(admin, gym, 30000, { period }, [membership(29900)]), '23514');
    await refused(payWithLines(admin, gym, 30000, { period }, [membership(30000, { position: 2 })]), '23514');
    await refused(payWithLines(admin, gym, 40000, { period }, [membership(30000), insurance], { lineCount: 3 }), '23514');
    await refused(payWithLines(admin, gym, 40000, { period }, [membership(30000), insurance], { lineCount: 1 }), '23514');
    await refused(payWithLines(admin, gym, 10000, { period }, [insurance]), '23514');
    await refused(payWithLines(admin, gym, 10000, { member }, [], { lineCount: 1 }), '23514');
    await refused(payWithLines(admin, gym, 30000, { period }, [membership(0)]), '23514');
    await refused(payWithLines(admin, gym, 30000, { period }, [membership(31000), { kind: 'discount', amount: 1000 }]), '23514');
    await refused(payWithLines(admin, gym, 30000, { period }, [membership(20000), insurance], { settle: true }), '23514');
    expect(await paymentsAndLines(admin, gym)).toEqual({ payments: 0, lines: 0 });
  });

  it('AC3 saves a payment without a period, and keeps the period price check for the membership line', async () => {
    const gym = await createGym(admin);
    const { member, period } = await createPeriod(admin, gym);
    const insurance: Line = { kind: 'insurance', amount: 10000, label: 'Assurance' };

    const alone = await payWithLines(admin, gym, 10000, { member }, [insurance]);
    expect(await linesOf(admin, alone)).toEqual([{ position: 1, kind: 'insurance', label: 'Assurance', amount: '10000', period: null }]);
    await admin`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason)
      VALUES (${gym.org},${alone},${gym.owner},'Erreur')`;

    const mixed = await payWithLines(admin, gym, 40000, { period },
      [{ kind: 'membership', amount: 30000, period }, insurance], { settle: true });
    await admin`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason)
      VALUES (${gym.org},${mixed},${gym.owner},'Erreur')`;
    expect(await admin`SELECT 1 FROM app.period_settlements WHERE organization_id = ${gym.org}`).toHaveLength(0);
    expect(await linesOf(admin, mixed)).toHaveLength(2);

    const unsettled = await payOldWay(admin, gym, period);
    await admin`DELETE FROM app.period_settlements WHERE payment_id = ${unsettled}`;
    await refused(admin`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason)
      VALUES (${gym.org},${unsettled},${gym.owner},'Erreur')`, '23514');
  });

  it('keeps paid insurance dates independent from membership, denies overlap and removes only a cancelled payment', async () => {
    const gym = await createGym(admin);
    const other = await createGym(admin);
    const { member } = await createPeriod(admin, gym);
    const [clock] = await admin<{ today: string }[]>`SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date::text AS today`;
    if (!clock) throw new Error('Missing calendar day');
    const paidOn = addCalendarDays(clock.today, -10);
    const line: Line = { kind: 'insurance', amount: 10000 };
    const pay = () => payWithLines(admin, gym, 10000, { member }, [line]);
    const insert = (payment: string, dates: { startsOn: string; endsOn: string | null }, priceMinor = 10000, customerId = member, kind = 'yearly') => admin`
      INSERT INTO app.member_insurance_periods(organization_id, customer_id, payment_id, payment_position, kind, price_minor, starts_on, ends_on)
      VALUES (${gym.org}, ${customerId}, ${payment}, 1, ${kind}, ${priceMinor}, ${dates.startsOn}, ${dates.endsOn})`;
    const profile = (user = gym.owner) => memberApi(app, user, gym.org).get(`/members/${member}?include=profile`);
    const untouched = (await profile().expect(200)).body;
    expect(untouched).not.toHaveProperty('insuranceSummary');
    expect(untouched).not.toHaveProperty('insuranceHistory');
    const searched = await memberApi(app, gym.owner, gym.org).get('/members?include=search&q=Lina&limit=10&offset=0').expect(200);
    expect(searched.body.items).toHaveLength(1);
    expect(searched.body.items[0]).not.toHaveProperty('insuranceSummary');
    const first = await pay();
    const firstDates = insuranceWindow('yearly', { paidOn, membershipStartsOn: null });
    await refused(insert(first, firstDates, 9999), '23514');
    await refused(insert(first, firstDates, 10000, (await createPeriod(admin, gym)).member), '23514');
    await insert(first, firstDates);
    const second = await pay();
    await refused(insert(second, firstDates), '23P01');
    const secondDates = insuranceWindow('yearly', { paidOn: clock.today, membershipStartsOn: null, latestEndsOn: firstDates.endsOn });
    await insert(second, secondDates);
    expect((await profile().expect(200)).body.insuranceSummary).toEqual({ status: 'paid', endsOn: firstDates.endsOn, nextStartsOn: secondDates.startsOn });
    const history = (await profile().expect(200)).body.insuranceHistory;
    expect(history.items).toMatchObject([
      { paymentId: second, startsOn: secondDates.startsOn, endsOn: secondDates.endsOn, priceMinor: '10000', cancelled: false },
      { paymentId: first, startsOn: firstDates.startsOn, endsOn: firstDates.endsOn, priceMinor: '10000', cancelled: false },
    ]);
    await profile(other.owner).expect(403);
    const manager = await profile(gym.manager).expect(200);
    expect(manager.body.insuranceSummary).toEqual({ status: 'paid', endsOn: firstDates.endsOn, nextStartsOn: secondDates.startsOn });
    expect(manager.body.insuranceHistory.items).toMatchObject([{ paymentId: null, priceMinor: null }, { paymentId: null, priceMinor: null }]);
    await admin`UPDATE app.customers SET site_id = ${gym.rabat} WHERE organization_id = ${gym.org} AND id = ${member}`;
    await profile(gym.manager).expect(404);
    expect(await harness.database.withIdentity(gym.manager, (tx) => tx.execute(sql`SELECT id FROM app.member_insurance_periods WHERE organization_id = ${gym.org} AND customer_id = ${member}`))).toHaveLength(0);
    await refused(harness.database.withIdentityWrite(gym.owner, (tx) => tx.execute(sql`UPDATE app.member_insurance_periods SET price_minor = 1 WHERE payment_id = ${first}`)), '42501');
    expect((await profile().expect(200)).body.insuranceSummary).toEqual({ status: 'paid', endsOn: firstDates.endsOn, nextStartsOn: secondDates.startsOn });
    await admin`UPDATE app.customers SET archived_at = now() WHERE id = ${member}`;
    expect((await profile().expect(200)).body.insuranceSummary).toEqual({ status: 'paid', endsOn: firstDates.endsOn, nextStartsOn: secondDates.startsOn });
    await admin`UPDATE app.customers SET archived_at = NULL WHERE id = ${member}`;
    await admin`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason)
      VALUES (${gym.org},${first},${gym.owner},'Erreur')`;
    const cancelled = await profile().expect(200);
    expect(cancelled.body.insuranceSummary).toEqual({ status: 'unpaid', endsOn: null, nextStartsOn: secondDates.startsOn });
    expect(cancelled.body.insuranceHistory.items).toMatchObject([
      { paymentId: second, startsOn: secondDates.startsOn, endsOn: secondDates.endsOn, cancelled: false },
      { paymentId: first, startsOn: firstDates.startsOn, endsOn: firstDates.endsOn, cancelled: true },
    ]);
    const search = await memberApi(app, gym.owner, gym.org).get('/members?include=search&q=Lina&limit=10&offset=0').expect(200);
    expect(search.body.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: member, insuranceSummary: { status: 'unpaid', endsOn: null, nextStartsOn: secondDates.startsOn } })]));
  });

  it('calculates lifetime and expired status independently of member archival', async () => {
    const gym = await createGym(admin);
    const lifetime = await createPeriod(admin, gym);
    const expired = await createPeriod(admin, gym);
    const [clock] = await admin<{ today: string }[]>`SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date::text AS today`;
    if (!clock) throw new Error('Missing calendar day');
    for (const [member, kind] of [[lifetime.member, 'once'], [expired.member, 'yearly']] as const) {
      const payment = await payWithLines(admin, gym, 10000, { member }, [{ kind: 'insurance', amount: 10000 }]);
      const startsOn = addCalendarDays(clock.today, -800);
      const dates = insuranceWindow(kind, { paidOn: startsOn, membershipStartsOn: null });
      await admin`INSERT INTO app.member_insurance_periods(organization_id, customer_id, payment_id, payment_position, kind, price_minor, starts_on, ends_on)
        VALUES (${gym.org}, ${member}, ${payment}, 1, ${kind}, 10000, ${dates.startsOn}, ${dates.endsOn})`;
    }
    await admin`UPDATE app.customers SET archived_at = now() WHERE id = ${lifetime.member}`;
    const read = (member: string) => memberApi(app, gym.owner, gym.org).get(`/members/${member}?include=profile`).expect(200);
    expect((await read(lifetime.member)).body.insuranceSummary).toEqual({ status: 'lifetime', endsOn: null, nextStartsOn: null });
    expect((await read(expired.member)).body.insuranceSummary).toMatchObject({ status: 'expired' });
    await admin`UPDATE app.customers SET archived_at = NULL WHERE id = ${lifetime.member}`;
    expect((await read(lifetime.member)).body.insuranceSummary).toEqual({ status: 'lifetime', endsOn: null, nextStartsOn: null });
  });

  it('reads the insurance history 20 rows at a time and never from another member', async () => {
    const gym = await createGym(admin);
    const { member } = await createPeriod(admin, gym);
    const neighbour = await createPeriod(admin, gym);
    const insure = async (customer: string, startsOn: string) => {
      const payment = await payWithLines(admin, gym, 10000, { member: customer }, [{ kind: 'insurance', amount: 10000 }]);
      await admin`INSERT INTO app.member_insurance_periods(organization_id, customer_id, payment_id, payment_position, kind, price_minor, starts_on, ends_on)
        VALUES (${gym.org}, ${customer}, ${payment}, 1, 'yearly', 10000, ${startsOn}, ${addCalendarDays(startsOn, 364)})`;
      await admin`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason)
        VALUES (${gym.org},${payment},${gym.owner},'Erreur')`;
    };
    for (let day = 0; day < 21; day += 1) await insure(member, addCalendarDays('2026-01-01', day));
    await insure(neighbour.member, '2026-02-01');
    const read = (customer: string, query: string) => memberApi(app, gym.owner, gym.org).get(`/members/${customer}?${query}`);
    const first = (await read(member, 'include=profile').expect(200)).body.insuranceHistory;
    expect(first.items).toHaveLength(20);
    expect(first.items[0].startsOn).toBe('2026-01-21');
    expect(first.nextAfterId).toBe(first.items[19].id);
    const second = (await read(member, `include=profile&insuranceAfterId=${first.nextAfterId}`).expect(200)).body.insuranceHistory;
    expect(second.items).toMatchObject([{ startsOn: '2026-01-01', cancelled: true }]);
    expect(second.nextAfterId).toBeNull();
    const foreign = (await read(neighbour.member, 'include=profile').expect(200)).body.insuranceHistory.items[0].id;
    expect((await read(member, `include=profile&insuranceAfterId=${foreign}`).expect(200)).body.insuranceHistory)
      .toEqual({ items: [], nextAfterId: null });
    await read(member, `insuranceAfterId=${first.nextAfterId}`).expect(400);
  });

  it('AC4 ties a membership line to the period of its own payment', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    const mine = await createPeriod(admin, gym);
    const neighbour = await createPeriod(admin, gym);
    const foreign = await createPeriod(admin, other);

    for (const period of [neighbour.period, foreign.period]) {
      await refused(payWithLines(admin, gym, 30000, { period: mine.period }, [{ kind: 'membership', amount: 30000, period }]), '23503');
    }
    await refused(payWithLines(admin, gym, 30000, { period: mine.period }, [{ kind: 'membership', amount: 30000 }]), '23514');
    await refused(payWithLines(admin, gym, 30000, mine, [{ kind: 'membership', amount: 30000, period: mine.period }]), '23514');
    await refused(payWithLines(admin, gym, 10000, {}, [{ kind: 'insurance', amount: 10000 }]), '23514');
    await refused(payWithLines(admin, gym, 10000, { member: foreign.member }, [{ kind: 'insurance', amount: 10000 }]), '23503');
    expect(await paymentsAndLines(admin, gym)).toEqual({ payments: 0, lines: 0 });
  });

  it('AC5 never changes, removes or adds a line after the payment', async () => {
    const gym = await createGym(admin);
    const { period } = await createPeriod(admin, gym);
    const payment = await admin.begin((tx) => payOldWay(tx, gym, period));
    const before = await linesOf(admin, payment);
    expect(before).toHaveLength(1);

    await refused(admin`UPDATE app.payment_lines SET label = 'Autre' WHERE payment_id = ${payment}`, '55000');
    await refused(admin`DELETE FROM app.payment_lines WHERE payment_id = ${payment}`, '55000');
    await refused(admin.begin((tx) => addLines(tx, gym, payment, [
      { kind: 'fee', amount: 10000, position: 2 }, { kind: 'discount', amount: -10000, position: 3 },
    ])), '23514');
    expect(await linesOf(admin, payment)).toEqual(before);
  });

  it('AC11 shows the lines to the current owner only and lets nobody write them', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    const { member, period } = await createPeriod(admin, gym);
    const payment = await payOldWay(admin, gym, period);
    const read = (user: string) => database.withIdentity(user, (tx) =>
      tx.execute(sql`SELECT id FROM app.payment_lines WHERE organization_id = ${gym.org}::uuid`));
    expect(await read(gym.owner)).toHaveLength(1);
    for (const user of [gym.manager, other.owner]) expect(await read(user)).toHaveLength(0);

    const writes = [
      sql`INSERT INTO app.payment_lines(organization_id,payment_id,position,kind,label,amount_minor)
        VALUES (${gym.org}::uuid,${payment}::uuid,2,'fee','Frais',100)`,
      sql`UPDATE app.payment_lines SET label = 'Autre' WHERE payment_id = ${payment}::uuid`,
      sql`DELETE FROM app.payment_lines WHERE payment_id = ${payment}::uuid`,
      sql`INSERT INTO app.payments(organization_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
        VALUES (${gym.org}::uuid,10000,now(),${gym.owner}::uuid,${gym.casa}::uuid)`,
      sql`INSERT INTO app.payments(organization_id,customer_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
        VALUES (${gym.org}::uuid,${member}::uuid,10000,now(),${gym.owner}::uuid,${gym.casa}::uuid)`,
      sql`SELECT private.check_payment_lines()`,
    ];
    for (const statement of writes) {
      await refused(database.withIdentityWrite(gym.owner, (tx) => tx.execute(statement)), '42501');
    }
    expect(await paymentsAndLines(admin, gym)).toEqual({ payments: 1, lines: 1 });

    await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE organization_id = ${gym.org} AND auth_user_id = ${gym.owner}`;
    expect(await read(gym.owner)).toHaveLength(0);
  });
});

describe('the migration on a gym that already collects', () => {
  let harness: CustomerPostgresHarness;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'cluster', throughVersion: PREVIOUS_VERSION });
  }, 180_000);

  afterAll(async () => harness?.close());

  it('AC1 gives each payment one line and changes no total', async () => {
    const { admin } = harness;
    const gym = await createGym(admin);
    const payments = [
      await payOldWay(admin, gym, (await createPeriod(admin, gym)).period),
      await payOldWay(admin, gym, (await createPeriod(admin, gym)).period, { collector: gym.manager }),
      await payOldWay(admin, gym, (await createPeriod(admin, gym, gym.rabat)).period, { site: gym.rabat, daysAgo: 3 }),
      await payOldWay(admin, gym, (await createPeriod(admin, gym)).period, { daysAgo: 40 }),
    ];
    const cancelledPeriod = await createPeriod(admin, gym);
    const cancelled = await payOldWay(admin, gym, cancelledPeriod.period, { daysAgo: 1 });
    await admin`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason)
      VALUES (${gym.org},${cancelled},${gym.owner},'Erreur')`;
    payments.push(cancelled, await payOldWay(admin, gym, cancelledPeriod.period));

    const totals = async () => ({
      payments: await admin`SELECT to_jsonb(payment) - ARRAY['customer_id','line_count'] AS row
        FROM app.payments payment WHERE organization_id = ${gym.org} ORDER BY id`,
      settlements: await admin`SELECT * FROM app.period_settlements WHERE organization_id = ${gym.org} ORDER BY id`,
      caisse: await admin`SELECT to_jsonb(daily) AS row FROM app.dashboard_cash_daily daily
        WHERE organization_id = ${gym.org} ORDER BY to_jsonb(daily)::text`,
      groups: await admin`SELECT (payment.received_at AT TIME ZONE site.timezone)::date::text AS day, payment.collected_site_id AS site,
          payment.recorded_by_auth_user_id AS collector, count(*)::int AS count, sum(payment.amount_minor)::text AS gross,
          coalesce(sum(payment.amount_minor) FILTER (WHERE reversal.payment_id IS NULL), 0)::text AS net
        FROM app.payments payment
        JOIN app.sites site ON site.id = payment.collected_site_id
        LEFT JOIN app.payment_reversals reversal ON reversal.payment_id = payment.id
        WHERE payment.organization_id = ${gym.org} GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
    });
    const before = await totals();
    expect(before.payments).toHaveLength(6);
    expect(before.groups).toHaveLength(5);

    await applyCustomerMigrations(admin, { afterVersion: PREVIOUS_VERSION, throughVersion: LINES_VERSION });

    expect(await totals()).toEqual(before);
    for (const payment of payments) {
      expect(await linesOf(admin, payment)).toMatchObject([{ position: 1, kind: 'membership', label: 'Mensuel', amount: '30000' }]);
    }
    expect(await admin`SELECT 1 FROM app.payment_lines line JOIN app.payments payment ON payment.id = line.payment_id
      WHERE line.membership_period_id <> payment.membership_period_id OR line.amount_minor <> payment.amount_minor`).toHaveLength(0);
    const next = await payOldWay(admin, gym, (await createPeriod(admin, gym)).period);
    expect(await linesOf(admin, next)).toHaveLength(1);
  });
});
