import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import type { DatabaseService } from '../src/database/database.service.js';
import { GymHistoryService } from '../src/gym-history/gym-history.service.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { expectDatabaseCode, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { buildRbacTestApp, memberApi } from './support/member-rbac-support.js';

const DATES = { startDate: '2026-12-01', endDate: '2026-12-31' };
const NEXT_DATES = { startDate: '2027-01-01', endDate: '2027-01-31' };
const REASON = 'Geste commercial';
const LOWER = { price: '250.00', reason: REASON };
const CASHIER = ['members.read', 'members.create', 'plans.read', 'memberships.read', 'memberships.create', 'periods.read',
  'periods.generate', 'payments.read', 'payments.collect'];

type Admin = CustomerPostgresHarness['admin'];

async function createGym(admin: Admin) {
  const gym = {
    org: randomUUID(), owner: randomUUID(), manager: randomUUID(), cashier: randomUUID(), senior: randomUUID(),
    casa: randomUUID(), rabat: randomUUID(), plan: randomUUID(), free: randomUUID(), seniorRole: randomUUID(),
  };
  const cashierRole = randomUUID();
  const staff = { manager: randomUUID(), cashier: randomUUID(), senior: randomUUID() };
  await admin`INSERT INTO auth.users(id) VALUES (${gym.owner}), (${gym.manager}), (${gym.cashier}), (${gym.senior})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${gym.org},'Price gym',${`price-${gym.org}`},'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${gym.casa},${gym.org},'Casa'), (${gym.rabat},${gym.org},'Rabat')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES
    (${gym.plan},${gym.org},'Mensuel',1,300), (${gym.free},${gym.org},'Offert',1,0)`;
  await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES
    (${cashierRole},${gym.org},'Caisse',1), (${gym.seniorRole},${gym.org},'Caisse principale',1)`;
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key)
    SELECT ${cashierRole}::uuid, unnest(${CASHIER}::text[])
    UNION ALL SELECT ${gym.seniorRole}::uuid, unnest(${[...CASHIER, 'payments.price.change']}::text[])`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,custom_role_id,display_name) VALUES
    (${randomUUID()},${gym.org},${gym.owner},'owner',NULL,'Karim'),
    (${staff.manager},${gym.org},${gym.manager},'manager',NULL,'Fatima'),
    (${staff.cashier},${gym.org},${gym.cashier},NULL,${cashierRole},'Hamza'),
    (${staff.senior},${gym.org},${gym.senior},NULL,${gym.seniorRole},'Nadia')`;
  await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES
    (${gym.org},${staff.manager},${gym.casa}), (${gym.org},${staff.cashier},${gym.casa}), (${gym.org},${staff.senior},${gym.casa})`;
  return gym;
}
type Gym = Awaited<ReturnType<typeof createGym>>;
type Options = { user?: string; key?: string };

