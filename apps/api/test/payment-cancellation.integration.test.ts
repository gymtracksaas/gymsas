import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import type { DatabaseService } from '../src/database/database.service.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { expectDatabaseCode, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { applyCustomerMigrations } from './support/isolated-customer-db.js';
import { buildRbacTestApp, memberApi } from './support/member-rbac-support.js';

const PREVIOUS_VERSION = '20261230033000';
const MOVEMENTS_VERSION = '20261230103000';
const DAY_TOTALS_VERSION = '20261230123000';
const DATES = { startDate: '2026-12-01', endDate: '2026-12-31' };
const NEXT_DATES = { startDate: '2027-01-01', endDate: '2027-01-31' };
const PRICE = '35000';

type Admin = CustomerPostgresHarness['admin'];

async function createGym(admin: Admin) {
  const gym = {
    org: randomUUID(), owner: randomUUID(), casa: randomUUID(), rabat: randomUUID(), plan: randomUUID(),
    hamza: randomUUID(), hamzaStaff: randomUUID(), fatima: randomUUID(), fatimaStaff: randomUUID(),
    rabatStaff: randomUUID(), ownerStaff: randomUUID(), nadia: randomUUID(),
  };
  const cashierRole = randomUUID();
  await admin`INSERT INTO auth.users(id) VALUES (${gym.owner}), (${gym.hamza}), (${gym.fatima}), (${gym.nadia})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${gym.org},'Cancel gym',${`cancel-${gym.org}`},'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${gym.casa},${gym.org},'Casa'), (${gym.rabat},${gym.org},'Rabat')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES (${gym.plan},${gym.org},'Mensuel',1,350)`;
  await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${cashierRole},${gym.org},'Caisse',1)`;
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key)
    SELECT ${cashierRole}, unnest(ARRAY['members.read','members.create','plans.read','memberships.read','memberships.create',
      'periods.read','periods.generate','payments.read','payments.collect'])`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,custom_role_id,display_name) VALUES
    (${gym.ownerStaff},${gym.org},${gym.owner},'owner',NULL,'Karim'),
    (${gym.hamzaStaff},${gym.org},${gym.hamza},NULL,${cashierRole},'Hamza'),
    (${gym.fatimaStaff},${gym.org},${gym.fatima},'manager',NULL,'Fatima'),
    (${gym.rabatStaff},${gym.org},${gym.nadia},'manager',NULL,'Nadia')`;
  await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES
    (${gym.org},${gym.hamzaStaff},${gym.casa}), (${gym.org},${gym.fatimaStaff},${gym.casa}), (${gym.org},${gym.rabatStaff},${gym.rabat})`;
  return gym;
}
type Gym = Awaited<ReturnType<typeof createGym>>;

const movements = (admin: Admin, gym: Gym) => admin`SELECT kind, amount_minor::text AS amount, person_auth_user_id AS person,
    recorded_by_auth_user_id AS recorder, source, site_id AS site, payment_id AS payment
  FROM app.cash_movements WHERE organization_id = ${gym.org} ORDER BY recorded_at, kind`;

const payDaysAgo = async (admin: Admin, gym: Gym, periodId: string, daysAgo: number, payment: string = randomUUID()) => {
  await admin.begin(async (tx) => {
    await tx`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id,backdate_reason)
      VALUES (${payment},${gym.org},${periodId},35000,now() - make_interval(days => ${daysAgo}),${gym.hamza},${gym.casa},'Saisie en retard')`;
    await tx`INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id) VALUES (${gym.org},${periodId},${payment})`;
  });
  return payment;
};

const membershipState = async (admin: Admin, membershipId: string) => (await admin`SELECT membership.status AS membership,
    period.status AS period, period.origin, period.cancel_reason AS reason, period.cancelled_by_auth_user_id AS canceller,
    period.price_minor::text AS price, period.starts_on::text AS starts, (period.ends_on_exclusive - 1)::text AS ends,
    EXISTS (SELECT 1 FROM app.period_settlements s WHERE s.membership_period_id = period.id) AS paid
  FROM app.memberships membership JOIN app.membership_periods period ON period.membership_id = membership.id
  WHERE membership.id = ${membershipId}`)[0];

const membershipLines = (admin: Admin, gym: Gym) => admin`SELECT event_type AS event, resource_id AS membership, site_id AS site,
    history_category AS category, metadata->>'planName' AS plan, metadata->>'priceMinor' AS price,
    metadata->>'startDate' AS starts, metadata->>'endDate' AS ends
  FROM private.audit_events WHERE organization_id = ${gym.org}
    AND event_type IN ('membership.payment_cancelled', 'membership.settlement_cancelled', 'membership.unpaid_again')
  ORDER BY created_at`;

