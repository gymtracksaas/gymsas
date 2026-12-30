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
import { buildRbacTestApp, forbiddenBody, inactiveBody, memberApi } from './support/member-rbac-support.js';

describe('offers of a gym on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: CustomerPostgresHarness['admin'];
  let app: INestApplication;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template' });
    admin = harness.admin;
    app = await buildRbacTestApp({
      database: harness.database, rollout: rbacRolloutFromList('*'), verifyJwt: async (token) => ({ id: token }),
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
    const gym = {
      org: randomUUID(), owner: randomUUID(), manager: randomUUID(), cashier: randomUUID(), withoutPlans: randomUUID(),
      casa: randomUUID(), rabat: randomUUID(), monthly: randomUUID(), yearly: randomUUID(), free: randomUUID(),
    };
    await admin`INSERT INTO auth.users(id) VALUES (${gym.owner}), (${gym.manager}), (${gym.cashier}), (${gym.withoutPlans})`;
    await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${gym.org},'Offer gym',${`offer-${gym.org}`},'active')`;
    await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${gym.casa},${gym.org},'Casa'), (${gym.rabat},${gym.org},'Rabat')`;
    await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES
      (${gym.monthly},${gym.org},'Mensuel',1,250), (${gym.yearly},${gym.org},'Annuel',12,2000), (${gym.free},${gym.org},'Offert',1,0)`;
    await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role)
      VALUES (${randomUUID()},${gym.org},${gym.owner},'owner')`;
    const staff = [
      { user: gym.manager, permissions: null },
      { user: gym.cashier, permissions: ['members.read', 'plans.read', 'payments.collect'] },
      { user: gym.withoutPlans, permissions: ['members.read'] },
    ];
    for (const { user, permissions } of staff) {
      const membership = randomUUID();
      const role = permissions && randomUUID();
      if (role) {
        await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${gym.org},${role},1)`;
        await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key)
          SELECT ${role}::uuid, unnest(${permissions}::text[])`;
      }
      await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,custom_role_id)
        VALUES (${membership},${gym.org},${user},${role ? null : 'manager'},${role})`;
      await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
        VALUES (${gym.org},${membership},${gym.casa})`;
    }
    return gym;
  };
  type Gym = Awaited<ReturnType<typeof createGym>>;

  const day = async (offset: number) => {
    const [row] = await admin<{ day: string }[]>`
      SELECT ((now() AT TIME ZONE 'Africa/Casablanca')::date + ${offset}::integer)::text AS day`;
    if (!row) throw new Error('Missing day');
    return row.day;
  };
  const input = (gym: Gym, changes: object = {}) => ({
    name: 'Rentrée', audience: 'all', reduction: 'percent', amount: null, percentOff: 20,
    startsOn: null, endsOn: null, planIds: [gym.monthly], ...changes,
  });
  const list = async (gym: Gym, query = '', user: string = gym.owner) =>
    (await memberApi(app, user, gym.org).get(`/offers${query}`).expect(200)).body;
  const create = (gym: Gym, changes: object = {}, user: string = gym.owner) =>
    memberApi(app, user, gym.org).post('/offers').send(input(gym, changes));
  const created = async (gym: Gym, changes: object = {}) => String((await create(gym, changes).expect(201)).body.id);
  const update = (gym: Gym, id: string, changes: object = {}, user: string = gym.owner) =>
    memberApi(app, user, gym.org).put(`/offers/${id}`).send(input(gym, changes));
  const act = (gym: Gym, id: string, action: 'start' | 'stop', user: string = gym.owner) =>
    memberApi(app, user, gym.org).put(`/offers/${id}/state`).send({ state: action === 'start' ? 'active' : 'ended' });
  const remove = (gym: Gym, id: string, user: string = gym.owner) => memberApi(app, user, gym.org).delete(`/offers/${id}`);
  const states = async (gym: Gym, query = '', user: string = gym.owner) =>
    Object.fromEntries((await list(gym, query, user)).items.map(({ name, state }: { name: string; state: string }) => [name, state]));
  const historyOf = async (gym: Gym) => (await new GymHistoryService(new CredentialGateService(harness.database))
    .list({ id: gym.owner }, () => ({ organizationId: gym.org, query: { limit: 25, category: 'plan' } }))).items;
  const stored = async (gym: Gym) => {
    const rows = await admin`SELECT to_jsonb(offer) AS offer,
        ARRAY(SELECT plan.membership_plan_id::text FROM app.offer_plans plan WHERE plan.offer_id = offer.id ORDER BY 1) AS plans
      FROM app.offers offer WHERE offer.organization_id = ${gym.org} ORDER BY offer.id`;
    const [{ events }] = await admin<{ events: number }[]>`SELECT count(*)::int AS events
      FROM private.audit_events WHERE organization_id = ${gym.org}`;
    return { rows: rows.map((row) => ({ ...row })), events };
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

  it('AC2 shows the old and the new price of each plan', async () => {
    const [gym, neighbour] = [await createGym(), await createGym()];
    const response = await memberApi(app, gym.owner, gym.org).get('/offers').expect(200);
    expect(response.body).toEqual({ items: [], limit: 25, offset: 0, hasMore: false });
    expect(response.headers['cache-control']).toBe('private, no-store');

    const id = await created(gym, { audience: 'new', planIds: [gym.monthly, gym.yearly] });
    expect((await list(gym)).items).toEqual([{
      id, name: 'Rentrée', audience: 'new', reduction: 'percent', amountMinor: null, percentOff: 20,
      startsOn: null, endsOn: null, state: 'planned', uses: 0, collectedMinor: '0',
      plans: [
        { id: gym.yearly, name: 'Annuel', isActive: true, priceMinor: '200000', offerPriceMinor: '160000' },
        { id: gym.monthly, name: 'Mensuel', isActive: true, priceMinor: '25000', offerPriceMinor: '20000' },
      ],
    }]);
    expect((await list(neighbour)).items).toEqual([]);

    await update(gym, id, { reduction: 'amount', amount: '50.00', percentOff: null }).expect(204);
    expect((await list(gym)).items[0]).toMatchObject({
      reduction: 'amount', amountMinor: '5000', percentOff: null, plans: [{ id: gym.monthly, offerPriceMinor: '20000' }],
    });
    await admin`UPDATE app.membership_plans SET price = 40 WHERE id = ${gym.monthly}`;
    expect((await list(gym)).items[0].plans).toMatchObject([{ priceMinor: '4000', offerPriceMinor: null }]);
  });

  it('AC1 AC7 AC8 AC9 calculates the state from the dates, first and last day included', async () => {
    const gym = await createGym();
    const [longAgo, yesterday, today, tomorrow] = await Promise.all([day(-400), day(-1), day(0), day(1)]);
    await created(gym, { name: 'first day', startsOn: today, endsOn: tomorrow });
    await created(gym, { name: 'last day', startsOn: yesterday, endsOn: today });
    await created(gym, { name: 'tomorrow', startsOn: tomorrow, endsOn: tomorrow });
    await created(gym, { name: 'no dates' });
    await created(gym, { name: 'only an end', endsOn: today });
    await created(gym, { name: 'no end', startsOn: longAgo });
    const over = await created(gym, { name: 'over', startsOn: yesterday, endsOn: today });
    await admin`UPDATE app.offers SET ends_on = starts_on WHERE id = ${over}`;

    expect(await states(gym)).toEqual({
      'first day': 'active', 'last day': 'active', tomorrow: 'planned', 'no dates': 'planned', 'only an end': 'planned',
      'no end': 'active', over: 'ended',
    });
    expect((await list(gym)).items.map(({ state }: { state: string }) => state))
      .toEqual(['active', 'active', 'active', 'planned', 'planned', 'planned', 'ended']);
    const first = await list(gym, '?limit=4');
    const second = await list(gym, '?limit=4&offset=4');
    expect([first.items.length, first.hasMore, second.items.length, second.hasMore]).toEqual([4, true, 3, false]);
    await create(gym, { endsOn: yesterday }).expect(400).expect(customerHttpErrors.validation);
  });

  it('AC1 reads the day of the site where the offer is used', async () => {
    const gym = await createGym();
    await admin`UPDATE app.sites SET timezone = 'Pacific/Kiritimati' WHERE id = ${gym.casa}`;
    await admin`UPDATE app.sites SET timezone = 'Pacific/Pago_Pago' WHERE id = ${gym.rabat}`;
    const [site] = await admin<{ today: string }[]>`SELECT (now() AT TIME ZONE 'Pacific/Kiritimati')::date::text AS today`;
    await created(gym, { startsOn: site?.today });
    expect(await states(gym, `?siteId=${gym.casa}`)).toEqual({ 'Rentrée': 'active' });
    expect(await states(gym, `?siteId=${gym.rabat}`)).toEqual({ 'Rentrée': 'planned' });
  });

  it('AC5 AC7 AC9 starts and stops an offer by hand, once', async () => {
    const gym = await createGym();
    const [today, tomorrow] = await Promise.all([day(0), day(1)]);
    const id = await created(gym, { endsOn: today });
    expect(await states(gym, `?siteId=${gym.casa}`, gym.cashier)).toEqual({});
    await act(gym, id, 'start').expect(204);
    await act(gym, id, 'start').expect(204);
    expect((await list(gym)).items).toMatchObject([{ state: 'active', startsOn: today, endsOn: today }]);
    expect(await states(gym, `?siteId=${gym.casa}`, gym.cashier)).toEqual({ 'Rentrée': 'active' });

    await act(gym, id, 'stop').expect(204);
    await act(gym, id, 'stop').expect(204);
    expect(await states(gym)).toEqual({ 'Rentrée': 'ended' });
    expect(await states(gym, `?siteId=${gym.casa}`, gym.cashier)).toEqual({});
    await act(gym, id, 'start').expect(409).expect(customerHttpErrors.businessConflict);
    await update(gym, id).expect(409).expect(customerHttpErrors.businessConflict);

    const early = await created(gym, { name: 'early', startsOn: tomorrow });
    await act(gym, early, 'start').expect(204);
    expect((await list(gym)).items[0]).toMatchObject({ id: early, state: 'active', startsOn: today });
    expect((await historyOf(gym)).map(({ action }) => action)).toEqual([
      'offer.started', 'offer.created', 'offer.stopped', 'offer.started', 'offer.created',
    ]);
  });

  it('AC3 refuses an offer that leaves nothing to pay and names the plans', async () => {
    const gym = await createGym();
    const id = await created(gym);
    const before = await stored(gym);
    const refusal = (planNames: string[]) => ({
      statusCode: 400, error: 'Bad Request', code: 'OFFER_PRICE_INVALID',
      message: 'The offer must lower the price of every plan and keep it above 0', planNames,
    });
    const whole = { reduction: 'amount', amount: '250.00', percentOff: null, planIds: [gym.monthly, gym.yearly] };
    await create(gym, whole).expect(400, refusal(['Mensuel']));
    await update(gym, id, whole).expect(400, refusal(['Mensuel']));
    await create(gym, { planIds: [gym.free, gym.yearly] }).expect(400, refusal(['Offert']));
    await create(gym, { reduction: 'price', amount: '300.00', percentOff: null, planIds: [gym.yearly, gym.monthly] })
      .expect(400, refusal(['Mensuel']));
    expect(await stored(gym)).toEqual(before);
  });

  it('writes one history line for each real change', async () => {
    const gym = await createGym();
    const id = await created(gym);
    await update(gym, id).expect(204);
    await update(gym, id, {
      name: 'Été', audience: 'renewal', reduction: 'price', amount: '199.00', percentOff: null, planIds: [gym.yearly],
    }).expect(204);
    await remove(gym, id).expect(204);
    await remove(gym, id).expect(404).expect(customerHttpErrors.notFound);
    expect((await list(gym)).items).toEqual([]);
    expect((await stored(gym)).rows).toEqual([]);
    const lines = await historyOf(gym);
    expect(lines.map(({ action, target }) => [action, target])).toEqual([
      ['offer.deleted', { type: 'offer', id, name: 'Été' }],
      ['offer.updated', { type: 'offer', id, name: 'Été' }],
      ['offer.created', { type: 'offer', id, name: 'Rentrée' }],
    ]);
    expect(lines[1]?.changes).toEqual([
      { field: 'name', from: 'Rentrée', to: 'Été' },
      { field: 'audience', from: 'all', to: 'renewal' },
      { field: 'offerPrice', from: null, to: '199.00' },
      { field: 'percentOff', from: '20', to: null },
      { field: 'offerPlans', from: 'Mensuel', to: 'Annuel' },
    ]);
  });

  it('AC6 AC13 lets staff read active offers at their site and change nothing', async () => {
    const [gym, neighbour] = [await createGym(), await createGym()];
    const today = await day(0);
    const id = await created(gym, { startsOn: today });
    await created(gym, { name: 'later' });
    const before = [await stored(gym), await stored(neighbour)];

    for (const user of [gym.manager, gym.cashier]) {
      expect(await states(gym, `?siteId=${gym.casa}`, user)).toEqual({ 'Rentrée': 'active' });
      for (const query of ['', `?siteId=${gym.rabat}`, `?siteId=${neighbour.casa}`]) {
        await memberApi(app, user, gym.org).get(`/offers${query}`).expect(403, forbiddenBody);
      }
    }
    await memberApi(app, gym.withoutPlans, gym.org).get(`/offers?siteId=${gym.casa}`).expect(403, forbiddenBody);
    await memberApi(app, neighbour.owner, gym.org).get('/offers').expect(403, forbiddenBody);
    expect(await states(gym, `?siteId=${neighbour.casa}`)).toEqual({});

    for (const user of [gym.manager, gym.cashier, gym.withoutPlans, neighbour.owner]) {
      await create(gym, {}, user).expect(403, forbiddenBody);
      await update(gym, id, {}, user).expect(403, forbiddenBody);
      await act(gym, id, 'start', user).expect(403, forbiddenBody);
      await act(gym, id, 'stop', user).expect(403, forbiddenBody);
      await remove(gym, id, user).expect(403, forbiddenBody);
    }
    await create(neighbour, { planIds: [gym.monthly] }).expect(404).expect(customerHttpErrors.notFound);
    await update(neighbour, id).expect(404).expect(customerHttpErrors.notFound);
    await act(neighbour, id, 'stop').expect(404).expect(customerHttpErrors.notFound);
    await remove(neighbour, id).expect(404).expect(customerHttpErrors.notFound);
    await create(gym, { organizationId: neighbour.org }).expect(400).expect(customerHttpErrors.validation);
    await act(gym, 'unknown', 'start').expect(400).expect(customerHttpErrors.validation);
    await memberApi(app, gym.owner, gym.org).get('/offers?state=active').expect(400).expect(customerHttpErrors.validation);
    expect([await stored(gym), await stored(neighbour)]).toEqual(before);

    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    await create(gym).expect(409, inactiveBody);
    await act(gym, id, 'stop').expect(409, inactiveBody);
    expect(await stored(gym)).toEqual(before[0]);
  });

  it('protects the offers when SQL runs directly as the runtime role', async () => {
    const [gym, neighbour] = [await createGym(), await createGym()];
    const id = await created(gym);
    const other = await created(neighbour);
    const before = [await stored(gym), await stored(neighbour)];
    const direct = (user: string, statement: SQL) => harness.database.withIdentityWrite(user, (tx) => tx.execute(statement));
    const refused = async (user: string, statement: SQL, code = '42501') => {
      const error: unknown = await direct(user, statement).then(() => undefined, (reason: unknown) => reason);
      expectDatabaseCode(error, code);
    };
    const insert = sql`INSERT INTO app.offers (id, organization_id, name, audience, reduction, percent_off)
      VALUES (${randomUUID()}::uuid, ${gym.org}::uuid, 'Direct', 'all', 'percent', 10)`;
    const choose = sql`INSERT INTO app.offer_plans (organization_id, offer_id, membership_plan_id)
      VALUES (${gym.org}::uuid, ${id}::uuid, ${gym.yearly}::uuid)`;
    const changes = [
      sql`UPDATE app.offers SET name = 'Direct' WHERE id = ${id}::uuid RETURNING id`,
      sql`DELETE FROM app.offers WHERE id = ${id}::uuid RETURNING id`,
      sql`DELETE FROM app.offer_plans WHERE offer_id = ${id}::uuid RETURNING offer_id`,
    ];
    for (const user of [gym.manager, gym.cashier, neighbour.owner]) {
      await refused(user, insert);
      await refused(user, choose);
      for (const change of changes) expect(await direct(user, change)).toHaveLength(0);
    }
    await refused(gym.owner, sql`UPDATE app.offers SET organization_id = ${neighbour.org}::uuid`);
    await refused(gym.owner, sql`UPDATE app.offer_plans SET membership_plan_id = ${gym.yearly}::uuid`);
    await refused(gym.owner, sql`INSERT INTO app.offer_plans (organization_id, offer_id, membership_plan_id)
      VALUES (${gym.org}::uuid, ${other}::uuid, ${gym.monthly}::uuid)`, '23503');
    await refused(gym.owner, sql`INSERT INTO app.offer_plans (organization_id, offer_id, membership_plan_id)
      VALUES (${gym.org}::uuid, ${id}::uuid, ${neighbour.monthly}::uuid)`, '23503');
    await refused(gym.owner, sql`UPDATE app.offers SET percent_off = NULL WHERE id = ${id}::uuid`, '23514');
    for (const table of ['offers', 'offer_plans']) {
      const seen = await harness.database.withIdentity(neighbour.owner, (tx) =>
        tx.execute(sql`SELECT organization_id AS org FROM app.${sql.raw(table)}`));
      expect(seen.map(({ org }) => org)).toEqual([neighbour.org]);
    }
    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    await refused(gym.owner, insert);
    await refused(gym.owner, choose);
    for (const change of changes) expect(await direct(gym.owner, change)).toHaveLength(0);
    expect([await stored(gym), await stored(neighbour)]).toEqual(before);
  });

  it('AC15 stays within the agreed statements', async () => {
    const gym = await createGym();
    let id = '';
    expect(await countStatements(async () => { id = await created(gym); })).toBe(6);
    expect(await countStatements(async () => list(gym))).toBe(3);
    expect(await countStatements(async () => update(gym, id, { name: 'Été' }).expect(204))).toBe(7);
    expect(await countStatements(async () => act(gym, id, 'start').expect(204))).toBe(6);
    expect(await countStatements(async () => act(gym, id, 'start').expect(204))).toBe(4);
    expect(await countStatements(async () => act(gym, id, 'stop').expect(204))).toBe(6);
    expect(await countStatements(async () => remove(gym, id).expect(204))).toBe(5);
  });
});
