import type { INestApplication } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import { GymHistoryService } from '../src/gym-history/gym-history.service.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import { customerHttpErrors } from './support/customer-http-test.js';
import { expectDatabaseCode, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { buildRbacTestApp, forbiddenBody, memberApi } from './support/member-rbac-support.js';

const DATES = { startDate: '2026-12-01', endDate: '2026-12-31' };
const NEXT_DATES = { startDate: '2027-01-01', endDate: '2027-01-31' };
const CASHIER = ['members.read', 'members.create', 'plans.read', 'memberships.read', 'memberships.create', 'periods.read',
  'periods.generate', 'payments.read', 'payments.collect'];

type Admin = CustomerPostgresHarness['admin'];
type QuotedOffer = { id: string; name: string; priceMinor: string; quote: { version: string; totalMinor: string } };
type QuotedPlan = { id: string; quote: { version: string }; offers: QuotedOffer[] };

async function createGym(admin: Admin) {
  const gym = {
    org: randomUUID(), owner: randomUUID(), cashier: randomUUID(), reader: randomUUID(),
    casa: randomUUID(), rabat: randomUUID(), monthly: randomUUID(), yearly: randomUUID(), free: randomUUID(),
  };
  await admin`INSERT INTO auth.users(id) VALUES (${gym.owner}), (${gym.cashier}), (${gym.reader})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${gym.org},'Applied offers',${`applied-${gym.org}`},'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${gym.casa},${gym.org},'Casa'), (${gym.rabat},${gym.org},'Rabat')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES
    (${gym.monthly},${gym.org},'Mensuel',1,200), (${gym.yearly},${gym.org},'Annuel',12,2000), (${gym.free},${gym.org},'Offert',1,0)`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role)
    VALUES (${randomUUID()},${gym.org},${gym.owner},'owner')`;
  for (const { user, permissions } of [
    { user: gym.cashier, permissions: CASHIER }, { user: gym.reader, permissions: ['members.read', 'plans.read'] },
  ]) {
    const [role, membership] = [randomUUID(), randomUUID()];
    await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${gym.org},${role},1)`;
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) SELECT ${role}::uuid, unnest(${permissions}::text[])`;
    await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,custom_role_id)
      VALUES (${membership},${gym.org},${user},NULL,${role})`;
    await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES (${gym.org},${membership},${gym.casa})`;
  }
  return gym;
}
type Gym = Awaited<ReturnType<typeof createGym>>;
type Options = { user?: string; key?: string };
type Terms = { audience?: string; off?: number; endsOn?: string | null; createdAt?: string; plan?: string };

describe('offers applied to memberships on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: Admin;
  let app: INestApplication;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template' });
    admin = harness.admin;
    app = await buildRbacTestApp({
      database: harness.database, rollout: rbacRolloutFromList('*'), verifyJwt: async (token: string) => ({ id: token }),
    });
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  const addOffer = async (gym: Gym, name: string,
    { audience = 'all', off = 5000, endsOn = null, createdAt = '2026-01-02T10:00:00Z', plan = gym.monthly }: Terms = {}) => {
    const id = randomUUID();
    await admin`INSERT INTO app.offers(id,organization_id,name,audience,reduction,amount_minor,starts_on,ends_on,created_at)
      VALUES (${id},${gym.org},${name},${audience},'amount',${off},'2026-01-01',${endsOn},${createdAt})`;
    await admin`INSERT INTO app.offer_plans(organization_id,offer_id,membership_plan_id) VALUES (${gym.org},${id},${plan})`;
    return id;
  };
  const stop = (id: string) => admin`UPDATE app.offers SET stopped_at = now() WHERE id = ${id}`;
  const send = (gym: Gym, path: string, body: object, { user = gym.owner, key = randomUUID() }: Options = {}) =>
    memberApi(app, user, gym.org).post(path).set('Idempotency-Key', key).send(body);
  const read = async (gym: Gym, path: string, user: string = gym.owner) => (await memberApi(app, user, gym.org).get(path).expect(200)).body;
  const plans = async (gym: Gym, memberId?: string, user?: string): Promise<QuotedPlan[]> =>
    (await read(gym, `/membership-plans?isActive=true&siteId=${gym.casa}${memberId ? `&memberId=${memberId}` : ''}`, user)).items;
  const monthly = (list: QuotedPlan[], gym: Gym) => {
    const plan = list.find(({ id }) => id === gym.monthly);
    if (!plan) throw new Error('Missing plan');
    return plan;
  };
  const offersFor = async (gym: Gym, memberId?: string) => monthly(await plans(gym, memberId), gym).offers;
  const chosen = async (gym: Gym, offerId: string, memberId?: string) => {
    const offer = (await offersFor(gym, memberId)).find(({ id }) => id === offerId);
    if (!offer) throw new Error('Missing offer');
    return { offerId, quoteVersion: offer.quote.version };
  };
  const names = async (gym: Gym, memberId?: string) => (await offersFor(gym, memberId)).map(({ name }) => name);
  const registration = (gym: Gym, changes: object = {}) => ({
    siteId: gym.casa, firstName: 'Salma', lastName: 'Idrissi', planId: gym.monthly, price: '200.00', payment: 'cash', ...DATES, ...changes,
  });
  const register = async (gym: Gym, changes: object = {}, options?: Options) => {
    const { body } = await send(gym, '/members/register-and-collect', registration(gym, changes), options).expect(201);
    return {
      memberId: String(body.member.id), membershipId: String(body.membership.id), periodId: String(body.periodId), receipt: body.receipt,
    };
  };
  const renewal = (gym: Gym, changes: object = {}) => ({ planId: gym.monthly, price: '200.00', payment: 'cash', ...NEXT_DATES, ...changes });
  const renewalOffers = async (gym: Gym, membershipId: string): Promise<QuotedOffer[]> =>
    monthly((await read(gym, `/membership-deadlines/${membershipId}/renewal`)).plans, gym).offers;
  const result = async (gym: Gym, id: string) => {
    const offer = (await read(gym, '/offers')).items.find((item: { id: string }) => item.id === id);
    return [offer.uses, offer.collectedMinor];
  };
  const saved = async (gym: Gym) => {
    const [row] = await admin`SELECT
      (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS members,
      (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${gym.org}) AS memberships,
      (SELECT count(*)::int FROM app.membership_periods WHERE organization_id = ${gym.org}) AS periods,
      (SELECT count(*)::int FROM app.payments WHERE organization_id = ${gym.org}) AS payments`;
    return { ...row };
  };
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

  it('AC1 and AC10 propose the lowest price first, then the one that ends first, then the oldest', async () => {
    const gym = await createGym(admin);
    await addOffer(gym, 'twenty', { off: 2000 });
    await addOffer(gym, 'no end', { off: 3000, createdAt: '2026-01-01T10:00:00Z' });
    await addOffer(gym, 'newer', { off: 3000, endsOn: '2099-12-31', createdAt: '2026-01-03T10:00:00Z' });
    const best = await addOffer(gym, 'older', { off: 3000, endsOn: '2099-12-31' });
    const tied = await addOffer(gym, 'ends later', { off: 3000, endsOn: '2100-12-31', createdAt: '2025-01-01T10:00:00Z' });
    expect(await names(gym)).toEqual(['older', 'newer', 'ends later', 'no end', 'twenty']);
    expect((await offersFor(gym))[0]).toEqual({
      id: best, name: 'older', endsOn: '2099-12-31', priceMinor: '17000',
      quote: {
        version: expect.stringMatching(/^[0-9a-f]{64}$/), totalMinor: '17000',
        lines: [
          { kind: 'membership', label: 'Mensuel', quantity: 1, unitMinor: '20000', amountMinor: '20000' },
          { kind: 'discount', label: 'older', quantity: 1, unitMinor: '-3000', amountMinor: '-3000' },
        ],
      },
    });

    const { receipt, periodId } = await register(gym, await chosen(gym, best), { user: gym.cashier });
    const offer = { name: 'older', originalMinor: '20000' };
    expect(receipt).toMatchObject({ amountMinor: '17000', offer });
    expect(receipt).not.toHaveProperty('priceChange');
    expect(await read(gym, `/payments/${receipt.paymentId}`)).toMatchObject({ amountMinor: '17000', offer });
    expect(await read(gym, `/membership-periods/${periodId}/checkout`)).toMatchObject({
      period: { priceMinor: '17000', offer }, receipt: { amountMinor: '17000', offer }, quote: null,
    });
    expect(await result(gym, best)).toEqual([1, '17000']);
    expect(await result(gym, tied)).toEqual([0, '0']);
    await admin`UPDATE app.offers SET name = 'renamed', amount_minor = 100 WHERE id = ${best}`;
    expect(await read(gym, `/payments/${receipt.paymentId}`)).toMatchObject({ offer });
  });

  it('AC2 and AC9 know a new member, a renewal, an import and a first membership cancelled by mistake', async () => {
    const gym = await createGym(admin);
    const welcome = await addOffer(gym, 'welcome', { audience: 'new', off: 6000 });
    const loyal = await addOffer(gym, 'loyal', { audience: 'renewal' });
    expect(await names(gym)).toEqual(['welcome']);
    const first = await register(gym, await chosen(gym, welcome));
    expect(await names(gym, first.memberId)).toEqual(['loyal']);
    expect(await renewalOffers(gym, first.membershipId)).toMatchObject([{ id: loyal, priceMinor: '15000', quote: { totalMinor: '15000' } }]);

    await send(gym, `/payments/${first.receipt.paymentId}/reversals`, { reason: 'Erreur' }).expect(201);
    expect(await names(gym, first.memberId)).toEqual(['welcome']);
    const again = await send(gym, '/memberships/record', {
      memberId: first.memberId, siteId: gym.casa, planId: gym.monthly, price: '200.00', payment: 'cash', ...DATES,
      ...await chosen(gym, welcome, first.memberId),
    }).expect(201);
    expect(again.body.receipt).toMatchObject({ amountMinor: '14000', offer: { name: 'welcome' } });
    const [offer] = await renewalOffers(gym, again.body.id);
    const { body } = await send(gym, `/membership-deadlines/${again.body.id}/renewal`,
      renewal(gym, { offerId: loyal, quoteVersion: offer?.quote.version })).expect(201);
    expect(body.receipt).toMatchObject({ amountMinor: '15000', offer: { name: 'loyal', originalMinor: '20000' } });
    expect([await result(gym, welcome), await result(gym, loyal)]).toEqual([[1, '14000'], [1, '15000']]);

    const [imported, draft] = [randomUUID(), randomUUID()];
    await admin`INSERT INTO app.member_import_drafts(id,organization_id,site_id,created_by_auth_user_id,status,total_rows,expires_at,confirmed_at)
      VALUES (${draft},${gym.org},${gym.casa},${gym.owner},'imported',1,now() + interval '1 day',now())`;
    await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,import_draft_id)
      VALUES (${imported},${gym.org},${gym.casa},'Lina','Fassi',${draft})`;
    expect(await names(gym, imported)).toEqual(['loyal']);
  });

  it('AC3 shows the normal total when the offer ends while the popup is open, and saves nothing', async () => {
    const gym = await createGym(admin);
    const id = await addOffer(gym, 'flash');
    const { membershipId, memberId } = await register(gym);
    const choice = await chosen(gym, id);
    const [offer] = await renewalOffers(gym, membershipId);
    const before = await saved(gym);
    await admin`UPDATE app.offers SET amount_minor = 4000 WHERE id = ${id}`;
    const edited = await send(gym, '/members/register-and-collect', registration(gym, choice)).expect(200);
    expect(edited.body.membershipChanged).toMatchObject({ price: '200.00', offerId: id, quote: { totalMinor: '16000' }, offers: [{ id }] });
    await stop(id);
    const key = randomUUID();
    const routes: [string, object][] = [
      ['/members/register-and-collect', registration(gym, choice)],
      ['/memberships/record', {
        memberId, siteId: gym.casa, planId: gym.monthly, price: '200.00', payment: 'later', ...NEXT_DATES, ...choice,
      }],
      [`/membership-deadlines/${membershipId}/renewal`, renewal(gym, { offerId: id, quoteVersion: offer?.quote.version })],
    ];
    for (const [path, body] of routes) {
      const answer = await send(gym, path, body, { key }).expect(200);
      expect(answer.body.membershipChanged).toMatchObject({ price: '200.00', offerId: null, offers: [], quote: { totalMinor: '20000' } });
      expect(answer.body.membershipChanged.quote.lines).toHaveLength(1);
    }
    expect(await saved(gym)).toEqual(before);
    const { receipt } = await register(gym, { quoteVersion: monthly(await plans(gym), gym).quote.version }, { key });
    expect(receipt.amountMinor).toBe('20000');
    expect(receipt).not.toHaveProperty('offer');
  });

  it('AC4 and AC6 count 10 payments and take a cancelled one back', async () => {
    const gym = await createGym(admin);
    const id = await addOffer(gym, 'ten', { off: 1050 });
    const choice = await chosen(gym, id);
    let last = '';
    for (let index = 0; index < 10; index += 1) {
      const { receipt } = await register(gym, { firstName: `Membre${'abcdefghij'[index]}`, ...choice });
      last = String(receipt.paymentId);
    }
    await register(gym, { firstName: 'Sans' });
    expect(await result(gym, id)).toEqual([10, '189500']);
    await send(gym, `/payments/${last}/reversals`, { reason: 'Erreur' }).expect(201);
    expect(await result(gym, id)).toEqual([9, '170550']);
    await memberApi(app, gym.owner, gym.org).delete(`/offers/${id}`).expect(409);
    expect((await read(gym, `/offers?siteId=${gym.casa}`, gym.cashier)).items[0]).not.toHaveProperty('uses');
  });

  it('AC5 and AC7 never apply an offer of another plan, or one that would leave nothing to pay', async () => {
    const gym = await createGym(admin);
    const yearly = await addOffer(gym, 'yearly', { plan: gym.yearly });
    const id = await addOffer(gym, 'monthly', { off: 15000 });
    const choice = await chosen(gym, id);
    const { body } = await send(gym, '/members/register-and-collect', registration(gym, { ...choice, offerId: yearly })).expect(200);
    expect(body.membershipChanged).toMatchObject({ offerId: null, quote: { totalMinor: '20000' }, offers: [{ id }] });
    await admin`UPDATE app.membership_plans SET price = 150 WHERE id = ${gym.monthly}`;
    expect(await offersFor(gym)).toEqual([]);
    const lowered = await send(gym, '/members/register-and-collect', registration(gym, { ...choice, price: '150.00' })).expect(200);
    expect(lowered.body.membershipChanged).toMatchObject({ offerId: null, offers: [], quote: { totalMinor: '15000' } });
    await admin`UPDATE app.membership_plans SET is_active = false WHERE id = ${gym.yearly}`;
    expect((await plans(gym)).flatMap(({ offers }) => offers)).toEqual([]);
    expect(await saved(gym)).toMatchObject({ members: 0 });
  });

  it('AC11 keeps the offer of an unpaid amount after its end and counts it once', async () => {
    const gym = await createGym(admin);
    const id = await addOffer(gym, 'later');
    const { memberId, periodId, receipt } = await register(gym, { payment: 'later', ...await chosen(gym, id) });
    expect(receipt).toBeNull();
    expect(await result(gym, id)).toEqual([0, '0']);
    await stop(id);
    expect((await read(gym, `/members/${memberId}?include=membership-summary`)).membershipSummary).toMatchObject({ dueAmountMinor: '15000' });
    const { quote } = await read(gym, `/membership-periods/${periodId}/checkout`);
    expect(quote).toMatchObject({ totalMinor: '15000', lines: [{ amountMinor: '20000' }, { kind: 'discount', label: 'later', amountMinor: '-5000' }] });

    const collection = { periodId, amountMinor: '15000', quoteVersion: quote.version };
    await send(gym, '/payments', { ...collection, priceChange: { price: '100.00', reason: 'Geste' } })
      .expect(409).expect(customerHttpErrors.businessConflict);
    await send(gym, '/payments', { periodId, amountMinor: '20000' }).expect(409);
    const paid = await send(gym, '/payments', collection).expect(201);
    expect(paid.body).toMatchObject({ amountMinor: '15000', offer: { name: 'later', originalMinor: '20000' } });
    expect(await result(gym, id)).toEqual([1, '15000']);
    await send(gym, `/payments/${paid.body.id}/reversals`, { reason: 'Erreur' }).expect(201);
    expect(await result(gym, id)).toEqual([0, '0']);
    await send(gym, '/payments', collection).expect(201);
    expect(await result(gym, id)).toEqual([1, '15000']);
    const { items } = await new GymHistoryService(new CredentialGateService(harness.database))
      .list({ id: gym.owner }, () => ({ organizationId: gym.org, query: { limit: 25, category: 'membership' } }));
    expect(items.find(({ action }) => action === 'membership.recorded_unpaid')?.membershipTerms).toMatchObject({ priceMinor: '15000' });
  });

  it('AC12 leaves an amount recorded before the offer at its price', async () => {
    const gym = await createGym(admin);
    const { periodId } = await register(gym, { payment: 'later' });
    const id = await addOffer(gym, 'too late');
    const { quote, period } = await read(gym, `/membership-periods/${periodId}/checkout`);
    expect(quote).toMatchObject({ totalMinor: '20000', lines: [{ kind: 'membership' }] });
    expect(period).not.toHaveProperty('offer');
    await send(gym, '/payments', { periodId, amountMinor: '20000', offerId: id }).expect(400).expect(customerHttpErrors.validation);
    expect((await send(gym, '/payments', { periodId, amountMinor: '20000' }).expect(201)).body.amountMinor).toBe('20000');
    expect(await result(gym, id)).toEqual([0, '0']);
  });

  it('refuses an offer with a manual price or without the confirmed total, and replays the first answer', async () => {
    const gym = await createGym(admin);
    const id = await addOffer(gym, 'once');
    const choice = await chosen(gym, id);
    const key = randomUUID();
    for (const changes of [
      { offerId: id }, { ...choice, priceChange: { price: '100.00', reason: 'Geste' } }, { ...choice, offerId: 'once' }, { ...choice, offerId: null },
    ]) {
      await send(gym, '/members/register-and-collect', registration(gym, changes), { key }).expect(400).expect(customerHttpErrors.validation);
    }
    const first = await register(gym, choice, { key });
    await stop(id);
    expect((await register(gym, choice, { key })).receipt).toEqual(first.receipt);
    await send(gym, '/members/register-and-collect', registration(gym), { key }).expect(409);
    expect(await saved(gym)).toMatchObject({ members: 1, payments: 1 });
  });

  it('AC13 answers a request of the older web as before', async () => {
    const gym = await createGym(admin);
    await addOffer(gym, 'ignored');
    const { items } = await read(gym, '/membership-plans?isActive=true');
    for (const plan of items) expect(plan).not.toHaveProperty('offers');
    const { receipt } = await register(gym);
    expect(receipt.amountMinor).toBe('20000');
    expect(receipt).not.toHaveProperty('offer');
  });

  it('AC14 reads and changes nothing for another gym, another site or a missing permission', async () => {
    const [gym, neighbour] = [await createGym(admin), await createGym(admin)];
    const [id, foreign] = [await addOffer(gym, 'mine'), await addOffer(neighbour, 'theirs')];
    const { memberId } = await register(gym);
    const { memberId: other } = await register(neighbour);
    const before = [await saved(gym), await saved(neighbour)];
    const choice = await chosen(gym, id);
    const forbidden: [string, string][] = [
      [neighbour.owner, `siteId=${gym.casa}`], [gym.reader, `siteId=${gym.casa}`],
      [gym.cashier, `siteId=${gym.rabat}`], [gym.cashier, `siteId=${neighbour.casa}`],
    ];
    for (const [user, query] of forbidden) {
      await memberApi(app, user, gym.org).get(`/membership-plans?${query}`).expect(403, forbiddenBody);
    }
    for (const query of ['include=offers', `memberId=${memberId}`]) {
      await memberApi(app, gym.reader, gym.org).get(`/membership-plans?${query}`).expect(403, forbiddenBody);
    }
    await memberApi(app, gym.owner, gym.org).get('/membership-plans?include=relations').expect(400).expect(customerHttpErrors.validation);
    for (const query of [`memberId=${other}`, `siteId=${neighbour.casa}`, `siteId=${gym.casa}&memberId=${other}`, `siteId=${gym.rabat}&memberId=${memberId}`]) {
      const { items } = await read(gym, `/membership-plans?${query}`);
      expect(items.flatMap(({ offers }: QuotedPlan) => offers)).toEqual([]);
    }
    for (const user of [gym.reader, neighbour.owner]) {
      await send(gym, '/members/register-and-collect', registration(gym, choice), { user }).expect(403);
    }
    const { body } = await send(gym, '/members/register-and-collect', registration(gym, { ...choice, offerId: foreign })).expect(200);
    expect(body.membershipChanged).toMatchObject({ offerId: null, offers: [{ id }] });
    expect([await saved(gym), await saved(neighbour)]).toEqual(before);
  });

  it('reads the offers before a site is chosen, and those of one member at their own site', async () => {
    const gym = await createGym(admin);
    await addOffer(gym, 'welcome', { audience: 'new' });
    await addOffer(gym, 'loyal', { audience: 'renewal' });
    const { memberId } = await register(gym);
    const { memberId: away } = await register(gym, { siteId: gym.rabat });
    const seen = async (query: string, user?: string) =>
      monthly((await read(gym, `/membership-plans?isActive=true&${query}`, user)).items, gym).offers.map(({ name }) => name);
    for (const user of [gym.owner, gym.cashier]) {
      expect(await seen('include=offers', user)).toEqual(['welcome']);
      expect(await seen(`memberId=${memberId}`, user)).toEqual(['loyal']);
    }
    expect(await seen(`memberId=${away}`)).toEqual(['loyal']);
    expect(await seen(`memberId=${away}`, gym.cashier)).toEqual([]);
    const count = (query: string) => countStatements(() => read(gym, `/membership-plans?isActive=true${query}`));
    expect(await count('&include=offers')).toBe(await count(''));
  });

  it('protects the offer of an amount when SQL runs directly as the runtime role', async () => {
    const [gym, neighbour] = [await createGym(admin), await createGym(admin)];
    const [id, foreign] = [await addOffer(gym, 'direct'), await addOffer(neighbour, 'theirs')];
    const yearly = await addOffer(gym, 'yearly', { plan: gym.yearly });
    const { memberId } = await register(gym);
    const membershipId = randomUUID();
    await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES (${membershipId},${gym.org},${gym.casa},${memberId},${gym.monthly},${NEXT_DATES.startDate},${NEXT_DATES.endDate})`;
    const direct = (statement: SQL, user: string = gym.owner) => harness.database.withIdentityWrite(user, (tx) => tx.execute(statement));
    const refused = async (statement: SQL, code: string) =>
      expectDatabaseCode(await direct(statement).then(() => undefined, (reason: unknown) => reason), code);
    const insert = (offerId: string | null, price: number) => sql`INSERT INTO app.membership_periods
      (organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status,offer_id)
      VALUES (${gym.org}::uuid,${gym.casa}::uuid,${memberId}::uuid,${membershipId}::uuid,'2027-01-01','2027-02-01','2027-01-01',${price},'expected',${offerId}::uuid)`;
    for (const [offerId, price] of [[id, 100], [id, 20000], [null, 15000], [foreign, 15000], [yearly, 15000]] as const) {
      await refused(insert(offerId, price), '23514');
    }
    await refused(sql`INSERT INTO app.membership_periods (offer_name) VALUES ('Direct')`, '42501');
    await direct(insert(id, 15000));
    const [period] = await admin`SELECT id, price_minor::text AS price, offer_name AS name, normal_price_minor::text AS normal
      FROM app.membership_periods WHERE membership_id = ${membershipId}`;
    expect(period).toMatchObject({ price: '15000', name: 'direct', normal: '20000' });
    await refused(sql`UPDATE app.membership_periods SET offer_id = NULL WHERE membership_id = ${membershipId}::uuid`, '42501');
    const [change] = await direct(sql`SELECT private.record_changed_price_payment(${gym.org}::uuid, ${randomUUID()}::uuid, ${period?.id}::uuid,
      ${gym.casa}::uuid, 15000::bigint, 10000::bigint, 'Geste') AS state`);
    expect(change).toEqual({ state: 'conflict' });
    const seen = (user: string) => direct(sql`SELECT * FROM private.member_offers(${gym.org}::uuid, ${gym.casa}::uuid, NULL::uuid, NULL::uuid)`, user);
    expect(await seen(gym.owner)).toHaveLength(2);
    expect(await seen(neighbour.owner)).toHaveLength(0);
  });

  it('keeps the promotion when insurance is due, and leaves the insurance out of its result (#832)', async () => {
    const gym = await createGym(admin);
    const id = await addOffer(gym, 'insured');
    const insure = (required: boolean) => admin`INSERT INTO app.organization_insurance_settings(organization_id,enabled,kind,price_minor,required)
      VALUES (${gym.org},true,'yearly',10000,${required}) ON CONFLICT (organization_id) DO UPDATE SET required = excluded.required`;
    const ask = async (path: string, body: object) => (await send(gym, path, body).expect(200)).body.membershipChanged;
    const lines = (paymentId: string) => admin`SELECT kind, amount_minor::text AS amount FROM app.payment_lines
      WHERE payment_id = ${paymentId} ORDER BY position`;
    const paid = [{ kind: 'membership', amount: '15000' }, { kind: 'insurance', amount: '10000' }];
    const path = '/members/register-and-collect';

    await insure(true);
    const choice = await chosen(gym, id);
    const required = await ask(path, registration(gym, { ...choice, includeInsurance: false }));
    expect(required).toMatchObject({ offerId: id, offers: [{ id }], quote: { version: choice.quoteVersion, totalMinor: '15000' },
      insuranceConfirmation: { quote: { totalMinor: '25000' } } });
    const accepted = { ...choice, includeInsurance: true, insuranceVersion: required.insuranceConfirmation.version };
    const first = await register(gym, accepted);
    expect(first.receipt).toMatchObject({ amountMinor: '25000', offer: { name: 'insured', originalMinor: '20000' } });
    expect(await lines(first.receipt.paymentId)).toEqual(paid);
    expect(await result(gym, id)).toEqual([1, '15000']);

    const normal = await ask(path, registration(gym, { firstName: 'Nora', includeInsurance: false }));
    expect(normal).toMatchObject({ offerId: null, offers: [{ id }], quote: { totalMinor: '20000' }, insuranceConfirmation: { quote: { totalMinor: '30000' } } });

    await insure(false);
    const optional = await ask(path, registration(gym, { firstName: 'Lina', ...choice, includeInsurance: true }));
    expect(optional).toMatchObject({ offerId: id, offers: [{ id }],
      insuranceConfirmation: { quote: { totalMinor: '25000' }, alternative: { quote: { totalMinor: '15000' } } } });
    const second = await register(gym, { firstName: 'Lina', ...choice, includeInsurance: true, insuranceVersion: optional.insuranceConfirmation.version });
    expect(await lines(second.receipt.paymentId)).toEqual(paid);
    const declined = await register(gym, { firstName: 'Sara', ...choice, includeInsurance: false,
      insuranceVersion: optional.insuranceConfirmation.alternative.version });
    expect(await lines(declined.receipt.paymentId)).toEqual([{ kind: 'membership', amount: '15000' }]);
    expect(await result(gym, id)).toEqual([3, '45000']);

    await insure(true);
    const [offer] = await renewalOffers(gym, declined.membershipId);
    const renewed = renewal(gym, { offerId: id, quoteVersion: offer?.quote.version });
    const renewPath = `/membership-deadlines/${declined.membershipId}/renewal`;
    const proposal = await ask(renewPath, { ...renewed, includeInsurance: false });
    expect(proposal).toMatchObject({ offerId: id, offers: [{ id }], insuranceConfirmation: { quote: { totalMinor: '25000' } } });
    const confirmed = { ...renewed, includeInsurance: true, insuranceVersion: proposal.insuranceConfirmation.version };
    await admin`UPDATE app.organization_insurance_settings SET enabled = false WHERE organization_id = ${gym.org}`;
    const noLongerDue = await ask(renewPath, confirmed);
    expect(noLongerDue).toMatchObject({ offerId: id, offers: [{ id }], quote: { totalMinor: '15000' } });
    expect(noLongerDue).not.toHaveProperty('insuranceConfirmation');
    await admin`UPDATE app.organization_insurance_settings SET enabled = true WHERE organization_id = ${gym.org}`;
    const { body } = await send(gym, renewPath, confirmed).expect(201);
    expect(await lines(body.receipt.paymentId)).toEqual(paid);
    expect(await result(gym, id)).toEqual([4, '60000']);
  });

  it('AC16 adds one statement only when an offer is chosen', async () => {
    const gym = await createGym(admin);
    const id = await addOffer(gym, 'counted');
    const choice = await chosen(gym, id);
    const plain = await countStatements(() => register(gym, { firstName: 'Une' }));
    expect(await countStatements(() => register(gym, { firstName: 'Deux', ...choice }))).toBe(plain + 1);
    const withoutOffers = await countStatements(() => read(gym, '/membership-plans?isActive=true'));
    expect(await countStatements(() => plans(gym))).toBe(withoutOffers);
    expect(await countStatements(() => read(gym, '/offers'))).toBe(3);
  });
});