describe('membership price changes on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: Admin;
  let database: DatabaseService;
  let app: INestApplication;
  const rollout = rbacRolloutFromList('*');

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template' });
    admin = harness.admin;
    database = harness.database;
    app = await buildRbacTestApp({ database, rollout, verifyJwt: async (token: string) => ({ id: token }) });
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  const send = (gym: Gym, path: string, body: object, { user = gym.owner, key = randomUUID() }: Options = {}) =>
    memberApi(app, user, gym.org).post(path).set('Idempotency-Key', key).send(body);
  const read = async (gym: Gym, path: string) => (await memberApi(app, gym.owner, gym.org).get(path).expect(200)).body;
  const registration = (gym: Gym, changes: object = {}) => ({
    siteId: gym.casa, firstName: 'Salma', lastName: 'Idrissi', planId: gym.plan, price: '300.00', payment: 'cash', ...DATES, ...changes,
  });
  const register = async (gym: Gym, changes: object = {}, options?: Options) => {
    const { body } = await send(gym, '/members/register-and-collect', registration(gym, changes), options).expect(201);
    return {
      memberId: String(body.member.id), membershipId: String(body.membership.id), periodId: String(body.periodId), receipt: body.receipt,
    };
  };
  const oldMembership = async (gym: Gym) => {
    const [memberId, membershipId] = [randomUUID(), randomUUID()];
    await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name)
      VALUES (${memberId},${gym.org},${gym.casa},'Lina','Fassi')`;
    await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES (${membershipId},${gym.org},${gym.casa},${memberId},${gym.plan},${DATES.startDate},${DATES.endDate})`;
    return { memberId, membershipId };
  };
  const payments = (gym: Gym) => admin`SELECT payment.id, payment.amount_minor::text AS amount, payment.original_price_minor::text AS original,
      payment.changed_price_minor::text AS changed, payment.price_change_reason AS reason, period.price_minor::text AS owed,
      EXISTS (SELECT 1 FROM app.period_settlements s WHERE s.payment_id = payment.id) AS settled,
      (SELECT json_agg(json_build_array(line.kind, line.label, line.amount_minor) ORDER BY line.position)
        FROM app.payment_lines line WHERE line.payment_id = payment.id) AS lines
    FROM app.payments payment JOIN app.membership_periods period ON period.id = payment.membership_period_id
    WHERE payment.organization_id = ${gym.org} ORDER BY payment.recorded_at`;
  const history = async (gym: Gym) => (await new GymHistoryService(new CredentialGateService(database))
    .list({ id: gym.owner }, () => ({ organizationId: gym.org, query: { limit: 25, category: 'payment' } })))
    .items.filter(({ action }) => action === 'payment.price_changed');
  const toCollect = async (gym: Gym) => (await new MembershipDeadlinesService(database, rollout)
    .listForRequest({ id: gym.owner }, () => ({ organizationId: gym.org, filters: { view: 'overdue' }, page: { limit: 25, offset: 0 } })))
    .items.map(({ periodId }) => periodId);
  const lowered = {
    amount: '25000', original: '30000', changed: '25000', reason: REASON, owed: '30000', settled: true,
    lines: [['membership', 'Mensuel', 30000], ['discount', 'Réduction', -5000]],
  };

  it('AC2 and AC4 lower one registration, keep 300, 250, the person and the reason, and renew at 300', async () => {
    const gym = await createGym(admin);
    const { memberId, membershipId, receipt } = await register(gym, { priceChange: LOWER }, { user: gym.senior });
    expect(receipt).toMatchObject({ amountMinor: '25000', priceChange: { originalMinor: '30000', finalMinor: '25000' } });
    expect(await payments(gym)).toMatchObject([lowered]);
    expect(await history(gym)).toMatchObject([{
      category: 'payment', siteId: gym.casa, actor: { authUserId: gym.senior }, member: { id: memberId },
      target: { type: 'payment', id: receipt.paymentId }, membershipId, amountMinor: '25000', reason: REASON,
      changes: [{ field: 'price', from: '300.00', to: '250.00' }],
    }]);

    const options = await read(gym, `/membership-deadlines/${membershipId}/renewal`);
    expect(options.plans.find(({ id }: { id: string }) => id === gym.plan).price).toBe('300.00');
    const { body } = await send(gym, `/membership-deadlines/${membershipId}/renewal`,
      { planId: gym.plan, price: '300.00', payment: 'cash', ...NEXT_DATES }).expect(201);
    expect(body.receipt.amountMinor).toBe('30000');
    expect(body.receipt).not.toHaveProperty('priceChange');
    expect(await history(gym)).toHaveLength(1);
  });

  it('AC8 raises a renewal and shows both prices on every receipt', async () => {
    const gym = await createGym(admin);
    const { membershipId } = await register(gym);
    const { body } = await send(gym, `/membership-deadlines/${membershipId}/renewal`, {
      planId: gym.plan, price: '300.00', payment: 'cash', ...NEXT_DATES, priceChange: { price: '350.00', reason: 'Vestiaire' },
    }).expect(201);
    const priceChange = { originalMinor: '30000', finalMinor: '35000' };
    expect(body.receipt).toMatchObject({ amountMinor: '35000', priceChange });
    expect((await payments(gym))[1]).toMatchObject({
      amount: '35000', settled: true, lines: [['membership', 'Mensuel', 30000], ['supplement', 'Supplément', 5000]],
    });
    expect(await read(gym, `/payments/${body.receipt.paymentId}`)).toMatchObject({ amountMinor: '35000', priceChange });
    expect((await read(gym, `/membership-periods/${body.periodId}/checkout`)).receipt).toMatchObject({ amountMinor: '35000', priceChange });
  });

  it('changes the price of a new membership and of the settlement of an old one', async () => {
    const gym = await createGym(admin);
    const recorded = await oldMembership(gym);
    const created = await send(gym, '/memberships/record', {
      memberId: recorded.memberId, siteId: gym.casa, planId: gym.plan, price: '300.00', payment: 'cash', ...NEXT_DATES, priceChange: LOWER,
    }).expect(201);
    expect(created.body.receipt).toMatchObject({ amountMinor: '25000', priceChange: { originalMinor: '30000' } });

    const settled = await send(gym, `/memberships/${recorded.membershipId}/settlement`, { price: '300.00', payment: 'cash', priceChange: LOWER }).expect(201);
    expect(settled.body.receipt).toMatchObject({ amountMinor: '25000', priceChange: { originalMinor: '30000' } });
    expect(await payments(gym)).toMatchObject([lowered, lowered]);
    expect(await history(gym)).toHaveLength(2);
  });

  it('AC10 collects an unpaid amount at a lower price and leaves nothing to collect', async () => {
    const gym = await createGym(admin);
    const { memberId, periodId } = await register(gym, { payment: 'later' });
    expect(await toCollect(gym)).toEqual([periodId]);
    const { body } = await send(gym, '/payments',
      { periodId, amountMinor: '30000', priceChange: { price: '150.00', reason: REASON } }, { user: gym.senior }).expect(201);
    expect(body).toMatchObject({
      amountMinor: '15000', periodState: 'paid', priceChange: { originalMinor: '30000', finalMinor: '15000' },
    });
    expect(await toCollect(gym)).toEqual([]);
    expect(await history(gym)).toMatchObject([{
      actor: { authUserId: gym.senior }, member: { id: memberId }, reason: REASON,
      changes: [{ field: 'price', from: '300.00', to: '150.00' }],
    }]);

    await send(gym, `/payments/${body.id}/reversals`, { reason: 'Erreur' }).expect(201);
    expect(await toCollect(gym)).toEqual([periodId]);
    const again = await send(gym, '/payments', { periodId, amountMinor: '30000' }).expect(201);
    expect(again.body.amountMinor).toBe('30000');
    expect(again.body).not.toHaveProperty('priceChange');
  });

  it.each([
    { final: '250.00', held: '25000', movements: [25000, 5000], cashReturn: { status: 'none', dueMinor: '0' } },
    { final: '350.00', held: '35000', movements: [35000], cashReturn: { status: 'pending', dueMinor: '5000' } },
  ])('replaces a cancelled payment of $final at the normal price', async ({ final, held, movements, cashReturn }) => {
    const gym = await createGym(admin);
    const { receipt } = await register(gym, { priceChange: { price: final, reason: REASON } });
    await send(gym, `/payments/${receipt.paymentId}/reversals`, { reason: 'Erreur' }).expect(201);
    const { body } = await send(gym, `/payments/${receipt.paymentId}/replacements`,
      { planId: gym.plan, price: '300.00', heldMinor: held, ...DATES }).expect(201);
    expect(body).toMatchObject({
      payment: { amountMinor: '30000', periodState: 'paid' },
      replaced: { amountMinor: held, priceChange: { originalMinor: '30000', finalMinor: held }, cashReturn },
    });
    expect(body.payment).not.toHaveProperty('priceChange');
    const cash = await admin`SELECT amount_minor::int AS amount FROM app.cash_movements WHERE organization_id = ${gym.org} ORDER BY recorded_at`;
    expect(cash.map(({ amount }) => amount)).toEqual(movements);
  });

  it('AC3 and AC7 refuse a missing reason and a price that is not above 0, without saving anything', async () => {
    const gym = await createGym(admin);
    const key = randomUUID();
    const refused = async (priceChange: unknown, code: string, changes: object = {}) => {
      const { body } = await send(gym, '/members/register-and-collect', registration(gym, { priceChange, ...changes }), { key }).expect(400);
      expect(body.code).toBe(code);
    };
    for (const price of ['0.00', '-50.00', '300.00', '250', 250]) await refused({ price, reason: REASON }, 'PRICE_CHANGE_INVALID');
    for (const reason of [undefined, '', '   ']) await refused({ price: '250.00', reason }, 'PRICE_CHANGE_REASON_REQUIRED');
    await refused({ price: '250.00', reason: 'x'.repeat(501) }, 'VALIDATION_ERROR');
    await refused({ ...LOWER, person: gym.manager }, 'VALIDATION_ERROR');
    await refused(LOWER, 'VALIDATION_ERROR', { payment: 'later' });
    await refused(LOWER, 'VALIDATION_ERROR', { planId: gym.free, price: '0.00' });
    expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(0);
    await register(gym, { priceChange: LOWER }, { key });
  });

  it('AC1 and AC12 refuse staff without the permission, another gym and a site that is not theirs', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    const { membershipId, periodId } = await register(gym, { payment: 'later' });
    const old = await oldMembership(gym);
    const requests: [string, object][] = [
      ['/members/register-and-collect', registration(gym)],
      ['/memberships/record', {
        memberId: old.memberId, siteId: gym.casa, planId: gym.plan, price: '300.00', payment: 'cash', ...NEXT_DATES,
      }],
      [`/memberships/${old.membershipId}/settlement`, { price: '300.00', payment: 'cash' }],
      [`/membership-deadlines/${membershipId}/renewal`, { planId: gym.plan, price: '300.00', payment: 'cash', ...NEXT_DATES }],
      ['/payments', { periodId, amountMinor: '30000' }],
    ];
    for (const user of [gym.cashier, gym.manager, other.owner, other.senior]) {
      for (const [path, body] of requests) await send(gym, path, { ...body, priceChange: LOWER }, { user }).expect(403);
    }
    await send(gym, '/members/register-and-collect', registration(gym, { siteId: gym.rabat, priceChange: LOWER }), { user: gym.senior }).expect(403);
    const rabat = await register(gym, { siteId: gym.rabat, payment: 'later' });
    await send(gym, '/payments', { periodId: rabat.periodId, amountMinor: '30000', priceChange: LOWER }, { user: gym.senior }).expect(404);
    expect(await payments(gym)).toHaveLength(0);

    await admin`DELETE FROM app.staff_role_permissions WHERE staff_role_id = ${gym.seniorRole} AND permission_key = 'payments.price.change'`;
    await send(gym, '/payments', { periodId, amountMinor: '30000', priceChange: LOWER }, { user: gym.senior }).expect(403);
    await send(gym, '/payments', { periodId, amountMinor: '30000' }, { user: gym.senior }).expect(201);
  });

  it('answers a retry with the first payment and refuses another price for the same key', async () => {
    const gym = await createGym(admin);
    const key = randomUUID();
    const first = await register(gym, { priceChange: LOWER }, { key });
    expect((await register(gym, { priceChange: LOWER }, { key })).receipt).toEqual(first.receipt);
    for (const changes of [{}, { priceChange: { ...LOWER, price: '200.00' } }, { priceChange: { ...LOWER, reason: 'Autre' } }]) {
      await send(gym, '/members/register-and-collect', registration(gym, changes), { key }).expect(409);
    }
    expect(await payments(gym)).toHaveLength(1);
    expect(await history(gym)).toHaveLength(1);
  });

  it('AC5 and AC7 refuse a wrong change inside the database', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    const { periodId } = await register(gym, { payment: 'later' });
    const direct = async (user: string, changes: { original?: number; final?: number; reason?: string | null; org?: string; site?: string } = {}) => {
      const { original = 30000, final = 25000, reason = REASON, org = gym.org, site = gym.casa } = changes;
      const [row] = await database.withIdentityWrite(user, (tx) => tx.execute<{ state: string }>(sql`
        SELECT private.record_changed_price_payment(${org}::uuid, ${randomUUID()}::uuid, ${periodId}::uuid, ${site}::uuid,
          ${original}::bigint, ${final}::bigint, ${reason}::text) AS state`));
      return row?.state;
    };
    for (const user of [gym.cashier, gym.manager, other.owner, other.senior]) expect(await direct(user)).toBe('denied');
    expect(await direct(other.owner, { org: other.org, site: other.casa })).toBe('denied');
    expect(await direct(gym.senior, { site: gym.rabat })).toBe('denied');
    for (const wrong of [{ final: 0 }, { final: -1 }, { final: 30000 }, { original: 29000 }, { reason: '  ' }, { reason: null }, { reason: 'x'.repeat(501) }]) {
      expect(await direct(gym.owner, wrong)).toBe('conflict');
    }

    const failure = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => error);
    expectDatabaseCode(await failure(database.withIdentityWrite(gym.owner, (tx) => tx.execute(sql`INSERT INTO app.payments
      (organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id,original_price_minor,changed_price_minor,price_change_reason)
      VALUES (${gym.org}::uuid,${periodId}::uuid,25000,now(),${gym.owner}::uuid,${gym.casa}::uuid,30000,25000,${REASON})`))), '42501');

    const insert = (amount: number, change: readonly [number | null, number | null, string | null], lines: readonly [string, number][]) =>
      failure(admin.begin(async (tx) => {
        const id = randomUUID();
        await tx`INSERT INTO app.payments(id,organization_id,membership_period_id,line_count,amount_minor,received_at,recorded_by_auth_user_id,
            collected_site_id,original_price_minor,changed_price_minor,price_change_reason)
          VALUES (${id},${gym.org},${periodId},${lines.length},${amount},now(),${gym.owner},${gym.casa},${change[0]},${change[1]},${change[2]})`;
        for (const [index, [kind, minor]] of lines.entries()) {
          await tx`INSERT INTO app.payment_lines(organization_id,payment_id,position,kind,label,amount_minor,membership_period_id)
            VALUES (${gym.org},${id},${index + 1},${kind},${kind},${minor},${kind === 'membership' ? periodId : null})`;
        }
      }));
    const lines: [string, number][] = [['membership', 30000], ['discount', -5000]];
    expectDatabaseCode(await insert(25000, [30000, 25000, null], lines), '23514');
    expectDatabaseCode(await insert(25000, [30000, 25000, ' '], lines), '23514');
    expectDatabaseCode(await insert(25000, [30000, 0, REASON], lines), '23514');
    expectDatabaseCode(await insert(25000, [30000, 26000, REASON], lines), '23514');
    expectDatabaseCode(await insert(20000, [30000, 25000, REASON],
      [['membership', 30000], ['discount', -5000], ['discount', -5000]]), '23514');
    expect(await payments(gym)).toHaveLength(0);
  });

  it('AC6 gives the permission to no existing role and AC11 keeps the request without a change', async () => {
    const gym = await createGym(admin);
    const seeded = await admin`SELECT role.id FROM app.staff_roles role JOIN app.staff_role_permissions granted ON granted.staff_role_id = role.id
      WHERE granted.permission_key = 'payments.price.change' AND role.organization_id = ${gym.org}`;
    expect(seeded).toEqual([{ id: gym.seniorRole }]);
    const { receipt } = await register(gym, {}, { user: gym.cashier });
    expect(receipt).not.toHaveProperty('priceChange');
    expect(await payments(gym)).toMatchObject([{ amount: '30000', original: null, changed: null, reason: null, lines: [['membership', 'Mensuel', 30000]] }]);
    expect(await history(gym)).toEqual([]);
  });
});