describe('payment cancellation and returns on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: Admin;
  let database: DatabaseService;
  let app: INestApplication;
  let secondApp: INestApplication;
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

  type Options = { user?: string; key?: string; target?: INestApplication };
  const send = (gym: Gym, path: string, body: object, { user = gym.owner, key = randomUUID(), target = app }: Options = {}) =>
    memberApi(target, user, gym.org).post(path).set('Idempotency-Key', key).send(body);
  const read = async (gym: Gym, path: string, user: string = gym.owner) =>
    (await memberApi(app, user, gym.org).get(path).expect(200)).body;
  const register = async (gym: Gym, payment: 'cash' | 'later' = 'cash', options: Options = {}) => {
    const { body } = await send(gym, '/members/register-and-collect', {
      siteId: gym.casa, firstName: 'Salma', lastName: 'Idrissi', planId: gym.plan, price: '350.00', payment, ...DATES,
    }, options).expect(201);
    return {
      memberId: String(body.member.id), memberCode: String(body.member.memberCode), membershipId: String(body.membership.id),
      periodId: String(body.periodId), paymentId: String(body.receipt?.paymentId),
    };
  };
  const renew = async (gym: Gym, membershipId: string) => {
    const { body } = await send(gym, `/membership-deadlines/${membershipId}/renewal`,
      { planId: gym.plan, price: '350.00', payment: 'cash', ...NEXT_DATES }).expect(201);
    return { membershipId: String(body.id), paymentId: String(body.receipt.paymentId) };
  };
  const collect = async (gym: Gym, periodId: string) =>
    String((await send(gym, '/payments', { periodId, amountMinor: PRICE }).expect(201)).body.id);
  const cancel = (gym: Gym, paymentId: string, options?: Options) =>
    send(gym, `/payments/${paymentId}/reversals`, { reason: 'Mauvais membre' }, options);
  const giveBack = (gym: Gym, paymentId: string, changes: object = {}, options?: Options) =>
    send(gym, `/payments/${paymentId}/returns`,
      { amountMinor: PRICE, staffMembershipId: gym.fatimaStaff, source: 'drawer', ...changes }, options);
  const confirmPending = async (gym: Gym, paymentId: string, staffId: string = gym.fatimaStaff) => {
    const [a] = await admin`SELECT id,person_auth_user_id FROM app.cash_return_authorizations WHERE organization_id=${gym.org} AND payment_id=${paymentId} AND staff_membership_id=${staffId} AND state='pending'`;
    expect(a).toBeDefined();
    await send(gym, `/cash-sessions/returns/${a.id}/confirm`, {openingMinor:'1000000'}, {user:a.person_auth_user_id}).expect(201);
    return read(gym, `/payments/${paymentId}`);
  };
  const completeReturn = async (gym: Gym, paymentId: string, changes: {amountMinor?:string;staffMembershipId?:string} = {}) => {
    const {body} = await giveBack(gym,paymentId,changes).expect(201);
    expect(['pending','not_recorded']).toContain(body.cashReturn.status);
    expect(body.cashReturn.returned).toBeNull();
    return confirmPending(gym,paymentId,changes.staffMembershipId);
  };
  const toCollect = async (gym: Gym) => (await new MembershipDeadlinesService(database, rollout)
    .listForRequest({ id: gym.owner }, () => ({ organizationId: gym.org, filters: { view: 'overdue' }, page: { limit: 25, offset: 0 } })))
    .items.map(({ periodId }) => periodId);

  it('AC8 cancels a registration with its payment and leaves nothing to collect', async () => {
    const gym = await createGym(admin);
    const mistake = await register(gym);
    const { body } = await cancel(gym, mistake.paymentId).expect(201);

    expect(body).toMatchObject({ periodState: 'cancelled', reversal: { reason: 'Mauvais membre' } });
    expect(await membershipState(admin, mistake.membershipId)).toEqual({
      membership: 'cancelled', period: 'cancelled', origin: 'collected', reason: 'Mauvais membre', canceller: gym.owner,
      price: PRICE, starts: DATES.startDate, ends: DATES.endDate, paid: false,
    });
    expect(await membershipLines(admin, gym)).toEqual([{
      event: 'membership.payment_cancelled', membership: mistake.membershipId, site: gym.casa, category: 'membership',
      plan: 'Mensuel', price: PRICE, starts: DATES.startDate, ends: DATES.endDate,
    }]);
    expect(await toCollect(gym)).toEqual([]);
    await send(gym, '/payments', { periodId: mistake.periodId, amountMinor: PRICE }).expect(409);

    await send(gym, '/memberships/record', {
      memberId: mistake.memberId, siteId: gym.casa, planId: gym.plan, price: '350.00', payment: 'later', ...DATES,
    }).expect(201);
    expect(await toCollect(gym)).toHaveLength(1);
  });

  it('AC8 cancels a renewal and leaves the earlier membership paid', async () => {
    const gym = await createGym(admin);
    const first = await register(gym);
    const second = await renew(gym, first.membershipId);
    await cancel(gym, second.paymentId).expect(201);
    expect(await membershipState(admin, second.membershipId)).toMatchObject({ membership: 'cancelled', period: 'cancelled' });
    expect(await membershipState(admin, first.membershipId)).toMatchObject({ membership: 'active', period: 'expected', paid: true });
    expect(await toCollect(gym)).toEqual([]);
    expect((await renew(gym, first.membershipId)).membershipId).not.toBe(second.membershipId);
  });

  it('AC8 cancels a membership recorded and paid at once for an existing member', async () => {
    const gym = await createGym(admin);
    const { memberId, membershipId, paymentId } = await register(gym);
    await cancel(gym, paymentId).expect(201);
    const { body } = await send(gym, '/memberships/record', {
      memberId, siteId: gym.casa, planId: gym.plan, price: '350.00', payment: 'cash', ...DATES,
    }).expect(201);
    expect(body.id).not.toBe(membershipId);
    await cancel(gym, String(body.receipt.paymentId)).expect(201);
    expect(await membershipState(admin, String(body.id))).toMatchObject({ membership: 'cancelled', period: 'cancelled' });
    expect(await toCollect(gym)).toEqual([]);
  });

  it.each(['cash', 'later'] as const)('keeps an old membership when the payment of its settlement is cancelled, then settles it again (%s)', async (payment) => {
    const gym = await createGym(admin);
    const [memberId, membershipId] = [randomUUID(), randomUUID()];
    await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name)
      VALUES (${memberId},${gym.org},${gym.casa},'Lina','Fassi')`;
    await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES (${membershipId},${gym.org},${gym.casa},${memberId},${gym.plan},${DATES.startDate},${DATES.endDate})`;
    await admin`UPDATE app.membership_plans SET price = 400 WHERE id = ${gym.plan}`;
    const settle = (choice: 'cash' | 'later') =>
      send(gym, `/memberships/${membershipId}/settlement`, { price: '350.00', payment: choice }).expect(201);
    const summary = async () => (await read(gym, `/members/${memberId}?include=membership-summary`)).membershipSummary;

    const { body } = await settle('cash');
    await cancel(gym, String(body.receipt.paymentId)).expect(201);
    expect(await membershipState(admin, membershipId)).toMatchObject({ membership: 'active', period: 'cancelled', origin: 'collected' });
    expect(await summary()).toMatchObject({ membershipId, payment: 'unrecorded', dueAmountMinor: null });
    expect(await toCollect(gym)).toEqual([]);
    expect(await membershipLines(admin, gym)).toMatchObject([{ event: 'membership.settlement_cancelled', membership: membershipId, price: PRICE }]);

    const { body: again } = await settle(payment);
    const [current] = await admin`SELECT id FROM app.membership_periods WHERE membership_id = ${membershipId} AND status <> 'cancelled'`;
    expect(again.periodId).toBe(current?.id);
    if (payment === 'cash') {
      expect(again.receipt).toMatchObject({ amountMinor: PRICE });
      expect(again.receipt.paymentId).not.toBe(body.receipt.paymentId);
    } else expect(again.receipt).toBeNull();
    expect(await summary()).toMatchObject({ membershipId, payment: payment === 'cash' ? 'paid' : 'unpaid' });
    expect(await admin`SELECT origin, price_minor::text AS price, starts_on::text AS starts, (ends_on_exclusive - 1)::text AS ends
      FROM app.membership_periods WHERE membership_id = ${membershipId} AND status <> 'cancelled'`).toEqual([{
      origin: payment === 'cash' ? 'collected' : 'unpaid', price: PRICE, starts: DATES.startDate, ends: DATES.endDate,
    }]);
  });

  it('AC2 keeps a later payment valid', async () => {
    const gym = await createGym(admin);
    const april = await register(gym);
    const may = await renew(gym, april.membershipId);
    await cancel(gym, april.paymentId).expect(201);
    expect(await membershipState(admin, april.membershipId)).toMatchObject({ membership: 'cancelled', period: 'cancelled' });
    expect(await membershipState(admin, may.membershipId)).toMatchObject({ membership: 'active', period: 'expected', paid: true });
  });

  it('AC7 owes an amount recorded as unpaid again, once, with its first price and dates', async () => {
    const gym = await createGym(admin);
    const unpaid = await register(gym, 'later');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const payment = await collect(gym, unpaid.periodId);
      expect(await toCollect(gym)).toEqual([]);
      await cancel(gym, payment).expect(201);
      expect(await toCollect(gym)).toEqual([unpaid.periodId]);
    }
    expect((await membershipLines(admin, gym)).map(({ event }) => event)).toEqual(['membership.unpaid_again', 'membership.unpaid_again']);
    expect(await membershipState(admin, unpaid.membershipId)).toEqual({
      membership: 'active', period: 'expected', origin: 'unpaid', reason: null, canceller: null,
      price: PRICE, starts: DATES.startDate, ends: DATES.endDate, paid: false,
    });
  });

  it('AC18 keeps the amount of an archived member out of the daily list', async () => {
    const gym = await createGym(admin);
    const unpaid = await register(gym, 'later');
    const payment = await collect(gym, unpaid.periodId);
    await admin`UPDATE app.customers SET archived_at = now() WHERE id = ${unpaid.memberId}`;
    await cancel(gym, payment).expect(201);
    expect(await membershipState(admin, unpaid.membershipId)).toMatchObject({ membership: 'active', period: 'expected', paid: false, starts: DATES.startDate });
    expect(await toCollect(gym)).toEqual([]);
    expect((await read(gym, `/membership-periods?memberId=${unpaid.memberId}`)).items).toMatchObject([{ id: unpaid.periodId, startsOn: DATES.startDate }]);
  });

  it('AC9 cancels insurance sold alone without a membership debt, and its money can be given back', async () => {
    const gym = await createGym(admin);
    const paid = await register(gym);
    const insurance = randomUUID();
    await admin.begin(async (tx) => {
      await tx`INSERT INTO app.payments(id,organization_id,customer_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
        VALUES (${insurance},${gym.org},${paid.memberId},10000,now(),${gym.hamza},${gym.casa})`;
      await tx`INSERT INTO app.payment_lines(organization_id,payment_id,position,kind,label,amount_minor)
        VALUES (${gym.org},${insurance},1,'insurance','Assurance',10000)`;
    });
    await cancel(gym, insurance).expect(201);
    expect(await toCollect(gym)).toEqual([]);
    expect(await membershipState(admin, paid.membershipId)).toMatchObject({ membership: 'active', period: 'expected', paid: true });
    expect(await membershipLines(admin, gym)).toEqual([]);
    const body = await completeReturn(gym, insurance, { amountMinor: '10000' });
    expect(body.cashReturn).toMatchObject({ status: 'returned', heldMinor: '0' });
  });

  it('AC11 and AC17 mark the payment until the money is given back, and name who received and who gave', async () => {
    const gym = await createGym(admin);
    const { paymentId, memberId } = await register(gym, 'cash', { user: gym.hamza });
    expect((await read(gym, `/payments/${paymentId}`)).cashReturn).toBeNull();
    const key = randomUUID();
    const { body: cancelled } = await cancel(gym, paymentId, { key }).expect(201);
    expect(cancelled.cashReturn).toEqual({ status: 'pending', heldMinor: PRICE, dueMinor: PRICE, returned: null });

    const body = await completeReturn(gym, paymentId);
    const returned = {
      status: 'returned', heldMinor: '0', dueMinor: '0',
      returned: {
        amountMinor: PRICE, source: 'drawer', personId: gym.fatima, personName: 'Fatima',
        returnedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
      },
    };
    expect(body.cashReturn).toEqual(returned);
    expect((await read(gym, `/payments/${paymentId}`)).cashReturn).toEqual(returned);
    expect((await cancel(gym, paymentId, { key }).expect(201)).body.cashReturn).toEqual(returned);
    expect((await read(gym, `/payments/${paymentId}`, gym.fatima)).cashReturn).toBeNull();

    const shared = { site: gym.casa, payment: paymentId };
    expect(await movements(admin, gym)).toEqual([
      { ...shared, kind: 'received', amount: PRICE, person: gym.hamza, recorder: gym.hamza, source: null },
      { ...shared, kind: 'returned', amount: `-${PRICE}`, person: gym.fatima, recorder: gym.fatima, source: 'drawer' },
    ]);
    expect(await admin`SELECT staff_membership_id AS person, message, link FROM app.staff_notifications WHERE organization_id = ${gym.org}`)
      .toEqual([{
        person: gym.fatimaStaff, message: 'Le propriétaire vous autorise à rendre de l’argent.',
        link: `/dashboard/cash-sessions?organization=${gym.org}&site=${gym.casa}`,
      }]);
    expect(await admin`SELECT event_type, history_category, site_id, member_id, metadata->>'amountMinor' AS amount
      FROM private.audit_events WHERE organization_id = ${gym.org} AND event_type LIKE 'payment.%' AND history_category IS NOT NULL
      ORDER BY created_at`).toEqual([
      { event_type: 'payment.reverse', history_category: 'payment', site_id: gym.casa, member_id: memberId, amount: PRICE },
      { event_type: 'payment.return', history_category: 'payment', site_id: gym.casa, member_id: memberId, amount: PRICE },
    ]);
  });

  it('keeps drawer totals blind, requires recipient confirmation, and does not expose another drawer', async () => {
    const gym=await createGym(admin);
    const {paymentId}=await register(gym,'cash',{user:gym.hamza});
    const path=`/cash-sessions/sites/${gym.casa}`;
    const open=await read(gym,path,gym.hamza);
    expect(open.state).toBe('open');
    expect(open).not.toHaveProperty('expectedMinor');
    expect(open).not.toHaveProperty('countedMinor');
    expect((await read(gym,path,gym.fatima)).state).toBe('empty');
    await cancel(gym,paymentId).expect(201);
    const id=randomUUID();
    await send(gym,'/cash-sessions/returns/authorize',{requestId:id,paymentId,staffMembershipId:gym.fatimaStaff,siteId:gym.casa,amountMinor:PRICE}).expect(201);
    expect(await movements(admin,gym)).toHaveLength(1);
    expect((await read(gym,path,gym.hamza)).returns).toEqual([]);
    expect((await read(gym,path,gym.fatima)).returns).toMatchObject([{id,amountMinor:PRICE,state:'pending',own:true}]);
    await send(gym,`/cash-sessions/returns/${id}/confirm`,{openingMinor:'10000'},{user:gym.hamza}).expect(403);
    await send(gym,`/cash-sessions/returns/${id}/confirm`,{amountMinor:'1'},{user:gym.fatima}).expect(400);
    const low=await send(gym,`/cash-sessions/returns/${id}/confirm`,{openingMinor:'10000'},{user:gym.fatima}).expect(201);
    expect(low.body).toEqual({state:'insufficient'});
    const own=await read(gym,path,gym.fatima);
    expect(own.state).toBe('open');
    expect(own).not.toHaveProperty('expectedMinor');
    const addition={requestId:randomUUID(),action:'added',giverId:gym.ownerStaff,amountMinor:'25000',reason:'Réserve salle'};
    await send(gym,`/cash-sessions/${own.id}/adjustments`,addition,{user:gym.fatima}).expect(201);
    await send(gym,`/cash-sessions/${own.id}/adjustments`,addition,{user:gym.fatima}).expect(201);
    const expected=await Promise.all([send(gym,`/cash-sessions/returns/${id}/confirm`,{},{user:gym.fatima}),send(gym,`/cash-sessions/returns/${id}/confirm`,{},{user:gym.fatima,target:secondApp})]);
    expect(expected.map(r=>r.status)).toEqual([201,201]);
    expect(await movements(admin,gym)).toHaveLength(2);
    const counted=await send(gym,`/cash-sessions/${own.id}/count`,{amountMinor:'0'},{user:gym.fatima}).expect(201);
    expect(counted.body).toMatchObject({state:'closed',expectedMinor:'0',countedMinor:'0'});
    const ownerView=await read(gym,path);
    expect(ownerView.movements).toContainEqual(expect.objectContaining({sessionId:own.id,kind:'returned',amountMinor:'-35000',person:'Fatima'}));
    expect(ownerView.adjustments).toContainEqual(expect.objectContaining({sessionId:own.id,kind:'added',amountMinor:'25000',giver:'Karim',recorder:'Fatima'}));
    expect(ownerView.returns).toContainEqual(expect.objectContaining({id,state:'confirmed',authorizedBy:'Karim',person:'Fatima'}));

    await send(gym,`/cash-sessions/${own.id}/adjustments`,{...addition,requestId:randomUUID()},{user:gym.fatima}).expect(409);
  });

  it('invalidates old authorizations on correction and permits the exact remaining money at a different site', async () => {
    const gym=await createGym(admin);
    const {paymentId}=await register(gym,'cash',{user:gym.hamza});
    await cancel(gym,paymentId).expect(201);
    const id=randomUUID();
    const authorize=(requestId:string,staffMembershipId:string,siteId:string,amountMinor:string)=>send(gym,'/cash-sessions/returns/authorize',{requestId,paymentId,staffMembershipId,siteId,amountMinor});
    await authorize(id,gym.fatimaStaff,gym.casa,PRICE).expect(201);
    await replace(gym,paymentId,await planAt(gym,300)).expect(201);
    await send(gym,`/cash-sessions/returns/${id}/confirm`,{openingMinor:'35000'},{user:gym.fatima}).expect(409);
    expect((await admin`SELECT state FROM app.cash_return_authorizations WHERE id=${id}`)[0]?.state).toBe('invalidated');
    await authorize(randomUUID(),gym.rabatStaff,gym.rabat,PRICE).expect(409);
    const correct=randomUUID();
    await authorize(correct,gym.rabatStaff,gym.rabat,'5000').expect(201);
    await send(gym,`/cash-sessions/returns/${correct}/confirm`,{openingMinor:'5000'},{user:gym.nadia}).expect(201);
    expect(await movements(admin,gym)).toEqual([
      {site:gym.casa,payment:paymentId,kind:'received',amount:PRICE,person:gym.hamza,recorder:gym.hamza,source:null},
      {site:gym.rabat,payment:paymentId,kind:'returned',amount:'-5000',person:gym.nadia,recorder:gym.nadia,source:'drawer'},
    ]);
    const drawer=await read(gym,`/cash-sessions/sites/${gym.rabat}`,gym.nadia);
    expect((await send(gym,`/cash-sessions/${drawer.id}/count`,{amountMinor:'0'},{user:gym.nadia}).expect(201)).body).toMatchObject({expectedMinor:'0',state:'closed'});
  });

  it('serializes revocation against confirmation and rechecks site rights', async () => {
    const gym=await createGym(admin);
    const {paymentId}=await register(gym,'cash',{user:gym.hamza});
    await cancel(gym,paymentId).expect(201);
    const id=randomUUID();
    await send(gym,'/cash-sessions/returns/authorize',{requestId:id,paymentId,staffMembershipId:gym.fatimaStaff,siteId:gym.casa,amountMinor:PRICE}).expect(201);
    await admin`UPDATE app.site_assignments SET revoked_at=now() WHERE staff_membership_id=${gym.fatimaStaff}`;
    await send(gym,`/cash-sessions/returns/${id}/confirm`,{openingMinor:PRICE},{user:gym.fatima}).expect(403);
    const replacement=randomUUID();
    await send(gym,'/cash-sessions/returns/authorize',{requestId:replacement,paymentId,staffMembershipId:gym.hamzaStaff,siteId:gym.casa,amountMinor:PRICE}).expect(201);
    expect((await admin`SELECT state FROM app.cash_return_authorizations WHERE id=${id}`)[0]?.state).toBe('revoked');
    const race=await Promise.all([send(gym,`/cash-sessions/returns/${replacement}/confirm`,{},{user:gym.hamza}),send(gym,`/cash-sessions/returns/${replacement}/revoke`,{},{target:secondApp})]);
    expect(race.map(r=>r.status).toSorted()).toEqual([201,409]);
    expect(await movements(admin,gym)).toHaveLength(race[0]?.status===201?2:1);
  });

  it('keeps distinct drawers and the 350-to-300 correction exact, and records a contested top-up once', async () => {
    const [gym,other]=[await createGym(admin),await createGym(admin)];
    const {paymentId}=await register(gym,'cash',{user:gym.hamza});
    const path=`/cash-sessions/sites/${gym.casa}`;
    const hamza=await read(gym,path,gym.hamza);
    const outsider=memberApi(app,other.owner,gym.org);
    await outsider.get(path).expect(403);
    await memberApi(app,gym.nadia,gym.org).get(path).expect(403);
    const reader=randomUUID(),staffId=randomUUID(),roleId=randomUUID();
    await admin`INSERT INTO auth.users(id) VALUES(${reader})`;
    await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES(${roleId},${gym.org},'Lecture',1)`;
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES(${roleId},'members.read')`;
    await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,custom_role_id,display_name) VALUES(${staffId},${gym.org},${reader},${roleId},'Lecteur')`;
    await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES(${gym.org},${staffId},${gym.casa})`;
    await memberApi(app,reader,gym.org).get(path).expect(403);
    await send(gym,`/cash-sessions/${hamza.id}/count`,{amountMinor:PRICE},{user:reader}).expect(403);
    await cancel(gym,paymentId).expect(201);
    await replace(gym,paymentId,await planAt(gym,300)).expect(201);
    const authorization=randomUUID();
    await send(gym,'/cash-sessions/returns/authorize',{requestId:authorization,paymentId,staffMembershipId:gym.fatimaStaff,siteId:gym.casa,amountMinor:'5000'}).expect(201);
    await send(gym,`/cash-sessions/returns/${authorization}/confirm`,{openingMinor:'10000'},{user:gym.fatima}).expect(201);
    const fatima=await read(gym,path,gym.fatima);
    const addition={requestId:randomUUID(),action:'added',giverId:gym.ownerStaff,amountMinor:'20000',reason:'Réserve'};
    await send(gym,`/cash-sessions/${fatima.id}/adjustments`,addition,{user:gym.hamza}).expect(403);
    await send(gym,`/cash-sessions/${fatima.id}/adjustments`,addition).expect(201);
    const hAddition={...addition,requestId:randomUUID()};
    await send(gym,`/cash-sessions/${hamza.id}/adjustments`,hAddition,{user:gym.hamza}).expect(201);
    await send(gym,`/cash-sessions/${hamza.id}/adjustments`,hAddition,{user:gym.hamza}).expect(201);
    expect(await admin`SELECT 1 FROM app.staff_notifications WHERE organization_id=${gym.org} AND event_key=${'cash.added:'+hAddition.requestId}`).toHaveLength(1);
    await send(gym,`/cash-sessions/${hamza.id}/adjustments`,{requestId:randomUUID(),action:'contested',relatedId:hAddition.requestId,reason:'Vérifier'}).expect(201);
    expect((await read(gym,path)).adjustments).toContainEqual(expect.objectContaining({id:hAddition.requestId,contested:true,amountMinor:'20000',recorder:'Hamza'}));
    const hCount=await send(gym,`/cash-sessions/${hamza.id}/count`,{amountMinor:'55000'},{user:gym.hamza}).expect(201);
    const fCount=await send(gym,`/cash-sessions/${fatima.id}/count`,{amountMinor:'25000'},{user:gym.fatima}).expect(201);
    expect(hCount.body).toMatchObject({expectedMinor:'55000',state:'closed'});
    expect(fCount.body).toMatchObject({expectedMinor:'25000',state:'closed'});
    expect((await read(gym,'/payments/summary')).today).toMatchObject({netAmountMinor:'30000'});
  });

  it('records a cross-site physical return without moving the original income after a member move', async () => {
    const gym=await createGym(admin);
    const {paymentId,memberId}=await register(gym,'cash',{user:gym.hamza});
    await moveToRabat(gym,memberId);
    await cancel(gym,paymentId).expect(201);
    const id=randomUUID();
    await send(gym,'/cash-sessions/returns/authorize',{requestId:id,paymentId,staffMembershipId:gym.rabatStaff,siteId:gym.rabat,amountMinor:PRICE}).expect(201);
    await send(gym,`/cash-sessions/returns/${id}/confirm`,{openingMinor:PRICE},{user:gym.nadia}).expect(201);
    expect((await movements(admin,gym)).map(({site,amount})=>({site,amount}))).toEqual([{site:gym.casa,amount:PRICE},{site:gym.rabat,amount:'-35000'}]);
    expect((await read(gym,'/payments/summary')).today).toMatchObject({netAmountMinor:'0',reversedCount:1});
    const drawer=await read(gym,`/cash-sessions/sites/${gym.rabat}`,gym.nadia);
    expect((await send(gym,`/cash-sessions/${drawer.id}/count`,{amountMinor:'0'},{user:gym.nadia}).expect(201)).body).toMatchObject({expectedMinor:'0'});
  });

  it.each([false,true])('counts only real cash after a 350 to 300 replacement (returned first: %s)', async returnedFirst => {
    const gym=await createGym(admin);
    const {paymentId}=await register(gym);
    const path=`/cash-sessions/sites/${gym.casa}`;
    const first=await read(gym,path);
    await cancel(gym,paymentId).expect(201);
    if(returnedFirst){
      await giveBack(gym,paymentId,{staffMembershipId:gym.ownerStaff}).expect(201);
      const count=await send(gym,`/cash-sessions/${first.id}/count`,{amountMinor:'0'}).expect(201);
      expect(count.body).toMatchObject({expectedMinor:'0',state:'closed'});
    }
    await replace(gym,paymentId,{...await planAt(gym,300),heldMinor:returnedFirst?'0':PRICE}).expect(201);
    if(!returnedFirst)await giveBack(gym,paymentId,{staffMembershipId:gym.ownerStaff,amountMinor:'5000'}).expect(201);
    const current=await read(gym,path);
    const count=await send(gym,`/cash-sessions/${current.id}/count`,{amountMinor:'30000'}).expect(201);
    expect(count.body).toMatchObject({expectedMinor:'30000',state:'closed'});
    expect((await read(gym,'/payments/summary')).today).toMatchObject({netAmountMinor:'30000'});
  });

  it('serializes a reassignment against the original recipient confirmation', async () => {
    const gym=await createGym(admin);
    const {paymentId}=await register(gym,'cash',{user:gym.hamza});
    await cancel(gym,paymentId).expect(201);
    const id=randomUUID(),next=randomUUID();
    await send(gym,'/cash-sessions/returns/authorize',{requestId:id,paymentId,staffMembershipId:gym.hamzaStaff,siteId:gym.casa,amountMinor:PRICE}).expect(201);
    const race=await Promise.all([
      send(gym,`/cash-sessions/returns/${id}/confirm`,{},{user:gym.hamza}),
      send(gym,'/cash-sessions/returns/authorize',{requestId:next,paymentId,staffMembershipId:gym.fatimaStaff,siteId:gym.casa,amountMinor:PRICE},{target:secondApp}),
    ]);
    expect(race.map(row=>row.status).toSorted()).toEqual([201,409]);
    const drawer=await read(gym,`/cash-sessions/sites/${gym.casa}`,gym.hamza);
    expect(drawer.returns).toContainEqual(expect.objectContaining({id,state:race[0]?.status===201?'confirmed':'revoked'}));
    expect(await movements(admin,gym)).toHaveLength(race[0]?.status===201?2:1);
  });

  it('does not notify the owner about their own return', async () => {
    const gym = await createGym(admin);
    const { paymentId } = await register(gym);
    await cancel(gym, paymentId).expect(201);
    await giveBack(gym, paymentId, { staffMembershipId: gym.ownerStaff, source: 'other' }).expect(201);
    expect(await admin`SELECT count(*)::int AS n FROM app.cash_session_movements WHERE organization_id=${gym.org}`).toEqual([{n:1}]);
    expect(await admin`SELECT 1 FROM app.staff_notifications WHERE organization_id = ${gym.org}`).toHaveLength(0);
  });

  it('AC4, AC13 and AC15 save one cancellation and one return, whatever is sent again', async () => {
    const gym = await createGym(admin);
    const { paymentId } = await register(gym);
    const cancellations = await Promise.all([cancel(gym, paymentId), cancel(gym, paymentId, { target: secondApp })]);
    expect(cancellations.map(({ status }) => status).toSorted()).toEqual([201, 409]);

    const key = randomUUID();
    const returns = await Promise.all([giveBack(gym, paymentId, {}, { key }), giveBack(gym, paymentId, {}, { key, target: secondApp })]);
    expect(returns.map(({ status }) => status)).toEqual([201, 201]);
    expect(returns[1]?.body).toEqual(returns[0]?.body);
    expect(await movements(admin,gym)).toHaveLength(1);
    await confirmPending(gym,paymentId);
    await giveBack(gym, paymentId).expect(409);
    await giveBack(gym, paymentId, { staffMembershipId: gym.hamzaStaff }, { key }).expect(409);
    expect((await movements(admin, gym)).map(({ kind }) => kind)).toEqual(['received', 'returned']);

    const other = await register(gym);
    await cancel(gym, other.paymentId).expect(201);
    const twoDevices = await Promise.all([giveBack(gym, other.paymentId), giveBack(gym, other.paymentId, {}, { target: secondApp })]);
    expect(twoDevices.map(({ status }) => status).toSorted()).toEqual([201, 409]);
    await confirmPending(gym,other.paymentId);
    expect(await movements(admin, gym)).toHaveLength(4);
  });

  it('refuses a return that is not exactly the money still held', async () => {
    const gym = await createGym(admin);
    const { paymentId } = await register(gym);
    await giveBack(gym, paymentId).expect(409);
    await cancel(gym, paymentId).expect(201);
    for (const amountMinor of ['34999', '35001']) await giveBack(gym, paymentId, { amountMinor }).expect(409);
    for (const changes of [{ amountMinor: '0' }, { amountMinor: 35000 }, { source: 'bank' }, { staffMembershipId: 'x' }, { extra: true }]) {
      await giveBack(gym, paymentId, changes).expect(400);
    }
    await giveBack(gym, paymentId, { staffMembershipId: gym.rabatStaff }).expect(404);
    await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${gym.hamzaStaff}`;
    await giveBack(gym, paymentId, { staffMembershipId: gym.hamzaStaff }).expect(404);
    expect(await movements(admin, gym)).toHaveLength(1);
  });

  it('AC5, AC20 and AC24 refuse everyone but the owner of the gym', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    const { paymentId } = await register(gym);
    await send(gym, `/payments/${paymentId}/reversals`, {}).expect(400);
    for (const user of [gym.hamza, gym.fatima, other.owner]) await cancel(gym, paymentId, { user }).expect(403);
    await cancel(other, paymentId).expect(404);
    await cancel(gym, paymentId).expect(201);
    for (const user of [gym.hamza, gym.fatima, other.owner]) await giveBack(gym, paymentId, {}, { user }).expect(403);
    await giveBack(other, paymentId).expect(404);

    const direct = (user: string, org: string) => database.withIdentityWrite(user, (tx) => tx.execute<{ result: unknown }>(sql`
      SELECT private.record_payment_return(${org}::uuid, ${paymentId}::uuid, ${PRICE}::bigint, ${gym.fatimaStaff}::uuid, 'drawer') AS result`));
    for (const user of [gym.hamza, gym.fatima, other.owner]) expect((await direct(user, gym.org))[0]?.result).toEqual({ state: 'denied' });
    expect((await direct(other.owner, other.org))[0]?.result).toEqual({ state: 'not_found' });
    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    expect((await direct(gym.owner, gym.org))[0]?.result).toEqual({ state: 'inactive' });
    expect(await movements(admin, gym)).toHaveLength(1);
  });

  it('shows the movements to the current owner only and lets nobody write them', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    const { paymentId } = await register(gym);
    const visible = (user: string) => database.withIdentity(user, (tx) =>
      tx.execute(sql`SELECT id FROM app.cash_movements WHERE organization_id = ${gym.org}::uuid`));
    expect(await visible(gym.owner)).toHaveLength(1);
    for (const user of [gym.hamza, gym.fatima, other.owner]) expect(await visible(user)).toHaveLength(0);
    for (const statement of [
      sql`INSERT INTO app.cash_movements(organization_id,site_id,payment_id,kind,amount_minor,person_auth_user_id,source,recorded_by_auth_user_id,occurred_at)
        VALUES (${gym.org}::uuid,${gym.casa}::uuid,${paymentId}::uuid,'returned',-100,${gym.owner}::uuid,'drawer',${gym.owner}::uuid,now())`,
      sql`UPDATE app.cash_movements SET amount_minor = 1 WHERE payment_id = ${paymentId}::uuid`,
      sql`DELETE FROM app.cash_movements WHERE payment_id = ${paymentId}::uuid`,
    ]) {
      const refusal = await database.withIdentityWrite(gym.owner, (tx) => tx.execute(statement)).then(() => null, (error: unknown) => error);
      expectDatabaseCode(refusal, '42501');
    }
    for (const change of [
      admin`UPDATE app.cash_movements SET amount_minor = 1 WHERE payment_id = ${paymentId}`,
      admin`DELETE FROM app.cash_movements WHERE payment_id = ${paymentId}`,
    ]) await expect(change).rejects.toMatchObject({ code: '55000' });
  });

  const replace = (gym: Gym, paymentId: string, changes: object = {}, options?: Options) =>
    send(gym, `/payments/${paymentId}/replacements`,
      { planId: gym.plan, price: '350.00', heldMinor: PRICE, ...DATES, ...changes }, options);
  const planAt = async (gym: Gym, price: number) => {
    const id = randomUUID();
    await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price)
      VALUES (${id},${gym.org},${`Formule ${price}`},1,${price})`;
    return { planId: id, price: `${price}.00` };
  };
  const cashOf = async (gym: Gym, paymentId: string) => (await movements(admin, gym))
    .filter(({ payment }) => payment === paymentId).map(({ amount }) => String(amount)).toSorted();

  it.each([
    { total: 300, returnedFirst: false, collected: [], due: '5000' },
    { total: 300, returnedFirst: true, collected: ['30000'], due: '0' },
    { total: 400, returnedFirst: false, collected: ['5000'], due: '0' },
    { total: 400, returnedFirst: true, collected: ['40000'], due: '0' },
    { total: 350, returnedFirst: false, collected: [], due: '0' },
  ])('AC3, AC10 and AC12 replace 350 by $total (money returned first: $returnedFirst)', async ({ total, returnedFirst, collected, due }) => {
    const gym = await createGym(admin);
    const first = await register(gym, 'cash', { user: gym.hamza });
    await cancel(gym, first.paymentId).expect(201);
    if (returnedFirst) await completeReturn(gym, first.paymentId);
    const { body } = await replace(gym, first.paymentId,
      { ...await planAt(gym, total), heldMinor: returnedFirst ? '0' : PRICE }).expect(201);

    expect(body.payment).toMatchObject({
      amountMinor: `${total}00`, memberId: first.memberId, periodState: 'paid', reversal: null,
      cashReturn: null, replacesPaymentId: first.paymentId, replacedByPaymentId: null,
    });
    const status = returnedFirst ? 'returned' : 'none';
    expect(body.replaced).toMatchObject({
      id: first.paymentId, amountMinor: PRICE, replacesPaymentId: null, replacedByPaymentId: body.payment.id,
      cashReturn: { status: due === '0' ? status : 'pending', dueMinor: due },
    });
    expect(await cashOf(gym, String(body.payment.id))).toEqual(collected);
    expect(await toCollect(gym)).toEqual([]);
    expect(await admin`SELECT membership_id AS membership FROM app.membership_periods
      WHERE organization_id = ${gym.org} AND status <> 'cancelled'`).toEqual([{ membership: body.payment.membershipId }]);
    expect((await read(gym, '/payments/summary')).today).toMatchObject({ count: 1, netAmountMinor: `${total}00`, reversedCount: 1 });
  });

  it('AC16 and AC17 give back only the money still held through several corrections', async () => {
    const gym = await createGym(admin);
    const first = await register(gym, 'cash', { user: gym.hamza });
    await cancel(gym, first.paymentId).expect(201);
    const { body } = await replace(gym, first.paymentId, await planAt(gym, 300)).expect(201);
    const second = String(body.payment.id);
    await giveBack(gym, first.paymentId).expect(409);
    await giveBack(gym, second, { amountMinor: '5000' }).expect(409);
    const returned = await completeReturn(gym, first.paymentId, { amountMinor: '5000' });
    expect(returned.cashReturn).toMatchObject({ status: 'returned', heldMinor: '30000', dueMinor: '0', returned: { personId: gym.fatima } });
    expect((await movements(admin, gym)).map(({ amount, person }) => ({ amount, person }))).toEqual([
      { amount: PRICE, person: gym.hamza }, { amount: '-5000', person: gym.fatima },
    ]);

    const { body: cancelled } = await cancel(gym, second).expect(201);
    expect(cancelled.cashReturn).toEqual({ status: 'pending', heldMinor: '30000', dueMinor: '30000', returned: null });
    await giveBack(gym, first.paymentId, { amountMinor: '30000' }).expect(409);
    await giveBack(gym, second).expect(409);
    const { body: again } = await replace(gym, second, { ...await planAt(gym, 320), heldMinor: '30000' }).expect(201);
    const third = String(again.payment.id);
    expect(await cashOf(gym, third)).toEqual(['2000']);
    expect(await admin`SELECT root_payment_id AS root FROM app.payment_replacements WHERE payment_id = ${third}`)
      .toEqual([{ root: first.paymentId }]);
    await cancel(gym, third).expect(201);
    await completeReturn(gym, third, { amountMinor: '32000' });
    expect(await admin`SELECT sum(amount_minor)::text AS held FROM app.cash_movements WHERE organization_id = ${gym.org}`)
      .toEqual([{ held: '0' }]);
  });

  it('pays the same unpaid period again, once, and only with its own terms', async () => {
    const gym = await createGym(admin);
    const unpaid = await register(gym, 'later');
    const payment = await collect(gym, unpaid.periodId);
    await cancel(gym, payment).expect(201);
    await replace(gym, payment, NEXT_DATES).expect(409);
    await replace(gym, payment, await planAt(gym, 300)).expect(409);
    const { body } = await replace(gym, payment).expect(201);
    expect(body.payment).toMatchObject({ membershipPeriodId: unpaid.periodId, periodState: 'paid' });
    expect(await toCollect(gym)).toEqual([]);
    await cancel(gym, String(body.payment.id)).expect(201);
    expect(await toCollect(gym)).toEqual([unpaid.periodId]);
    await collect(gym, unpaid.periodId);
    await replace(gym, String(body.payment.id)).expect(409);
  });

  it('corrects the terms of an unpaid membership once it is cancelled', async () => {
    const gym = await createGym(admin);
    const unpaid = await register(gym, 'later');
    const payment = await collect(gym, unpaid.periodId);
    await cancel(gym, payment).expect(201);
    expect((await send(gym, `/memberships/${unpaid.membershipId}/cancel-unpaid`, { reason: 'Mauvaise formule' })).status).toBeLessThan(300);
    const { body } = await replace(gym, payment, await planAt(gym, 400)).expect(201);
    expect(body.payment.membershipId).not.toBe(unpaid.membershipId);
    expect(await cashOf(gym, String(body.payment.id))).toEqual(['5000']);
    expect(await toCollect(gym)).toEqual([]);
  });

  it('settles an old membership again through a replacement, and refuses the late replay of a cancelled settlement', async () => {
    const gym = await createGym(admin);
    const settled = async () => {
      const [memberId, membershipId, key] = [randomUUID(), randomUUID(), randomUUID()];
      await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name)
        VALUES (${memberId},${gym.org},${gym.casa},'Lina','Fassi')`;
      await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
        VALUES (${membershipId},${gym.org},${gym.casa},${memberId},${gym.plan},${DATES.startDate},${DATES.endDate})`;
      const settle = (payment: 'cash' | 'later', options?: Options) =>
        send(gym, `/memberships/${membershipId}/settlement`, { price: '350.00', payment }, options);
      const { body } = await settle('cash', { key }).expect(201);
      const paymentId = String(body.receipt.paymentId);
      await cancel(gym, paymentId).expect(201);
      return { membershipId, paymentId, key, settle };
    };
    const corrected = await settled();
    await replace(gym, corrected.paymentId, NEXT_DATES).expect(409);
    const { body } = await replace(gym, corrected.paymentId).expect(201);
    expect(body.payment).toMatchObject({ membershipId: corrected.membershipId, periodState: 'paid' });

    const late = await settled();
    await late.settle('later').expect(201);
    await late.settle('cash', { key: late.key }).expect(409);
  });

  it('keeps a later renewal when the first payment is replaced', async () => {
    const gym = await createGym(admin);
    const first = await register(gym);
    const second = await renew(gym, first.membershipId);
    await cancel(gym, first.paymentId).expect(201);
    await replace(gym, first.paymentId, NEXT_DATES).expect(409);
    await replace(gym, first.paymentId).expect(201);
    expect(await membershipState(admin, second.membershipId)).toMatchObject({ membership: 'active', paid: true });
  });

  it('writes nothing when the replacement is refused or its price changed', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    const { paymentId } = await register(gym);
    await replace(gym, paymentId).expect(409);
    await cancel(gym, paymentId).expect(201);
    for (const heldMinor of ['0', '34999', '35001']) await replace(gym, paymentId, { heldMinor }).expect(409);
    for (const changes of [{ heldMinor: 35000 }, { heldMinor: '-1' }, { price: '350' }, { extra: true }]) {
      await replace(gym, paymentId, changes).expect(400);
    }
    for (const user of [gym.hamza, gym.fatima, other.owner]) await replace(gym, paymentId, {}, { user }).expect(403);
    await replace(other, paymentId).expect(404);
    await admin`UPDATE app.membership_plans SET price = 360 WHERE id = ${gym.plan}`;
    const { body } = await replace(gym, paymentId).expect(200);
    expect(body.membershipChanged).toMatchObject({ planId: gym.plan, price: '360.00' });
    expect(await admin`SELECT 1 FROM app.payments WHERE organization_id = ${gym.org}`).toHaveLength(1);
    expect(await admin`SELECT 1 FROM app.memberships WHERE organization_id = ${gym.org}`).toHaveLength(1);
    expect(await admin`SELECT 1 FROM app.payment_replacements WHERE organization_id = ${gym.org}`).toHaveLength(0);
  });

  it('AC22 lets one of a return and a replacement win, and saves one replacement for one request', async () => {
    const gym = await createGym(admin);
    const { paymentId } = await register(gym);
    await cancel(gym, paymentId).expect(201);
    const terms = await planAt(gym, 300);
    await giveBack(gym,paymentId).expect(201);
    const [authorization] = await admin`SELECT id FROM app.cash_return_authorizations WHERE payment_id=${paymentId} AND state='pending'`;
    const race = await Promise.all([send(gym,`/cash-sessions/returns/${authorization.id}/confirm`,{openingMinor:'1000000'},{user:gym.fatima}), replace(gym, paymentId, terms, { target: secondApp })]);
    expect(race.map(({ status }) => status).toSorted()).toEqual([201, 409]);
    const [held] = await admin<{ held: string }[]>`SELECT sum(amount_minor)::text AS held FROM app.cash_movements WHERE organization_id = ${gym.org}`;
    expect(held?.held).toBe(race[0]?.status === 201 ? '0' : PRICE);

    const other = await register(gym);
    await cancel(gym, other.paymentId).expect(201);
    const key = randomUUID();
    const twice = await Promise.all([replace(gym, other.paymentId, terms, { key }), replace(gym, other.paymentId, terms, { key, target: secondApp })]);
    expect(twice.map(({ status }) => status)).toEqual([201, 201]);
    expect(twice[1]?.body).toEqual(twice[0]?.body);
    await replace(gym, other.paymentId, terms).expect(409);
    expect(await admin`SELECT 1 FROM app.payment_replacements WHERE replaces_payment_id = ${other.paymentId}`).toHaveLength(1);
  });

  it('shows the link to staff who see both payments and lets nobody write it alone', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    const { paymentId } = await register(gym);
    await cancel(gym, paymentId).expect(201);
    const link = (org: string, replacement: string) => sql`SELECT private.link_payment_replacement(
      ${org}::uuid, ${paymentId}::uuid, ${replacement}::uuid, ${PRICE}::bigint) AS state`;
    const direct = async (user: string, org: string) =>
      (await database.withIdentityWrite(user, (tx) => tx.execute<{ state: string }>(link(org, randomUUID()))))[0]?.state;
    for (const user of [gym.hamza, gym.fatima, other.owner]) expect(await direct(user, gym.org)).toBe('denied');
    expect(await direct(other.owner, other.org)).toBe('not_found');
    const failure = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => error);
    expectDatabaseCode(await failure(direct(gym.owner, gym.org)), '23503');

    const stranger = await register(gym, 'later');
    const replacement = randomUUID();
    expectDatabaseCode(await failure(database.withIdentityWrite(gym.owner, async (tx) => {
      await tx.execute(link(gym.org, replacement));
      await tx.execute(sql`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
        VALUES (${replacement}::uuid,${gym.org}::uuid,${stranger.periodId}::uuid,35000,now(),${gym.owner}::uuid,${gym.casa}::uuid)`);
    })), '23514');

    const { body } = await replace(gym, paymentId).expect(201);
    const seen = await read(gym, `/payments/${body.payment.id}`, gym.fatima);
    expect(seen).toMatchObject({ replacesPaymentId: paymentId, replacedByPaymentId: null, cashReturn: null });
    const visible = (user: string) => database.withIdentity(user, (tx) =>
      tx.execute(sql`SELECT payment_id FROM app.payment_replacements WHERE organization_id = ${gym.org}::uuid`));
    for (const [user, count] of [[gym.owner, 1], [gym.fatima, 1], [other.owner, 0]] as const) expect(await visible(user)).toHaveLength(count);
    expectDatabaseCode(await failure(database.withIdentityWrite(gym.owner, (tx) =>
      tx.execute(sql`DELETE FROM app.payment_replacements WHERE replaces_payment_id = ${paymentId}::uuid`))), '42501');
    await expect(admin`DELETE FROM app.payment_replacements WHERE replaces_payment_id = ${paymentId}`).rejects.toMatchObject({ code: '55000' });
  });

  const correction = (gym: Gym, paymentId: string, user?: string) => read(gym, `/payments/${paymentId}/correction`, user);
  const moveToRabat = (gym: Gym, memberId: string) =>
    send(gym, `/members/${memberId}/site`, { fromSiteId: gym.casa, toSiteId: gym.rabat }).expect(200);
  const listed = async (gym: Gym, paymentId: string, path = '/payments?view=ledger') =>
    ((await read(gym, path)).items as { id: string; correction: unknown }[]).find(({ id }) => id === paymentId)?.correction;

  it('says what a cancellation will undo, then what it undid, for each origin', async () => {
    const gym = await createGym(admin);
    const terms = { planId: gym.plan, planName: 'Mensuel', priceMinor: PRICE, ...DATES };
    const registered = await register(gym);
    const unpaid = await register(gym, 'later');
    const [memberId, membershipId] = [randomUUID(), randomUUID()];
    await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name) VALUES (${memberId},${gym.org},${gym.casa},'Lina','Fassi')`;
    await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES (${membershipId},${gym.org},${gym.casa},${memberId},${gym.plan},${DATES.startDate},${DATES.endDate})`;
    const settled = await send(gym, `/memberships/${membershipId}/settlement`, { price: '350.00', payment: 'cash' }).expect(201);
    for (const [paymentId, effect, replacement] of [
      [registered.paymentId, 'membership_cancelled', 'new'],
      [await collect(gym, unpaid.periodId), 'unpaid_again', 'same'],
      [String(settled.body.receipt.paymentId), 'period_cancelled', 'same'],
    ] as const) {
      expect(await correction(gym, paymentId)).toMatchObject({
        payment: { id: paymentId, reversal: null }, effect, terms, replacement: null, people: [],
      });
      await cancel(gym, paymentId).expect(201);
      const after = await correction(gym, paymentId);
      expect(after).toMatchObject({ payment: { cashReturn: { status: 'pending', dueMinor: PRICE } }, effect, terms });
      expect(after.replacement).toEqual({
        terms: replacement, blocked: null,
        plans: replacement === 'new' ? [{ id: gym.plan, name: 'Mensuel', price: '350.00', months: 1 }] : [],
      });
      expect(after.people).toEqual([
        { staffMembershipId: gym.ownerStaff, name: 'Karim', role: 'owner', self: true },
        { staffMembershipId: gym.fatimaStaff, name: 'Fatima', role: 'manager', self: false },
        { staffMembershipId: gym.hamzaStaff, name: 'Hamza', role: null, self: false },
      ]);
      await replace(gym, paymentId).expect(201);
      expect((await correction(gym, paymentId)).replacement).toBeNull();
    }
  });

  it('gives the reason when an old membership has an amount again or its dates moved, and the replacement is refused', async () => {
    const gym = await createGym(admin);
    const cancelledSettlement = async () => {
      const [memberId, membershipId] = [randomUUID(), randomUUID()];
      await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name) VALUES (${memberId},${gym.org},${gym.casa},'Lina','Fassi')`;
      await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
        VALUES (${membershipId},${gym.org},${gym.casa},${memberId},${gym.plan},${DATES.startDate},${DATES.endDate})`;
      const settle = (payment: 'cash' | 'later') =>
        send(gym, `/memberships/${membershipId}/settlement`, { price: '350.00', payment }).expect(201);
      const paymentId = String((await settle('cash')).body.receipt.paymentId);
      await cancel(gym, paymentId).expect(201);
      return { membershipId, paymentId, settle };
    };
    const owed = await cancelledSettlement();
    await owed.settle('later');
    const extended = await cancelledSettlement();
    await admin.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`UPDATE app.memberships SET end_date = '2027-01-05' WHERE id = ${extended.membershipId}`;
    });
    for (const [{ paymentId }, blocked] of [[owed, 'has_amount'], [extended, 'dates_changed']] as const) {
      expect((await correction(gym, paymentId)).replacement).toEqual({ terms: 'same', blocked, plans: [] });
      await replace(gym, paymentId).expect(409);
    }
    await replace(gym, extended.paymentId, { endDate: '2027-01-05' }).expect(409);
  });

  it('keeps the chains of one page apart', async () => {
    const gym = await createGym(admin);
    const [lower, higher] = [await planAt(gym, 300), await planAt(gym, 400)];
    const start = async () => {
      const { paymentId } = await register(gym);
      await cancel(gym, paymentId).expect(201);
      return paymentId;
    };
    const next = async (paymentId: string, terms: object) =>
      String((await replace(gym, paymentId, terms).expect(201)).body.payment.id);
    const [valid, waiting, lowered, twice, raised, returned] = [
      (await register(gym)).paymentId, await start(), await start(), await start(), await start(), await start(),
    ];
    const second = await next(lowered, lower);
    const middle = await next(twice, higher);
    await cancel(gym, middle).expect(201);
    const last = await next(middle, { ...lower, heldMinor: '40000' });
    const cancelledLast = await next(raised, higher);
    await cancel(gym, cancelledLast).expect(201);
    await completeReturn(gym, returned);

    const mark = (cashDueMinor: string, replacesPaymentId: string | null = null, replacedByPaymentId: string | null = null) =>
      ({ replacesPaymentId, replacedByPaymentId, cashDueMinor, cashReturnTracked: true });
    const expected = new Map([
      [valid, null], [waiting, mark(PRICE)], [lowered, mark('5000', null, second)], [second, mark('0', lowered)],
      [twice, mark('0', null, middle)], [middle, mark('10000', twice, last)], [last, mark('0', middle)],
      [raised, mark('0', null, cancelledLast)], [cancelledLast, mark('40000', raised)], [returned, mark('0')],
    ]);
    const page = async (path: string) => (await read(gym, path)).items as { id: string; correction: unknown }[];
    for (const path of ['/payments?view=ledger&limit=50', `/payments?view=ledger&limit=50&siteId=${gym.casa}`]) {
      expect(new Map((await page(path)).map((item) => [item.id, item.correction]))).toEqual(expected);
    }
    const reversed = await page('/payments?view=ledger&limit=50&reversal=reversed');
    expect(reversed).toHaveLength(7);
    for (const { id, correction: seen } of reversed) {
      expect(seen).toEqual(expected.get(id));
      expect(seen).toMatchObject({ cashDueMinor: (await read(gym, `/payments/${id}`)).cashReturn.dueMinor });
    }
    for (const { id } of reversed) {
      expect((await page(`/payments?view=ledger&limit=1&siteId=${gym.casa}&reversal=reversed&offset=${reversed.findIndex((item) => item.id === id)}`)))
        .toMatchObject([{ id, correction: expected.get(id) }]);
    }
  });

  it('says why a cancelled payment cannot be replaced', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    const unpaid = await register(gym, 'later');
    const first = await collect(gym, unpaid.periodId);
    await cancel(gym, first).expect(201);
    await collect(gym, unpaid.periodId);
    expect((await correction(gym, first)).replacement).toMatchObject({ terms: 'same', blocked: 'paid_again' });

    const archived = await register(gym);
    await cancel(gym, archived.paymentId).expect(201);
    await admin`UPDATE app.customers SET archived_at = now() WHERE id = ${archived.memberId}`;
    expect((await correction(gym, archived.paymentId)).replacement).toMatchObject({ terms: 'new', blocked: 'member_inactive' });

    for (const user of [gym.hamza, gym.fatima, other.owner]) {
      await memberApi(app, user, gym.org).get(`/payments/${first}/correction`).expect(403);
    }
    await memberApi(app, other.owner, other.org).get(`/payments/${first}/correction`).expect(404);
  });

  it('keeps the money at the site that received it when the member moved', async () => {
    const gym = await createGym(admin);
    const { memberId, paymentId } = await register(gym);
    await cancel(gym, paymentId).expect(201);
    await moveToRabat(gym, memberId);
    expect((await correction(gym, paymentId)).replacement).toMatchObject({ blocked: 'return_first' });
    await replace(gym, paymentId).expect(409);
    expect(await admin`SELECT 1 FROM app.payments WHERE organization_id = ${gym.org}`).toHaveLength(1);

    await completeReturn(gym, paymentId);
    expect((await correction(gym, paymentId)).replacement).toMatchObject({ blocked: null });
    const { body } = await replace(gym, paymentId, { heldMinor: '0' }).expect(201);
    const second = String(body.payment.id);
    await cancel(gym, second).expect(201);
    await completeReturn(gym, second, { staffMembershipId: gym.rabatStaff });
    expect((await movements(admin, gym)).map(({ site, amount }) => ({ site, amount }))).toEqual([
      { site: gym.casa, amount: PRICE }, { site: gym.casa, amount: `-${PRICE}` },
      { site: gym.rabat, amount: PRICE }, { site: gym.rabat, amount: `-${PRICE}` },
    ]);

    const links = (user: string) => database.withIdentity(user, (tx) =>
      tx.execute(sql`SELECT 1 FROM app.payment_replacements WHERE organization_id = ${gym.org}::uuid`));
    expect(await read(gym, `/payments/${paymentId}`, gym.fatima)).toMatchObject({ replacedByPaymentId: null, cashReturn: null });
    await memberApi(app, gym.fatima, gym.org).get(`/payments/${second}`).expect(404);
    expect(await links(gym.fatima)).toHaveLength(0);
    expect(await read(gym, `/payments/${second}`, gym.nadia)).toMatchObject({ replacesPaymentId: paymentId, cashReturn: null });
    expect(await links(gym.nadia)).toHaveLength(1);
  });

  it.each([true, false])('replaces a payment cancelled before returns were saved (money noted as given back: %s)', async (noted) => {
    const gym = await createGym(admin);
    const { paymentId } = await register(gym);
    await cancel(gym, paymentId).expect(201);
    await admin.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`UPDATE app.payment_reversals SET cash_return_tracked = false WHERE payment_id = ${paymentId}`;
    });
    expect((await correction(gym, paymentId)).payment.cashReturn).toMatchObject({ status: 'not_recorded', dueMinor: PRICE });
    expect(await listed(gym, paymentId)).toMatchObject({ cashDueMinor: PRICE, cashReturnTracked: false });
    if (noted) await completeReturn(gym, paymentId);
    const { body } = await replace(gym, paymentId, { heldMinor: noted ? '0' : PRICE }).expect(201);
    expect(body.replaced.cashReturn).toMatchObject({ status: noted ? 'returned' : 'none', heldMinor: PRICE, dueMinor: '0' });
    expect(await cashOf(gym, String(body.payment.id))).toEqual(noted ? [PRICE] : []);
  });

  it('AC3 and AC11 mark the payments in the owner lists until the money is given back', async () => {
    const gym = await createGym(admin);
    const { memberId, paymentId } = await register(gym);
    const everywhere = async (id: string) => {
      const [first, ...others] = await Promise.all([
        '/payments?view=ledger', `/payments?view=ledger&siteId=${gym.casa}`, `/payments?memberId=${memberId}`,
      ].map((path) => listed(gym, id, path)));
      for (const other of others) expect(other).toEqual(first);
      return first;
    };
    expect(await everywhere(paymentId)).toBeNull();
    await cancel(gym, paymentId).expect(201);
    const pending = { replacesPaymentId: null, replacedByPaymentId: null, cashDueMinor: PRICE, cashReturnTracked: true };
    expect(await everywhere(paymentId)).toEqual(pending);
    const { body } = await replace(gym, paymentId, await planAt(gym, 300)).expect(201);
    const second = String(body.payment.id);
    expect(await everywhere(paymentId)).toEqual({ ...pending, replacedByPaymentId: second, cashDueMinor: '5000' });
    expect(await everywhere(second)).toEqual({ ...pending, replacesPaymentId: paymentId, cashDueMinor: '0' });
    await completeReturn(gym, paymentId, { amountMinor: '5000' });
    expect(await everywhere(paymentId)).toMatchObject({ cashDueMinor: '0' });
    const staff = (await read(gym, `/payments?memberId=${memberId}`, gym.fatima)).items as { correction: unknown }[];
    expect(staff.map((item) => item.correction)).toEqual([null, null]);
  });

  describe('totals of the day', () => {
    const totals = async (gym: Gym) => {
      const caisse = await read(gym, '/payments/summary');
      const ready = (value: boolean) => admin`UPDATE app.dashboard_cash_site_state SET ready = ${value} WHERE organization_id = ${gym.org}`;
      await ready(false);
      try {
        expect(await read(gym, '/payments/summary')).toEqual(caisse);
      } finally {
        await ready(true);
      }
      return caisse;
    };
    const paidTwoDaysAgo = async (gym: Gym) => {
      const { periodId } = await register(gym, 'later');
      return { periodId, paymentId: await payDaysAgo(admin, gym, periodId, 2) };
    };
    const firstDay = (paymentId: string) => admin`SELECT (daily.net_count + daily.cancelled_later_count)::text AS count,
        (daily.net_amount_minor + daily.cancelled_later_amount_minor - daily.prior_reversed_amount_minor)::text AS net
      FROM app.payments payment JOIN app.sites site ON site.id = payment.collected_site_id
      JOIN app.dashboard_cash_daily daily ON daily.site_id = site.id AND daily.collector_auth_user_id = payment.recorded_by_auth_user_id
        AND daily.event_day = (payment.received_at AT TIME ZONE site.timezone)::date
      WHERE payment.id = ${paymentId}`;

    it('AC1 brings the day back to zero when the payment is cancelled the same day', async () => {
      const gym = await createGym(admin);
      const { paymentId } = await register(gym);
      expect((await totals(gym)).today).toEqual({ count: 1, netAmountMinor: PRICE, reversedCount: 0, reversedAmountMinor: '0' });
      await cancel(gym, paymentId).expect(201);
      expect((await totals(gym)).today).toEqual({ count: 0, netAmountMinor: '0', reversedCount: 1, reversedAmountMinor: PRICE });
    });

    it('AC1 leaves the first day as it was and shows the minus on the day of the cancellation', async () => {
      const gym = await createGym(admin);
      const { periodId, paymentId } = await paidTwoDaysAgo(gym);
      const before = await firstDay(paymentId);
      expect(before).toEqual([{ count: '1', net: PRICE }]);

      await cancel(gym, paymentId).expect(201);

      const minus = { count: 0, netAmountMinor: '0', signedNetAmountMinor: `-${PRICE}`, reversedCount: 1, reversedAmountMinor: PRICE };
      const caisse = await totals(gym);
      expect(await firstDay(paymentId)).toEqual(before);
      expect(caisse.today).toEqual(minus);
      expect(caisse.sites).toMatchObject([{ siteId: gym.casa, today: minus }]);
      expect(caisse.collectors).toMatchObject([{ collectorId: gym.hamza, today: minus }]);

      await collect(gym, periodId);
      expect((await totals(gym)).today).toEqual({ count: 1, netAmountMinor: '0', reversedCount: 1, reversedAmountMinor: PRICE });
    });

    it('AC6 keeps the totals right when a cancellation and a new payment arrive together', async () => {
      const gym = await createGym(admin);
      const { paymentId } = await paidTwoDaysAgo(gym);
      const [cancelled, registered] = await Promise.all([
        cancel(gym, paymentId),
        send(gym, '/members/register-and-collect', {
          siteId: gym.casa, firstName: 'Nora', lastName: 'Alami', planId: gym.plan, price: '350.00', payment: 'cash', ...DATES,
        }, { target: secondApp, user: gym.hamza }),
      ]);
      expect([cancelled.status, registered.status]).toEqual([201, 201]);
      expect((await totals(gym)).today).toEqual({ count: 1, netAmountMinor: '0', reversedCount: 1, reversedAmountMinor: PRICE });
      expect(await firstDay(paymentId)).toEqual([{ count: '1', net: PRICE }]);
    });
  });
});

