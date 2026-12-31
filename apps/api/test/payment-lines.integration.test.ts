import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import { addCalendarDays } from '../src/payments/calendar.js';
import { insuranceWindow } from '../src/insurance/insurance-window.js';
import { cashierRolePreset } from '../src/staff-roles/cashier-role-preset.js';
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

  it('finds only a full receipt or a selected member, respecting live site and role access and cancellation', async () => {
    const gym = await createGym(admin), other = await createGym(admin);
    const saved = await send(gym, '/members/register-and-collect', registration(gym,'cash',{phone:'+212612345678'})).expect(201);
    const remote = await send(gym, '/members/register-and-collect', registration(gym,'cash',{siteId:gym.rabat,lastName:'Autre'})).expect(201);
    const memberId = saved.body.member.id;
    const search = (actor: string, query: string, org = gym.org) => memberApi(app,actor,org).get('/receipts?' + query);
    const owner = await search(gym.owner,'number=100').expect(200);
    expect(owner.body).toMatchObject({items:[{receiptNumber:'100',memberId,amountMinor:'30000',memberName:'Salma Idrissi',lines:[{kind:'membership',amountMinor:'30000',quantity:1}],phone:'+212612345678'}],nextBefore:null});
    expect((await search(gym.manager,'number=100').expect(200)).body.items).toHaveLength(1);
    const unknown = await search(gym.manager,'number=999').expect(200);
    expect((await search(gym.manager,'number=' + remote.body.receipt.receiptNumber).expect(200)).body).toEqual(unknown.body);
    for (const query of ['','number=10','date=2026-12-01','number=100&number=101','number=100&memberId='+memberId])
      await search(gym.owner,query).expect(400);
    await search(other.owner,'number=100').expect(403);
    expect((await search(gym.owner,'memberId='+memberId).expect(200)).body.items).toHaveLength(1);
    const actor=randomUUID(), role=randomUUID(), staff=randomUUID();
    await admin`INSERT INTO auth.users(id) VALUES (${actor})`;
    await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${gym.org},'Recherche reçus',1)`;
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${role},'members.read')`;
    await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,custom_role_id) VALUES (${staff},${gym.org},${actor},NULL,${role})`;
    await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES (${gym.org},${staff},${gym.casa})`;
    await search(actor,'number=100').expect(403);
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${role},'receipts.find')`;
    expect((await search(actor,'number=100').expect(200)).body.items).toHaveLength(1);
    await memberApi(app,actor,gym.org).get('/payments?limit=10&offset=0').expect(403);
    await admin`DELETE FROM app.staff_role_permissions WHERE staff_role_id=${role} AND permission_key='members.read'`;
    await search(actor,'memberId='+memberId).expect(403);
    expect((await search(actor,'number=100').expect(200)).body.items[0].phone).toBeNull();
    await send(gym,'/payments/'+saved.body.receipt.paymentId+'/reversals',{reason:'Secret motif interne'}).expect(201);
    const cancelled=(await search(actor,'number=100').expect(200)).body.items[0];
    expect(cancelled.cancelledAt).toBeTruthy();
    expect(JSON.stringify(cancelled)).not.toContain('Secret motif interne');
  });

  it('shows every line of a receipt, its replacement, and no phone after the member moved away', async () => {
    const gym = await createGym(admin);
    const search = async (user: string, query: string) => (await memberApi(app, user, gym.org).get(`/receipts?${query}`).expect(200)).body;
    const { member, period } = await createPeriod(admin, gym);
    await payWithLines(admin, gym, 30000, { period }, [
      { kind: 'membership', amount: 20000, period, label: 'Mensuel' }, { kind: 'discount', amount: -5000, label: 'Réduction' },
      { kind: 'insurance', amount: 10000, label: 'Assurance' }, { kind: 'fee', amount: 5000, label: 'Inscription' },
    ]);
    const [detailed] = (await search(gym.owner, 'number=100')).items;
    expect(detailed).toMatchObject({ amountMinor: '30000', membershipPaid: true });
    expect(detailed.lines.map(({ kind, amountMinor }: { kind: string; amountMinor: string }) => [kind, amountMinor]))
      .toEqual([['membership', '20000'], ['discount', '-5000'], ['insurance', '10000'], ['fee', '5000']]);

    const paid = await send(gym, '/members/register-and-collect', registration(gym, 'cash', { phone: '+212612345678' })).expect(201);
    await send(gym, `/payments/${paid.body.receipt.paymentId}/reversals`, { reason: 'Erreur' }).expect(201);
    await send(gym, `/payments/${paid.body.receipt.paymentId}/replacements`,
      { planId: gym.paid, price: '300.00', heldMinor: '30000', ...DATES }).expect(201);
    const [cancelled] = (await search(gym.manager, 'number=101')).items;
    expect(cancelled).toMatchObject({ replacementNumber: '102', phone: '+212612345678' });
    expect(cancelled.cancelledAt).toBeTruthy();

    await admin`UPDATE app.customers SET site_id=${gym.rabat} WHERE id=${paid.body.member.id}`;
    expect((await search(gym.manager, 'number=102')).items).toMatchObject([{ receiptNumber: '102', phone: null }]);
    expect(await search(gym.manager, `memberId=${paid.body.member.id}`)).toEqual({ items: [], nextBefore: null });
    expect((await search(gym.owner, `memberId=${paid.body.member.id}`)).items).toHaveLength(2);

    for (let index = 0; index < 25; index += 1) {
      await payWithLines(admin, gym, 1000, { member }, [{ kind: 'fee', amount: 1000, label: 'Casier' }]);
    }
    const first = await search(gym.manager, `memberId=${member}`);
    expect(first.items).toHaveLength(25);
    expect(first.nextBefore).toBe('103');
    expect(await search(gym.manager, `memberId=${member}&before=103`)).toMatchObject({ items: [{ receiptNumber: '100' }], nextBefore: null });
  });

  it('numbers every gym from 100 and keeps receipt names through retries, changes and cancellation', async () => {
    const gym = await createGym(admin), other = await createGym(admin);
    await admin`UPDATE app.staff_memberships SET display_name='Karim' WHERE organization_id=${gym.org} AND auth_user_id=${gym.owner}`;
    const key = randomUUID(), original = registration(gym,'cash');
    const first = await send(gym,'/members/register-and-collect',original,key).expect(201);
    const separate = await send(other,'/members/register-and-collect',registration(other,'cash')).expect(201);
    expect(first.body.receipt).toMatchObject({ receiptNumber:'100', gymName:'Lines gym', collectorName:'Karim', member:{fullName:'Salma Idrissi'},site:{name:'Casa'},plan:{name:'Mensuel'} });
    expect(separate.body.receipt.receiptNumber).toBe('100');
    await admin`UPDATE app.organizations SET name='Nouvelle salle' WHERE id=${gym.org}`;
    await admin`UPDATE app.sites SET name='Nouveau site' WHERE id=${gym.casa}`;
    await admin`UPDATE app.customers SET full_name='Nouveau membre' WHERE id=${first.body.member.id}`;
    await admin`UPDATE app.membership_plans SET name='Nouvelle formule' WHERE id=${gym.paid}`;
    await admin`UPDATE app.staff_memberships SET display_name='Nouveau collecteur' WHERE organization_id=${gym.org} AND auth_user_id=${gym.owner}`;
    const retry = await send(gym,'/members/register-and-collect',original,key).expect(201);
    expect(retry.body.receipt).toMatchObject({ receiptNumber:'100',gymName:'Lines gym',collectorName:'Karim',member:{fullName:'Salma Idrissi'},site:{name:'Casa'},plan:{name:'Mensuel'} });
    await send(gym,`/payments/${first.body.receipt.paymentId}/reversals`,{reason:'Erreur'}).expect(201);
    const next=await send(gym,'/members/register-and-collect',registration(gym,'cash',{lastName:'Autre'})).expect(201);
    expect(next.body.receipt.receiptNumber).toBe('101');
    expect(await admin`SELECT receipt_number::text AS number FROM app.payment_receipts WHERE organization_id=${gym.org} ORDER BY receipt_number`).toEqual([{number:'100'},{number:'101'}]);
    await refused(database.withIdentityWrite(gym.owner,tx=>tx.execute(sql`UPDATE app.payment_receipts SET receipt_number=999 WHERE organization_id=${gym.org}::uuid`)),'42501');
    const foreign = await database.withIdentity(other.owner,tx=>tx.execute(sql`SELECT receipt_number FROM app.payment_receipts WHERE organization_id=${gym.org}::uuid`));
    expect(foreign).toEqual([]);
  });

  it('names a member saved with a full name only on the receipt, its replay and after a rename', async () => {
    const gym = await createGym(admin);
    const key = randomUUID();
    const body = registration(gym, 'cash', { firstName: undefined, lastName: undefined, fullName: 'Salma Idrissi' });
    const names = { fullName: 'Salma Idrissi', firstName: 'Salma Idrissi', lastName: '' };
    const first = await send(gym, '/members/register-and-collect', body, key).expect(201);
    expect(first.body.receipt.member).toMatchObject(names);
    expect((await send(gym, '/members/register-and-collect', body, key).expect(201)).body.receipt.member).toMatchObject(names);
    await admin`UPDATE app.customers SET full_name='Nouveau nom' WHERE id=${first.body.member.id}`;
    expect((await send(gym, '/members/register-and-collect', body, key).expect(201)).body.receipt.member).toMatchObject(names);
  });

  it('shows a receipt in the database only to staff who can read its payment', async () => {
    const gym = await createGym(admin);
    const hire = async (permissions: readonly string[]) => {
      const [user, role, staff] = [randomUUID(), randomUUID(), randomUUID()];
      await admin`INSERT INTO auth.users(id) VALUES (${user})`;
      await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${gym.org},${`Role ${role}`},1)`;
      for (const permission of permissions) {
        await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${role},${permission})`;
      }
      await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,custom_role_id)
        VALUES (${staff},${gym.org},${user},NULL,${role})`;
      await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES (${gym.org},${staff},${gym.casa})`;
      return user;
    };
    const cashier = await hire(['members.read', 'payments.collect']);
    const reception = await hire(['members.read']);
    const [first, second, elsewhere] = [await createPeriod(admin, gym), await createPeriod(admin, gym), await createPeriod(admin, gym, gym.rabat)];
    const inCasa = [
      await admin.begin((tx) => payOldWay(tx, gym, first.period)),
      await admin.begin((tx) => payOldWay(tx, gym, second.period, { collector: cashier })),
    ];
    const inRabat = await admin.begin((tx) => payOldWay(tx, gym, elsewhere.period, { site: gym.rabat }));
    const visible = async (user: string) => {
      const [row] = await database.withIdentity(user, (tx) => tx.execute<{ receipts: string[]; payments: string[] }>(sql`SELECT
        to_jsonb(ARRAY(SELECT payment_id::text FROM app.payment_receipts WHERE organization_id = ${gym.org}::uuid ORDER BY 1)) AS receipts,
        to_jsonb(ARRAY(SELECT id::text FROM app.payments WHERE organization_id = ${gym.org}::uuid ORDER BY 1)) AS payments`));
      return row;
    };
    const everything = [...inCasa, inRabat].sort();
    expect(await visible(gym.owner)).toEqual({ receipts: everything, payments: everything });
    expect(await visible(cashier)).toEqual({ receipts: [...inCasa].sort(), payments: [...inCasa].sort() });
    expect(await visible(reception)).toEqual({ receipts: [], payments: [] });
  });

  it('allocates twenty distinct numbers for parallel payments and rolls back a refused payment', async () => {
    const gym=await createGym(admin);
    const periods=[];
    for(let index=0;index<20;index++) periods.push((await createPeriod(admin,gym)).period);
    const started=performance.now();
    await Promise.all(periods.map(periodId=>send(gym,'/payments',{periodId,amountMinor:'30000'}).expect(201)));
    const elapsed=performance.now()-started;
    console.log(`receipt allocator: 20 parallel payments in ${elapsed.toFixed(1)} ms`);
    expect(await admin`SELECT receipt_number::int AS number FROM app.payment_receipts WHERE organization_id=${gym.org} ORDER BY receipt_number`)
      .toEqual(Array.from({length:20},(_,index)=>({number:100+index})));
    const target=await createPeriod(admin,gym);
    const invalid=randomUUID();
    await refused(admin.begin(async tx=>{
      await tx`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,line_count,received_at,recorded_by_auth_user_id,collected_site_id)
        VALUES (${invalid},${gym.org},${target.period},30000,1,now(),${gym.owner},${gym.casa})`;
      await addLines(tx,gym,invalid,[{kind:'membership',amount:100,period:target.period}]);
    }),'23514');
    expect(await admin`SELECT receipt_number FROM app.payment_receipts WHERE payment_id=${invalid}`).toEqual([]);
    const valid=await payOldWay(admin,gym,target.period);
    expect(await admin`SELECT receipt_number::int AS number FROM app.payment_receipts WHERE payment_id=${valid}`).toEqual([{number:120}]);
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

  it('quotes before collecting required insurance, preserves free and unpaid membership semantics, and repeats safely', async () => {
    const gym = await createGym(admin);
    const old = await send(gym, '/members/register-and-collect', registration(gym, 'later')).expect(201);
    await admin`INSERT INTO app.organization_insurance_settings(organization_id,enabled,kind,price_minor,required)
      VALUES (${gym.org},true,'yearly',10000,true)`;
    const confirm = async (body: object, expectedMinor: string) => {
      const key = randomUUID();
      const preview = await send(gym, '/members/register-and-collect', { ...body, includeInsurance: false }, key).expect(200);
      const confirmation = preview.body.membershipChanged.insuranceConfirmation;
      expect(confirmation.quote.totalMinor).toBe(expectedMinor);
      expect(confirmation.insurance).toMatchObject({ required: true, selected: true, priceMinor: '10000' });
      const request = { ...body, includeInsurance: true, insuranceVersion: confirmation.version };
      const saved = await send(gym, '/members/register-and-collect', request, key).expect(201);
      const replayed = await send(gym, '/members/register-and-collect', request, key).expect(201);
      expect(replayed.body.receipt.paymentId).toBe(saved.body.receipt.paymentId);
      expect(saved.body.receipt.amountMinor).toBe(expectedMinor);
      return saved.body;
    };
    const paid = await confirm(registration(gym, 'cash', { lastName: 'Paid' }), '40000');
    const free = await confirm(registration(gym, 'cash', { lastName: 'Free', planId: gym.free, price: '0.00' }), '10000');
    const later = await confirm(registration(gym, 'later', { lastName: 'Later' }), '10000');
    expect(paid.receipt.insurance.membershipPaid).toBe(true);
    expect(free.receipt.insurance.membershipPaid).toBe(false);
    expect(later.receipt.insurance.membershipPaid).toBe(false);
    expect(await linesOf(admin, paid.receipt.paymentId)).toMatchObject([{ kind: 'membership', amount: '30000' }, { kind: 'insurance', amount: '10000' }]);
    for (const row of [free, later]) expect(await linesOf(admin, row.receipt.paymentId)).toMatchObject([{ kind: 'insurance', amount: '10000' }]);
    expect(await admin`SELECT membership_period_id AS period FROM app.period_settlements WHERE organization_id = ${gym.org}`)
      .toEqual([{ period: paid.periodId }]);
    const renewed = await send(gym, `/membership-deadlines/${paid.membership.id}/renewal`, {
      planId: gym.paid, price: '300.00', payment: 'cash', ...NEXT_DATES, includeInsurance: false,
    }).expect(201);
    expect(renewed.body.receipt.amountMinor).toBe('30000');
    expect(renewed.body.receipt.insurance).toBeUndefined();
    const payable = await memberApi(app, gym.owner, gym.org).get(`/membership-periods/${old.body.periodId}/checkout`).expect(200);
    expect(payable.body.period.insuranceDue).toBe(true);
    expect(payable.body.quote.totalMinor).toBe('30000');
    const previousDebt = await send(gym, '/payments', { periodId: old.body.periodId, amountMinor: '30000' }).expect(201);
    expect(previousDebt.body.amountMinor).toBe('30000');
    expect((await memberApi(app, gym.owner, gym.org).get('/members?insurance=due&include=membership-summary&limit=10&offset=0').expect(200)).body.items
      .map((member: { id: string }) => member.id)).toContain(old.body.member.id);
    const standaloneKey = randomUUID();
    const standaloneRequest = { memberId: old.body.member.id, siteId: gym.casa };
    const standalone = await send(gym, '/payments/insurance', standaloneRequest, standaloneKey).expect(200);
    expect(standalone.body.quote).toMatchObject({ priceMinor: '10000' });
    const confirmed = { ...standaloneRequest, quoteVersion: standalone.body.quote.version };
    const collected = await send(gym, '/payments/insurance', confirmed, standaloneKey).expect(201);
    expect((await send(gym, '/payments/insurance', confirmed, standaloneKey).expect(201)).body.receipt).toEqual(collected.body.receipt);
    expect(await linesOf(admin, collected.body.receipt.paymentId)).toMatchObject([{ kind: 'insurance', amount: '10000' }]);
    const ledger = await memberApi(app, gym.owner, gym.org).get('/payments?view=ledger&limit=20&offset=0').expect(200);
    expect(ledger.body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: collected.body.receipt.paymentId, membershipId: null, insuranceAmountMinor: '10000' }),
      expect.objectContaining({ id: paid.receipt.paymentId, insuranceAmountMinor: '10000' }),
    ]));
    await send(gym, `/payments/${collected.body.receipt.paymentId}/reversals`, { reason: 'Erreur' }).expect(201);
    const { cancelledAt, ...kept } = (await send(gym, '/payments/insurance', confirmed, standaloneKey).expect(201)).body.receipt;
    expect(kept).toEqual(collected.body.receipt);
    expect(Number.isFinite(Date.parse(cancelledAt))).toBe(true);
  });

  it('collects selected fees in one payment, preserves snapshots, and permits a cancelled once fee again', async () => {
    const gym = await createGym(admin);
    const once = randomUUID(), keyFee = randomUUID();
    await admin`INSERT INTO app.organization_fees(id,organization_id,name,price_minor,required,repeatable,active)
      VALUES (${once},${gym.org},'Inscription',5000,true,false,true),(${keyFee},${gym.org},'Casier',3000,false,true,true)`;
    const register = registration(gym, 'cash', { feeSelections: [] });
    const key = randomUUID();
    const preview = await send(gym, '/members/register-and-collect', register, key).expect(200);
    const terms = preview.body.membershipChanged.feeConfirmation;
    expect(terms.choices).toEqual(expect.arrayContaining([expect.objectContaining({ id: once, required: true }), expect.objectContaining({ id: keyFee, repeatable: true })]));
    const body = { ...register, feeSelections: [{ id: once, quantity: 1 }, { id: keyFee, quantity: 2 }], feeVersion: terms.version, feeAmountMinor: '11000' };
    const saved = await send(gym, '/members/register-and-collect', body, key).expect(201);
    expect(saved.body.receipt).toMatchObject({ amountMinor: '41000', membershipPaid: true });
    expect(await linesOf(admin, saved.body.receipt.paymentId)).toHaveLength(3);
    expect((await send(gym, '/members/register-and-collect', body, key).expect(201)).body.receipt).toEqual(saved.body.receipt);
    const target = { memberId: saved.body.member.id, siteId: gym.casa, feeSelections: [] };
    const quote = await send(gym, '/payments/fees', target).expect(200);
    expect(quote.body.feeConfirmation.choices.map((fee: { id: string }) => fee.id)).toEqual([keyFee]);
    await admin`UPDATE app.organization_fees SET price_minor=4000,name='Clé' WHERE id=${keyFee}`;
    expect(await admin`SELECT name,quantity,unit_minor::text AS price FROM app.member_fee_payments WHERE fee_id=${keyFee}`).toEqual([{ name: 'Casier', quantity: 2, price: '3000' }]);
    await send(gym, `/payments/${saved.body.receipt.paymentId}/reversals`, { reason: 'Erreur' }).expect(201);
    const refreshed = await send(gym, '/payments/fees', target).expect(200);
    expect(refreshed.body.feeConfirmation.choices).toEqual(expect.arrayContaining([expect.objectContaining({ id: once, required: false })]));
    const purchase = { ...target, feeSelections: [{ id: once, quantity: 1 }], feeVersion: refreshed.body.feeConfirmation.version, feeAmountMinor: '5000' };
    const purchaseKeys = [randomUUID(), randomUUID()];
    const results = await Promise.all(purchaseKeys.map(key => send(gym, '/payments/fees', purchase, key)));
    expect(results.filter(result => result.status === 201)).toHaveLength(1);
    expect(await admin`SELECT count(*)::int AS count FROM app.member_fee_payments WHERE fee_id=${once} AND cancelled_at IS NULL`).toEqual([{ count: 1 }]);
    const profile = await memberApi(app,gym.owner,gym.org).get(`/members/${saved.body.member.id}?include=profile`).expect(200);
    expect(profile.body.feeHistory.items).toHaveLength(3);
    const totals = await memberApi(app,gym.owner,gym.org).get('/fees/totals?limit=25&offset=0').expect(200);
    expect(totals.body.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: once,totalMinor:'5000' })]));
    await memberApi(app,gym.manager,gym.org).get('/fees/totals?limit=25&offset=0').expect(403);
    const won = results.findIndex(result => result.status === 201);
    await send(gym, `/payments/${results[won].body.receipt.id}/reversals`, { reason: 'Erreur' }).expect(201);
    const replayed = await send(gym, '/payments/fees', purchase, purchaseKeys[won]).expect(201);
    expect(replayed.body.receipt).toMatchObject({ id: results[won].body.receipt.id, reversal: { reversedAt: expect.any(String) } });
  });

  it('keeps the promotion when fees are added, and hides the details from staff of an old site', async () => {
    const gym = await createGym(admin);
    const [offer, fee] = [randomUUID(), randomUUID()];
    await admin`INSERT INTO app.organization_fees(id,organization_id,name,price_minor,required,repeatable)
      VALUES (${fee},${gym.org},'Inscription',5000,true,true)`;
    await admin`INSERT INTO app.organization_insurance_settings(organization_id,enabled,kind,price_minor,required)
      VALUES (${gym.org},true,'yearly',10000,true)`;
    await admin`INSERT INTO app.offers(id,organization_id,name,audience,reduction,amount_minor,starts_on)
      VALUES (${offer},${gym.org},'Rentrée','all','price',25000,'2026-01-01')`;
    await admin`INSERT INTO app.offer_plans(organization_id,offer_id,membership_plan_id) VALUES (${gym.org},${offer},${gym.paid})`;
    const base = { ...registration(gym, 'cash'), includeInsurance: false, feeSelections: [] };
    const first = (await send(gym, '/members/register-and-collect', base).expect(200)).body.membershipChanged;
    const reduced = first.offers.find(({ id }: { id: string }) => id === offer);
    const chosen = { ...base, offerId: offer, quoteVersion: reduced.quote.version };
    const quoted = (await send(gym, '/members/register-and-collect', chosen).expect(200)).body.membershipChanged;
    expect(quoted).toMatchObject({ offerId: offer, quote: { totalMinor: '25000' }, offers: [expect.objectContaining({ id: offer })] });
    const saved = (await send(gym, '/members/register-and-collect', {
      ...chosen, includeInsurance: true, insuranceVersion: quoted.insuranceConfirmation.version,
      feeSelections: [{ id: fee, quantity: 1 }], feeVersion: quoted.feeConfirmation.version, feeAmountMinor: '5000',
    }).expect(201)).body;
    expect(saved.receipt).toMatchObject({ amountMinor: '40000', membershipPaid: true });

    const target = { memberId: saved.member.id, siteId: gym.casa };
    const choices = (await send(gym, '/payments/fees', { ...target, feeSelections: [] }).expect(200)).body.feeConfirmation;
    const alone = (await send(gym, '/payments/fees', {
      ...target, feeSelections: [{ id: fee, quantity: 2 }], feeVersion: choices.version, feeAmountMinor: '10000',
    }).expect(201)).body.receipt;
    await admin`UPDATE app.customers SET site_id = ${gym.rabat} WHERE id = ${saved.member.id}`;
    const manager = memberApi(app, gym.manager, gym.org);
    await manager.get(`/members/${saved.member.id}`).expect(404);
    for (const [id, amountMinor] of [[saved.receipt.paymentId, '40000'], [alone.id, '10000']]) {
      const { body } = await manager.get(`/payments/${id}`).expect(200);
      expect(body).toMatchObject({ amountMinor });
      expect(body).not.toHaveProperty('fees');
      expect(body).not.toHaveProperty('insuranceAmountMinor');
    }
  });

  it('collects required fee and insurance now without collecting free or deferred membership, and leaves prior debt unchanged', async () => {
    const gym = await createGym(admin);
    const old = await send(gym, '/members/register-and-collect', registration(gym, 'later')).expect(201);
    const fee = randomUUID();
    await admin`INSERT INTO app.organization_fees(id,organization_id,name,price_minor,required,repeatable,active)
      VALUES (${fee},${gym.org},'Inscription',5000,true,false,true)`;
    await admin`INSERT INTO app.organization_insurance_settings(organization_id,enabled,kind,price_minor,required)
      VALUES (${gym.org},true,'yearly',10000,true)`;
    for (const [payment, price, planId, name] of [['cash','0.00',gym.free,'Gratuit'],['later','300.00',gym.paid,'Différé']] as const) {
      const key = randomUUID();
      const initial = registration(gym,payment,{ lastName: name, price, planId, includeInsurance:false,feeSelections:[] });
      const preview = await send(gym,'/members/register-and-collect',initial,key).expect(200);
      const change = preview.body.membershipChanged;
      const body = { ...initial, includeInsurance:true, insuranceVersion:change.insuranceConfirmation.version,
        feeSelections:[{id:fee,quantity:1}],feeVersion:change.feeConfirmation.version,feeAmountMinor:'5000' };
      const saved = await send(gym,'/members/register-and-collect',body,key).expect(201);
      expect(saved.body.receipt).toMatchObject({ amountMinor:'15000',membershipPaid:false,insurance:{membershipPaid:false} });
      expect(await linesOf(admin,saved.body.receipt.paymentId)).toMatchObject([{kind:'insurance',amount:'10000'},{kind:'fee',amount:'5000'}]);
      expect((await send(gym,'/members/register-and-collect',body,key).expect(201)).body.receipt).toEqual(saved.body.receipt);
      const found = await memberApi(app,gym.owner,gym.org).get(`/receipts?number=${saved.body.receipt.receiptNumber}`).expect(200);
      expect(found.body.items).toMatchObject([{ membershipPaid:false,membershipFree:price==='0.00',planName:price==='0.00'?'Offert':'Mensuel',
        periodStart:DATES.startDate,periodEnd:DATES.endDate,amountMinor:'15000' }]);
      await send(gym,`/payments/${saved.body.receipt.paymentId}/reversals`,{reason:'Erreur'}).expect(201);
      expect(await admin`SELECT status FROM app.membership_periods WHERE id=${saved.body.periodId}`).toEqual([{status:price==='0.00'?'exempt':'expected'}]);
    }
    const previous = await send(gym,'/payments',{periodId:old.body.periodId,amountMinor:'30000'}).expect(201);
    expect(previous.body.amountMinor).toBe('30000');
    expect(await linesOf(admin,previous.body.id)).toHaveLength(1);
    const foreign = await createGym(admin);
    await memberApi(app,foreign.owner,foreign.org).post('/payments/fees').set('Idempotency-Key',randomUUID())
      .send({memberId:old.body.member.id,siteId:foreign.casa,feeSelections:[]}).expect(404);
  });

  it('proposes a new required fee with a late payment, and collects it only when staff choose it', async () => {
    const gym = await createGym(admin);
    const late = async (lastName: string): Promise<string> =>
      (await send(gym, '/members/register-and-collect', registration(gym, 'later', { lastName })).expect(201)).body.periodId;
    const [refusedFee, chosenFee] = [await late('Sans'), await late('Avec')];
    const fee = randomUUID();
    await admin`INSERT INTO app.organization_fees(id,organization_id,name,price_minor,required,repeatable)
      VALUES (${fee},${gym.org},'Inscription',5000,true,false)`;
    const pay = async (periodId: string, feeSelections: { id: string; quantity: number }[], feeAmountMinor: string) => {
      const body = { periodId, amountMinor: '30000', feeSelections: [] };
      const { feeConfirmation } = (await send(gym, '/payments', body).expect(200)).body.quoteChanged;
      expect(feeConfirmation.choices).toMatchObject([{ id: fee, required: false }]);
      expect(await admin`SELECT id FROM app.payments WHERE membership_period_id = ${periodId}`).toHaveLength(0);
      const paid = (await send(gym, '/payments', { ...body, feeSelections, feeVersion: feeConfirmation.version, feeAmountMinor }).expect(201)).body;
      expect(await admin`SELECT payment_id FROM app.period_settlements WHERE membership_period_id = ${periodId}`).toEqual([{ payment_id: paid.id }]);
      return paid;
    };

    const alone = await pay(refusedFee, [], '0');
    expect(alone.amountMinor).toBe('30000');
    expect(await linesOf(admin, alone.id)).toMatchObject([{ position: 1, kind: 'membership', amount: '30000' }]);
    const both = await pay(chosenFee, [{ id: fee, quantity: 1 }], '5000');
    expect(both).toMatchObject({ amountMinor: '35000', fees: [{ id: fee, quantity: 1 }] });
    expect(await linesOf(admin, both.id)).toMatchObject([
      { position: 1, kind: 'membership', amount: '30000', period: chosenFee }, { position: 2, kind: 'fee', amount: '5000', period: null },
    ]);
    expect(await admin`SELECT payment_id, source_period_id FROM app.member_fee_payments WHERE organization_id = ${gym.org}`)
      .toEqual([{ payment_id: both.id, source_period_id: null }]);
  });

  it('applies the fee rules to a renewal, a membership recorded again and an imported member', async () => {
    const gym = await createGym(admin);
    const [once, locker] = [randomUUID(), randomUUID()];
    await admin`INSERT INTO app.organization_fees(id,organization_id,name,price_minor,required,repeatable) VALUES
      (${once},${gym.org},'Inscription',5000,true,false), (${locker},${gym.org},'Casier',3000,false,true)`;
    const quoteThenSave = async (path: string, body: object, feeSelections: { id: string; quantity: number }[], feeAmountMinor: string) => {
      const asked = { ...body, feeSelections: [] };
      const { choices, version } = (await send(gym, path, asked).expect(200)).body.membershipChanged.feeConfirmation;
      return { choices, version, save: () => send(gym, path, { ...body, feeSelections, feeVersion: version, feeAmountMinor }) };
    };
    const enroll = async (lastName: string) => {
      const { save } = await quoteThenSave('/members/register-and-collect', registration(gym, 'cash', { lastName }), [{ id: once, quantity: 1 }], '5000');
      return (await save().expect(201)).body;
    };
    const terms = { planId: gym.paid, price: '300.00', payment: 'cash' };

    for (const [lastName, price, kind, amount, total] of [
      ['Moins', '250.00', 'discount', '-5000', '31000'], ['Plus', '320.00', 'supplement', '2000', '38000'],
    ] as const) {
      const member = await enroll(lastName);
      const renewal = await quoteThenSave(`/membership-deadlines/${member.membership.id}/renewal`,
        { ...terms, ...NEXT_DATES, priceChange: { price, reason: 'Accord' } }, [{ id: locker, quantity: 2 }], '6000');
      expect(renewal.choices).toMatchObject([{ id: locker, required: false, repeatable: true }]);
      const renewed = (await renewal.save().expect(201)).body;
      expect(renewed.receipt.amountMinor).toBe(total);
      expect(await linesOf(admin, renewed.receipt.paymentId)).toMatchObject([
        { position: 1, kind: 'membership', amount: '30000', period: renewed.periodId },
        { position: 2, kind, amount }, { position: 3, kind: 'fee', amount: '6000' },
      ]);
      expect(await admin`SELECT source_period_id FROM app.member_fee_payments WHERE payment_id = ${renewed.receipt.paymentId}`)
        .toEqual([{ source_period_id: renewed.periodId }]);
    }

    const cancelled = await enroll('Annulé');
    await send(gym, `/payments/${cancelled.receipt.paymentId}/reversals`, { reason: 'Erreur' }).expect(201);
    const again = await quoteThenSave('/memberships/record',
      { ...terms, ...DATES, memberId: cancelled.member.id, siteId: gym.casa }, [{ id: once, quantity: 1 }], '5000');
    expect(again.choices).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: once, required: true }), expect.objectContaining({ id: locker, required: false }),
    ]));
    const before = await paymentsAndLines(admin, gym);
    const omitted = await send(gym, '/memberships/record', {
      ...terms, ...DATES, memberId: cancelled.member.id, siteId: gym.casa, feeSelections: [], feeVersion: again.version, feeAmountMinor: '0',
    }).expect(200);
    expect(omitted.body.membershipChanged.feeConfirmation.version).toBe(again.version);
    expect(await paymentsAndLines(admin, gym)).toEqual(before);
    expect(await admin`SELECT id FROM app.memberships WHERE customer_id = ${cancelled.member.id} AND status <> 'cancelled'`).toHaveLength(0);
    const recorded = (await again.save().expect(201)).body;
    expect(recorded.receipt.amountMinor).toBe('35000');
    expect(await linesOf(admin, recorded.receipt.paymentId)).toMatchObject([{ kind: 'membership', amount: '30000' }, { kind: 'fee', amount: '5000' }]);

    const [imported, draft] = [await createPeriod(admin, gym), randomUUID()];
    await admin`INSERT INTO app.member_import_drafts(id,organization_id,site_id,created_by_auth_user_id,status,total_rows,expires_at,confirmed_at)
      VALUES (${draft},${gym.org},${gym.casa},${gym.owner},'imported',1,now() + interval '1 day',now())`;
    await admin`UPDATE app.customers SET import_draft_id = ${draft} WHERE id = ${imported.member}`;
    const first = await quoteThenSave(`/membership-deadlines/${imported.membership}/renewal`, { ...terms, ...NEXT_DATES }, [], '0');
    expect(first.choices).toEqual(expect.arrayContaining([expect.objectContaining({ id: once, required: false, noPayment: true })]));
    expect((await first.save().expect(201)).body.receipt.amountMinor).toBe('30000');
  });

  it('renews insurance alone before its end, and paid future cover never blocks a membership', async () => {
    const gym = await createGym(admin);
    const register = (lastName: string) => send(gym, '/members/register-and-collect', registration(gym, 'later', { lastName })).expect(201);
    const [early, future] = [(await register('Early')).body, (await register('Future')).body];
    const [clock] = await admin<{ today: string }[]>`SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date::text AS today`;
    if (!clock) throw new Error('Missing calendar day');
    const cover = async (member: string, startsOn: string, endsOn: string) => {
      const payment = await payWithLines(admin, gym, 10000, { member }, [{ kind: 'insurance', amount: 10000 }]);
      await admin`INSERT INTO app.member_insurance_periods(organization_id, customer_id, payment_id, payment_position, kind, price_minor, starts_on, ends_on)
        VALUES (${gym.org}, ${member}, ${payment}, 1, 'yearly', 10000, ${startsOn}, ${endsOn})`;
    };
    await cover(early.member.id, addCalendarDays(clock.today, -354), addCalendarDays(clock.today, 10));
    await cover(future.member.id, addCalendarDays(clock.today, 200), addCalendarDays(clock.today, 564));
    const list = async (query: string) => (await memberApi(app, gym.owner, gym.org).get(`/members?${query}&limit=10&offset=0`).expect(200)).body;
    expect(await list('include=membership-summary')).not.toHaveProperty('insuranceEnabled');
    await admin`INSERT INTO app.organization_insurance_settings(organization_id,enabled,kind,price_minor,required)
      VALUES (${gym.org},true,'yearly',10000,true)`;
    const due = async () => (await list('insurance=due&include=membership-summary')).items.map((member: { id: string }) => member.id);
    expect(await due()).toEqual(expect.arrayContaining([early.member.id, future.member.id]));

    const request = { memberId: early.member.id, siteId: gym.casa };
    const { quote } = (await send(gym, '/payments/insurance', request).expect(200)).body;
    expect(quote.startsOn).toBe(addCalendarDays(clock.today, 11));
    const { receipt } = (await send(gym, '/payments/insurance', { ...request, quoteVersion: quote.version }).expect(201)).body;
    expect(receipt).toMatchObject({ startsOn: quote.startsOn, endsOn: quote.endsOn, amountMinor: '10000' });
    const { insuranceHistory } = (await memberApi(app, gym.owner, gym.org).get(`/members/${early.member.id}?include=profile`).expect(200)).body;
    expect(insuranceHistory.items[0]).toMatchObject({ paymentId: receipt.paymentId, receiptNumber: receipt.receiptNumber });
    expect((await send(gym, '/payments/insurance', request).expect(200)).body).toEqual({ status: 'covered' });
    expect(await due()).toEqual([future.member.id]);

    const renewed = await send(gym, `/membership-deadlines/${future.membership.id}/renewal`, {
      planId: gym.paid, price: '300.00', payment: 'cash', ...NEXT_DATES, includeInsurance: false,
    }).expect(201);
    expect(renewed.body.receipt.amountMinor).toBe('30000');
    expect(renewed.body.receipt).not.toHaveProperty('insurance');
    expect((await send(gym, '/payments/insurance', { memberId: future.member.id, siteId: gym.casa }).expect(200)).body).toEqual({ status: 'unavailable' });
  });

  it('lists every payment of a member, with a changed price, insurance alone and a cancelled combined payment', async () => {
    const [gym, other] = await Promise.all([createGym(admin), createGym(admin)]);
    await admin`INSERT INTO app.organization_insurance_settings(organization_id,enabled,kind,price_minor,required)
      VALUES (${gym.org},true,'yearly',10000,true)`;
    const save = async (changes: object) => {
      const body = { ...registration(gym, 'cash', changes), includeInsurance: false };
      const { membershipChanged } = (await send(gym, '/members/register-and-collect', body).expect(200)).body;
      return (await send(gym, '/members/register-and-collect', {
        ...body, includeInsurance: true, insuranceVersion: membershipChanged.insuranceConfirmation.version,
      }).expect(201)).body;
    };
    const changed = await save({ priceChange: { price: '250.00', reason: 'Geste' } });
    const later = await save({ lastName: 'Alaoui', payment: 'later' });
    const paymentsOf = async (memberId: string, query = '', user: string = gym.owner) =>
      (await memberApi(app, user, gym.org).get(`/payments?memberId=${memberId}${query}`).expect(200)).body;
    const ids = (page: { items: { id: string }[] }) => page.items.map(({ id }) => id);

    expect(changed.receipt.amountMinor).toBe('35000');
    expect(await linesOf(admin, changed.receipt.paymentId)).toMatchObject([
      { kind: 'membership', amount: '30000' }, { kind: 'discount', amount: '-5000' }, { kind: 'insurance', amount: '10000' },
    ]);
    expect((await paymentsOf(changed.member.id)).items).toMatchObject([
      { id: changed.receipt.paymentId, membershipPeriodId: changed.periodId, amountMinor: '35000', insuranceAmountMinor: '10000' },
    ]);

    const collected = await send(gym, '/payments', { periodId: later.periodId, amountMinor: '30000' }).expect(201);
    for (const user of [gym.owner, gym.manager]) {
      expect((await paymentsOf(later.member.id, '', user)).items).toMatchObject([
        { id: collected.body.id, membershipPeriodId: later.periodId, amountMinor: '30000' },
        { id: later.receipt.paymentId, membershipPeriodId: null, memberId: later.member.id, amountMinor: '10000', insuranceAmountMinor: '10000' },
      ]);
    }
    const [newest, oldest] = await Promise.all([paymentsOf(later.member.id, '&limit=1'), paymentsOf(later.member.id, '&limit=1&offset=1')]);
    expect([ids(newest), newest.hasMore, ids(oldest), oldest.hasMore])
      .toEqual([[collected.body.id], true, [later.receipt.paymentId], false]);
    expect(ids(await paymentsOf(later.member.id, '&receivedFrom=2020-01-01', gym.manager))).toHaveLength(2);
    expect(ids(await paymentsOf(later.member.id, `&periodId=${later.periodId}`))).toEqual([collected.body.id]);
    expect((await memberApi(app, other.owner, other.org).get(`/payments?memberId=${later.member.id}`).expect(200)).body.items).toEqual([]);

    await send(gym, `/payments/${changed.receipt.paymentId}/reversals`, { reason: 'Erreur' }).expect(201);
    expect(await admin`SELECT cancelled_at IS NOT NULL AS cancelled FROM app.member_insurance_periods WHERE payment_id = ${changed.receipt.paymentId}`)
      .toEqual([{ cancelled: true }]);
    expect(await admin`SELECT membership_period_id FROM app.period_settlements WHERE membership_period_id = ${changed.periodId}`).toHaveLength(0);
    expect((await paymentsOf(changed.member.id)).items[0].reversal).toMatchObject({ reason: 'Erreur' });
  });

  it('collects required insurance atomically through the scoped runtime, without paying a deferred membership', async () => {
    const [gym, other] = await Promise.all([createGym(admin), createGym(admin)]);
    const [cash, later, forbidden] = await Promise.all([createPeriod(admin, gym), createPeriod(admin, gym), createPeriod(admin, gym, gym.rabat)]);
    await admin`INSERT INTO app.organization_insurance_settings(organization_id,enabled,kind,price_minor,required)
      VALUES (${gym.org},true,'yearly',10000,true)`;
    const [clock] = await admin<{ today: string }[]>`SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date::text AS today`;
    if (!clock) throw new Error('Missing calendar day');
    const window = insuranceWindow('yearly', { paidOn: clock.today, membershipStartsOn: DATES.startDate });
    const collect = async (actor: string, target: typeof cash, paid: boolean, site = gym.casa, price = '10000') => {
      const id = randomUUID();
      const [result] = await database.withIdentityWrite(actor, tx => tx.execute<{ status: string }>(sql`
        SELECT private.record_insurance_collection(${gym.org}::uuid,${target.member}::uuid,${site}::uuid,
          ${id}::uuid,${target.period}::uuid,${paid},'yearly',${price}::bigint,
          ${window.startsOn}::date,${window.endsOn}::date,NULL::bigint,NULL::text) AS status`));
      return { id, status: result?.status };
    };
    const limited = randomUUID();
    const limitedRole = randomUUID();
    const limitedStaff = randomUUID();
    await admin`INSERT INTO auth.users(id) VALUES (${limited})`;
    await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${limitedRole},${gym.org},'Sans caisse',1)`;
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${limitedRole},'members.read')`;
    await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,custom_role_id)
      VALUES (${limitedStaff},${gym.org},${limited},NULL,${limitedRole})`;
    await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
      VALUES (${gym.org},${limitedStaff},${gym.casa})`;
    for (const reader of [gym.owner, gym.manager, limited]) {
      const profile = (await memberApi(app, reader, gym.org).get(`/members/${cash.member}?include=profile`).expect(200)).body;
      expect(profile.insuranceSummary).toEqual({ status: 'unpaid', endsOn: null, nextStartsOn: null });
      expect(profile.insuranceDue).toBe(true);
      const list = (await memberApi(app, reader, gym.org).get('/members?include=membership-summary&limit=10&offset=0').expect(200)).body;
      expect(list.insuranceEnabled).toBe(true);
    }
    expect((await collect(limited, cash, true)).status).toBe('denied');
    await memberApi(app, limited, gym.org).post('/payments/insurance').set('Idempotency-Key', randomUUID())
      .send({ memberId: cash.member, siteId: gym.casa }).expect(403);
    expect((await collect(other.owner, cash, true)).status).toBe('denied');
    expect((await collect(gym.manager, forbidden, true, gym.rabat)).status).toBe('denied');
    expect((await collect(gym.owner, cash, true, gym.casa, '9999')).status).toBe('conflict');
    const paid = await collect(gym.manager, cash, true);
    expect(paid.status).toBe('recorded');
    expect(await linesOf(admin, paid.id)).toMatchObject([
      { kind: 'membership', amount: '30000', period: cash.period }, { kind: 'insurance', amount: '10000', period: null },
    ]);
    expect((await collect(gym.owner, cash, true)).status).toBe('conflict');
    const unpaid = await collect(gym.manager, later, false);
    expect(unpaid.status).toBe('recorded');
    expect(await linesOf(admin, unpaid.id)).toMatchObject([{ kind: 'insurance', amount: '10000', period: null }]);
    const readStandalone = (actor: string) => database.withIdentity(actor, tx => tx.execute(sql`
      SELECT id FROM app.payments WHERE organization_id = ${gym.org}::uuid AND id = ${unpaid.id}::uuid`));
    expect(await readStandalone(gym.owner)).toHaveLength(1);
    expect(await readStandalone(gym.manager)).toHaveLength(1);
    expect(await readStandalone(other.owner)).toHaveLength(0);
    expect(await readStandalone(limited)).toHaveLength(0);

    expect(await admin`SELECT membership_period_id AS period FROM app.period_settlements WHERE organization_id = ${gym.org}`)
      .toEqual([{ period: cash.period }]);
    expect(await paymentsAndLines(admin, gym)).toEqual({ payments: 2, lines: 3 });
    await admin`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason)
      VALUES (${gym.org},${unpaid.id},${gym.owner},'Erreur')`;
    expect(await admin`SELECT cancelled_at IS NOT NULL AS cancelled FROM app.member_insurance_periods WHERE payment_id = ${unpaid.id}`)
      .toEqual([{ cancelled: true }]);
    expect(await admin`SELECT membership_period_id AS period FROM app.period_settlements WHERE organization_id = ${gym.org}`)
      .toEqual([{ period: cash.period }]);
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

describe('receipt numbering migration on existing payments', () => {
  let harness: CustomerPostgresHarness;
  const BEFORE='20261231113000', AFTER='20261231133000';
  beforeAll(async()=>{harness=await startCustomerPostgres({isolation:'cluster',throughVersion:BEFORE});},180000);
  afterAll(async()=>harness?.close());
  it('orders tied timestamps by technical ID, reconstructs available name history and marks copied names', async()=>{
    const {admin}=harness;
    const gym=await createGym(admin), other=await createGym(admin);
    const a=await createPeriod(admin,gym), b=await createPeriod(admin,gym), c=await createPeriod(admin,other);
    const [p1,p2]=await admin.begin(async tx=>[await payOldWay(tx,gym,a.period),await payOldWay(tx,gym,b.period)]);
    const p3=await payOldWay(admin,other,c.period);
    const before=await admin`SELECT id,amount_minor::text AS amount FROM app.payments ORDER BY id`;
    await admin`UPDATE app.customers SET full_name='Nouveau nom' WHERE id=${a.member}`;
    const event=randomUUID();
    await admin`INSERT INTO private.audit_events(id,event_type,actor_auth_user_id,organization_id,resource_type,resource_id,metadata,history_category,site_id,member_id,created_at)
      VALUES (${event},'member.updated',${gym.owner},${gym.org},'member',${a.member},'{}','member',${gym.casa},${a.member},now()+interval '1 second')`;
    await admin`INSERT INTO private.audit_event_personal_values(event_id,organization_id,member_id,personal_values)
      VALUES (${event},${gym.org},${a.member},'{"fullName":{"from":"Lina Fassi","to":"Nouveau nom"}}'::jsonb)`;
    const renamed = async (target: Gym, member: string, after: string, values: Record<string, { from: string; to: string }>) => {
      const change = randomUUID();
      await admin`INSERT INTO private.audit_events(id,event_type,actor_auth_user_id,organization_id,resource_type,resource_id,metadata,history_category,site_id,member_id,created_at)
        VALUES (${change},'member.updated',${target.owner},${target.org},'member',${member},'{}','member',${target.casa},${member},now()+${after}::interval)`;
      await admin`INSERT INTO private.audit_event_personal_values(event_id,organization_id,member_id,personal_values)
        VALUES (${change},${target.org},${member},${admin.json(values)})`;
    };
    await admin`UPDATE app.customers SET first_name='Lena' WHERE id=${b.member}`;
    await renamed(gym, b.member, '1 second', { firstName: { from: 'Lina', to: 'Lena' } });
    await admin`UPDATE app.customers SET full_name='Autre nom',first_name=NULL,last_name=NULL WHERE id=${b.member}`;
    await renamed(gym, b.member, '2 seconds', { fullName: { from: 'Lena Fassi', to: 'Autre nom' } });
    await admin`UPDATE app.customers SET first_name='Lena',last_name='Alami' WHERE id=${c.member}`;
    await renamed(other, c.member, '1 second', { firstName: { from: 'Lina', to: 'Lena' } });
    await renamed(other, c.member, '2 seconds', { lastName: { from: 'Fassi', to: 'Alami' } });
    const [closure, extension] = [randomUUID(), randomUUID()];
    await admin`INSERT INTO app.site_closures(id,organization_id,site_id,starts_on,ends_on,reason,created_by_auth_user_id)
      VALUES (${closure},${gym.org},${gym.casa},'2026-12-10','2026-12-14','Travaux',${gym.owner})`;
    await admin`INSERT INTO app.site_closure_extensions(id,organization_id,site_id,closure_id,customer_id,membership_id,
        before_start_date,after_start_date,before_end_date,after_end_date,lost_days,created_by_auth_user_id,created_at)
      VALUES (${extension},${gym.org},${gym.casa},${closure},${a.member},${a.membership},
        ${DATES.startDate},${DATES.startDate},'2026-12-26',${DATES.endDate},5,${gym.owner},now()+interval '1 second')`;
    await admin`INSERT INTO app.site_closure_extension_periods(organization_id,site_id,extension_id,membership_id,period_id,
        before_starts_on,before_ends_on_exclusive,before_due_date,after_starts_on,after_ends_on_exclusive,after_due_date)
      VALUES (${gym.org},${gym.casa},${extension},${a.membership},${a.period},
        ${DATES.startDate},'2026-12-27',${DATES.startDate},${DATES.startDate},'2027-01-01',${DATES.startDate})`;
    await applyCustomerMigrations(admin,{afterVersion:BEFORE,throughVersion:AFTER});
    expect(await admin`SELECT period_end::text AS until FROM app.payment_receipts WHERE payment_id=${p1}`).toEqual([{until:'2026-12-26'}]);
    expect(await admin`SELECT period_end::text AS until FROM app.payment_receipts WHERE payment_id=${p2}`).toEqual([{until:DATES.endDate}]);
    expect(await admin`SELECT id,amount_minor::text AS amount FROM app.payments ORDER BY id`).toEqual(before);
    expect(await admin`SELECT payment_id AS id,receipt_number::int AS number FROM app.payment_receipts WHERE organization_id=${gym.org} ORDER BY receipt_number`)
      .toEqual([p1,p2].sort().map((id,index)=>({id,number:100+index})));
    expect(await admin`SELECT receipt_number::int AS number FROM app.payment_receipts WHERE payment_id=${p3}`).toEqual([{number:100}]);
    expect(await admin`SELECT member_name AS name,names_copied_on IS NOT NULL AS copied FROM app.payment_receipts WHERE payment_id=${p1}`).toEqual([{name:'Lina Fassi',copied:true}]);
    const savedNames = (payment: string) => admin`SELECT member_name AS name,member_first_name AS first,member_last_name AS last
      FROM app.payment_receipts WHERE payment_id=${payment}`;
    expect(await savedNames(p2)).toEqual([{ name: 'Lena Fassi', first: null, last: null }]);
    expect(await savedNames(p3)).toEqual([{ name: 'Lina Fassi', first: 'Lina', last: 'Fassi' }]);
    const next=await payOldWay(admin,gym,(await createPeriod(admin,gym)).period);
    expect(await admin`SELECT receipt_number::int AS number,names_copied_on AS copied FROM app.payment_receipts WHERE payment_id=${next}`).toEqual([{number:102,copied:null}]);
  });
});

describe('receipt permission upgrade', () => {
  let harness: CustomerPostgresHarness;
  beforeAll(async () => { harness = await startCustomerPostgres({ isolation:'cluster', throughVersion:'20261231133100' }); },180000);
  afterAll(async () => { await harness?.close(); });
  it('adds the new right to the untouched preset, not to an edited or differently named role', async () => {
    const admin = harness.admin, gym = await createGym(admin), second = await createGym(admin);
    const preset = ['members.create','members.read','memberships.create','memberships.read','payments.collect','periods.generate','periods.read','plans.read'];
    const exact = randomUUID(), edited = randomUUID(), named = randomUUID();
    await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES
      (${exact},${gym.org},'Caissier',1),(${edited},${second.org},'Caissier',1),(${named},${gym.org},'Accueil',1)`;
    for (const key of preset) {
      await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${exact},${key}),(${edited},${key}),(${named},${key})`;
    }
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${edited},'members.update')`;
    await applyCustomerMigrations(admin,{afterVersion:'20261231133100',throughVersion:'20261231153000'});
    expect(await admin`SELECT staff_role_id AS id FROM app.staff_role_permissions WHERE permission_key='receipts.find' ORDER BY staff_role_id`)
      .toEqual([{id:exact}]);
    expect((await admin`SELECT permission_key AS key FROM app.staff_role_permissions WHERE staff_role_id=${exact}`).map(({key})=>String(key)).sort())
      .toEqual([...cashierRolePreset.permissionKeys].sort());
  });
});