describe('the migration on a gym that already cancelled payments', () => {
  let harness: CustomerPostgresHarness;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'cluster', throughVersion: PREVIOUS_VERSION });
  }, 180_000);

  afterAll(async () => harness?.close());

  it('AC21 gives each payment one received movement, changes no older cancellation, and uses the saved origin next', async () => {
    const { admin } = harness;
    const gym = await createGym(admin);
    const sale = async () => {
      const [member, membership, period, payment] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      await admin.begin(async (tx) => {
        await tx`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name) VALUES (${member},${gym.org},${gym.casa},'Lina','Fassi')`;
        await tx`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
          VALUES (${membership},${gym.org},${gym.casa},${member},${gym.plan},${DATES.startDate},${DATES.endDate})`;
        await tx`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status)
          VALUES (${period},${gym.org},${gym.casa},${member},${membership},${DATES.startDate},'2027-01-01',${DATES.startDate},35000,'expected')`;
        await tx`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
          VALUES (${payment},${gym.org},${period},35000,now(),${gym.hamza},${gym.casa})`;
        await tx`INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id) VALUES (${gym.org},${period},${payment})`;
      });
      return { membership, period, payment };
    };
    const reverse = (payment: string) => admin`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason)
      VALUES (${gym.org},${payment},${gym.owner},'Erreur')`;
    const [older, kept] = [await sale(), await sale()];
    await reverse(older.payment);
    const before = await membershipState(admin, older.membership);
    expect(before).toMatchObject({ membership: 'active', period: 'expected', origin: 'collected', paid: false });

    await applyCustomerMigrations(admin, { afterVersion: PREVIOUS_VERSION, throughVersion: MOVEMENTS_VERSION });

    expect(await membershipState(admin, older.membership)).toEqual(before);
    expect(new Set((await movements(admin, gym)).map((row) => JSON.stringify(row)))).toEqual(new Set([older, kept].map(({ payment }) =>
      JSON.stringify({ kind: 'received', amount: PRICE, person: gym.hamza, recorder: gym.hamza, source: null, site: gym.casa, payment }))));
    const tracked = () => admin`SELECT cash_return_tracked AS tracked FROM app.payment_reversals WHERE organization_id = ${gym.org} ORDER BY reversed_at`;
    expect(await tracked()).toEqual([{ tracked: false }]);

    await reverse(kept.payment);
    expect(await tracked()).toEqual([{ tracked: false }, { tracked: true }]);
    expect(await membershipState(admin, kept.membership)).toMatchObject({ membership: 'cancelled', period: 'cancelled' });

    const again = randomUUID();
    await admin`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
      VALUES (${again},${gym.org},${older.period},35000,now(),${gym.owner},${gym.casa})`;
    await admin`INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id) VALUES (${gym.org},${older.period},${again})`;
    await reverse(again);
    expect(await membershipState(admin, older.membership)).toEqual(before);
  });
});

describe('the totals migration on a gym that already cancelled payments', () => {
  let harness: CustomerPostgresHarness;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'cluster', throughVersion: MOVEMENTS_VERSION });
  }, 180_000);

  afterAll(async () => harness?.close());

  it('fills the older cancellations, keeps the numbers of the previous API and waits for the rebuild of other sites', async () => {
    const { admin } = harness;
    const [gym, unready] = [await createGym(admin), await createGym(admin)];
    const pay = async (place: Gym, daysAgo: number) => {
      const [member, membership, period] = [randomUUID(), randomUUID(), randomUUID()];
      await admin.begin(async (tx) => {
        await tx`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name) VALUES (${member},${place.org},${place.casa},'Lina','Fassi')`;
        await tx`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
          VALUES (${membership},${place.org},${place.casa},${member},${place.plan},${DATES.startDate},${DATES.endDate})`;
        await tx`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status)
          VALUES (${period},${place.org},${place.casa},${member},${membership},${DATES.startDate},'2027-01-01',${DATES.startDate},35000,'expected')`;
      });
      return payDaysAgo(admin, place, period, daysAgo);
    };
    const reverse = (place: Gym, payment: string) => admin`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason)
      VALUES (${place.org},${payment},${place.owner},'Erreur')`;
    await admin`UPDATE app.dashboard_cash_site_state SET ready = false WHERE organization_id = ${unready.org}`;
    for (const place of [gym, unready]) {
      for (const daysAgo of [0, 2, 2, 9]) await reverse(place, await pay(place, daysAgo));
      await pay(place, 0);
      await pay(place, 2);
    }

    const previousColumns = (place: Gym) => admin`SELECT event_day::text AS day, collector_auth_user_id AS collector, net_count, net_amount_minor,
        reversed_count, reversed_amount_minor
      FROM app.dashboard_cash_daily WHERE organization_id = ${place.org} ORDER BY event_day`;
    const newColumns = (place: Gym) => admin`SELECT (now() AT TIME ZONE site.timezone)::date - daily.event_day AS ago,
        cancelled_later_count::text AS count, cancelled_later_amount_minor::text AS later, prior_reversed_amount_minor::text AS prior
      FROM app.dashboard_cash_daily daily JOIN app.sites site ON site.id = daily.site_id
      WHERE daily.organization_id = ${place.org} ORDER BY daily.event_day`;
    const before = await previousColumns(gym);
    expect(before).toHaveLength(3);

    await applyCustomerMigrations(admin, { afterVersion: MOVEMENTS_VERSION, throughVersion: DAY_TOTALS_VERSION });

    const expected = [
      { ago: 9, count: '1', later: '35000', prior: '0' },
      { ago: 2, count: '2', later: '70000', prior: '0' },
      { ago: 0, count: '0', later: '0', prior: '105000' },
    ];
    expect(await previousColumns(gym)).toEqual(before);
    expect(await newColumns(gym)).toEqual(expected);
    expect(await newColumns(unready)).toEqual([]);
    for (const place of [gym, unready]) {
      await admin`SELECT private.rebuild_dashboard_cash_site(${place.org}, ${place.casa})`;
      expect(await newColumns(place)).toEqual(expected);
    }
    expect(await previousColumns(gym)).toEqual(before);

    await reverse(gym, await pay(gym, 9));
    expect(await newColumns(gym)).toEqual([
      { ago: 9, count: '2', later: '70000', prior: '0' },
      expected[1],
      { ago: 0, count: '0', later: '0', prior: '140000' },
    ]);
  });
});
