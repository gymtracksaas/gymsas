import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import { GymHistoryService } from '../src/gym-history/gym-history.service.js';
import { customerHttpErrors } from './support/customer-http-test.js';
import { expectDatabaseCode, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { buildRbacTestApp, forbiddenBody, inactiveBody, memberApi, notFoundBody } from './support/member-rbac-support.js';

const CLOSURE = { startsOn: '2026-02-10', endsOn: '2026-02-14' };
const STAFF = {
  manager: 'manager' as const,
  closure: ['closures.manage'],
  reader: ['members.read'],
  noSite: ['closures.manage'],
  otherSite: ['closures.manage'],
};

type Gym = {
  org: string;
  siteA: string;
  siteB: string;
  plan: string;
  owner: string;
  staff: Record<keyof typeof STAFF, string>;
};

type Scenario = {
  membershipFull: string;
  membershipEnds: string;
  membershipStarts: string;
  membershipFirst: string;
  membershipLast: string;
  membershipOutside: string;
  membershipArchived: string;
  membershipCancelled: string;
  membershipUnpaid: string;
  membershipOtherSite: string;
  customerFull: string;
  periodFullPaid: string;
  periodFullSecond: string;
  periodFullThird: string;
  periodEnds: string;
  periodStarts: string;
  periodFirst: string;
  periodLast: string;
  periodUnpaidFirst: string;
  periodUnpaidSecond: string;
  periodOtherSite: string;
  paymentFull: string;
  paymentFullSecond: string;
  paymentEnds: string;
};

async function createGym(admin: CustomerPostgresHarness['admin']): Promise<Gym> {
  const org = randomUUID();
  const siteA = randomUUID();
  const siteB = randomUUID();
  const plan = randomUUID();
  const owner = randomUUID();
  await admin`INSERT INTO auth.users(id) VALUES (${owner})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${org},'Closure gym',${`closures-${org}`},'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES
    (${siteA},${org},'Casa A'),(${siteB},${org},'Casa B')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES
    (${plan},${org},'Mensuel',1,250)`;
  await admin`INSERT INTO app.staff_memberships(organization_id,auth_user_id,role,display_name,contact_email)
    VALUES (${org},${owner},'owner','Nadia','nadia@example.test')`;
  const staff = {} as Record<keyof typeof STAFF, string>;
  for (const [name, rights] of Object.entries(STAFF)) {
    const person = randomUUID();
    const membership = randomUUID();
    staff[name as keyof typeof STAFF] = person;
    await admin`INSERT INTO auth.users(id) VALUES (${person})`;
    if (rights === 'manager') {
      await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,display_name,contact_email)
        VALUES (${membership},${org},${person},'manager',${name},${`${name}@example.test`})`;
    } else {
      const role = randomUUID();
      await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${org},${name},1)`;
      for (const permission of rights) {
        await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${role},${permission})`;
      }
      await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,custom_role_id,display_name,contact_email)
        VALUES (${membership},${org},${person},null,${role},${name},${`${name}@example.test`})`;
    }
    if (name === 'noSite') continue;
    await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
      VALUES (${org},${membership},${name === 'otherSite' ? siteB : siteA})`;
  }
  return { org, siteA, siteB, plan, owner, staff: staff as Record<keyof typeof STAFF, string> };
}

async function seedScenario(admin: CustomerPostgresHarness['admin'], gym: Gym): Promise<Scenario> {
  const s = {
    membershipFull: randomUUID(), membershipEnds: randomUUID(), membershipStarts: randomUUID(),
    membershipFirst: randomUUID(), membershipLast: randomUUID(), membershipOutside: randomUUID(),
    membershipArchived: randomUUID(), membershipCancelled: randomUUID(), membershipUnpaid: randomUUID(),
    membershipOtherSite: randomUUID(), customerFull: randomUUID(),
    periodFullPad: randomUUID(), periodFullPaid: randomUUID(), periodFullSecond: randomUUID(), periodFullThird: randomUUID(),
    periodEnds: randomUUID(), periodStarts: randomUUID(), periodFirst: randomUUID(), periodLast: randomUUID(),
    periodOutside: randomUUID(), periodArchived: randomUUID(), periodCancelled: randomUUID(),
    periodUnpaidFirst: randomUUID(), periodUnpaidSecond: randomUUID(), periodOtherSite: randomUUID(),
    paymentFull: randomUUID(), paymentFullSecond: randomUUID(), paymentEnds: randomUUID(),
  };
  const people: Array<[string, string, string, string, string, string, string, boolean]> = [
    [s.membershipFull, gym.siteA, 'A', 'Full', '2026-01-01', '2026-04-30', 'active', false],
    [s.membershipEnds, gym.siteA, 'B', 'Ends', '2026-01-13', '2026-02-12', 'active', false],
    [s.membershipStarts, gym.siteA, 'C', 'Starts', '2026-02-12', '2026-03-11', 'active', false],
    [s.membershipFirst, gym.siteA, 'D', 'First', '2026-01-11', '2026-02-10', 'active', false],
    [s.membershipLast, gym.siteA, 'E', 'Last', '2026-02-14', '2026-03-13', 'active', false],
    [s.membershipOutside, gym.siteA, 'F', 'Outside', '2026-01-09', '2026-02-09', 'active', false],
    [s.membershipArchived, gym.siteA, 'G', 'Archived', '2026-01-01', '2026-03-31', 'active', true],
    [s.membershipCancelled, gym.siteA, 'H', 'Cancelled', '2026-01-01', '2026-03-31', 'cancelled', false],
    [s.membershipUnpaid, gym.siteA, 'I', 'Unpaid', '2026-01-01', '2026-02-28', 'active', false],
    [s.membershipOtherSite, gym.siteB, 'J', 'Other', '2026-01-01', '2026-03-31', 'active', false],
  ];
  const customers = new Map<string, string>();
  for (const [membership, site, first, last, , , , archived] of people) {
    const customer = membership === s.membershipFull ? s.customerFull : randomUUID();
    customers.set(membership, customer);
    await admin`INSERT INTO app.customers(
      id,organization_id,site_id,full_name,first_name,last_name,phone,status,archived_at
    ) VALUES (
      ${customer},${gym.org},${site},${`${first} ${last}`},${first},${last},
      ${`+2126${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`},'active',
      ${archived ? new Date('2026-02-01T10:00:00Z') : null}
    )`;
  }
  for (const [membership, site, , , start, end, status] of people) {
    await admin`INSERT INTO app.memberships(
      id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status
    ) VALUES (${membership},${gym.org},${site},${customers.get(membership)!},${gym.plan},${start}::date,${end}::date,${status})`;
  }
  const periods: Array<[string, string, string, string, string, string]> = [
    [s.periodFullPad, s.membershipFull, gym.siteA, '2026-01-01', '2026-02-01', '2026-01-01'],
    [s.periodFullPaid, s.membershipFull, gym.siteA, '2026-02-01', '2026-03-01', '2026-02-01'],
    [s.periodFullSecond, s.membershipFull, gym.siteA, '2026-03-01', '2026-04-01', '2026-03-01'],
    [s.periodFullThird, s.membershipFull, gym.siteA, '2026-04-01', '2026-05-01', '2026-04-01'],
    [s.periodEnds, s.membershipEnds, gym.siteA, '2026-01-13', '2026-02-13', '2026-01-13'],
    [s.periodStarts, s.membershipStarts, gym.siteA, '2026-02-12', '2026-03-12', '2026-02-12'],
    [s.periodFirst, s.membershipFirst, gym.siteA, '2026-01-11', '2026-02-11', '2026-01-11'],
    [s.periodLast, s.membershipLast, gym.siteA, '2026-02-14', '2026-03-14', '2026-02-14'],
    [s.periodOutside, s.membershipOutside, gym.siteA, '2026-01-09', '2026-02-09', '2026-01-09'],
    [s.periodArchived, s.membershipArchived, gym.siteA, '2026-01-01', '2026-02-01', '2026-01-01'],
    [s.periodCancelled, s.membershipCancelled, gym.siteA, '2026-01-01', '2026-02-01', '2026-01-01'],
    [s.periodUnpaidFirst, s.membershipUnpaid, gym.siteA, '2026-01-01', '2026-02-01', '2026-01-01'],
    [s.periodUnpaidSecond, s.membershipUnpaid, gym.siteA, '2026-02-01', '2026-03-01', '2026-02-01'],
    [s.periodOtherSite, s.membershipOtherSite, gym.siteB, '2026-01-01', '2026-02-01', '2026-01-01'],
  ];
  for (const [id, membership, site, start, end, due] of periods) {
    await admin`INSERT INTO app.membership_periods(
      id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status
    ) VALUES (${id},${gym.org},${site},${customers.get(membership)!},${membership},${start}::date,${end}::date,${due}::date,25000,'expected')`;
  }
  const payments: Array<[string, string, string, string]> = [
    [s.paymentFull, s.periodFullPaid, '2026-02-15T10:00:00Z', gym.owner],
    [s.paymentFullSecond, s.periodFullSecond, '2026-03-15T10:00:00Z', gym.owner],
    [s.paymentEnds, s.periodEnds, '2026-01-20T10:00:00Z', gym.owner],
  ];
  for (const [id, period, received, actor] of payments) {
    await admin`INSERT INTO app.payments(
      id,organization_id,membership_period_id,amount_minor,received_at,recorded_at,recorded_by_auth_user_id,collected_site_id
    ) VALUES (${id},${gym.org},${period},25000,${received}::timestamptz,${received}::timestamptz,${actor},${gym.siteA})`;
    await admin`INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id)
      VALUES (${gym.org},${period},${id})`;
  }
  const { periodFullPad: _pad, ...rest } = s;
  return rest;
}

async function addCustomer(admin: CustomerPostgresHarness['admin'], gym: Gym, name: string, siteId = gym.siteA) {
  const id = randomUUID();
  const [first, ...rest] = name.split(' ');
  await admin`INSERT INTO app.customers(
    id,organization_id,site_id,full_name,first_name,last_name,phone,status
  ) VALUES (
    ${id},${gym.org},${siteId},${name},${first},${rest.join(' ') || first},
    ${`+2126${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`},'active'
  )`;
  return id;
}

async function addMembership(admin: CustomerPostgresHarness['admin'], gym: Gym, input: {
  customerId: string;
  siteId?: string;
  start: string;
  end: string;
  status?: string;
  periods: Array<[string, string, string]>;
}) {
  const id = randomUUID();
  const siteId = input.siteId ?? gym.siteA;
  await admin`INSERT INTO app.memberships(
    id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status
  ) VALUES (
    ${id},${gym.org},${siteId},${input.customerId},${gym.plan},
    ${input.start}::date,${input.end}::date,${input.status ?? 'active'}
  )`;
  const periodIds: string[] = [];
  for (const [startsOn, endsOnExclusive, dueDate] of input.periods) {
    const periodId = randomUUID();
    periodIds.push(periodId);
    await admin`INSERT INTO app.membership_periods(
      id,organization_id,site_id,customer_id,membership_id,
      starts_on,ends_on_exclusive,due_date,price_minor,status
    ) VALUES (
      ${periodId},${gym.org},${siteId},${input.customerId},${id},
      ${startsOn}::date,${endsOnExclusive}::date,${dueDate}::date,25000,'expected'
    )`;
  }
  return { id, periodIds };
}

async function addCrossSiteMembership(admin: CustomerPostgresHarness['admin'], gym: Gym, input: {
  customerId: string;
  siteId: string;
  start: string;
  end: string;
  periods: Array<[string, string, string]>;
}) {
  const id = randomUUID();
  const periodIds: string[] = [];
  await admin.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`;
    await tx`INSERT INTO app.memberships(
      id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status,
      price_minor,interval_months,calendar_rule_id,currency
    ) VALUES (
      ${id},${gym.org},${input.siteId},${input.customerId},${gym.plan},
      ${input.start}::date,${input.end}::date,'active',25000,1,'calendar_anniversary_v1','MAD'
    )`;
    for (const [startsOn, endsOnExclusive, dueDate] of input.periods) {
      const periodId = randomUUID();
      periodIds.push(periodId);
      await tx`INSERT INTO app.membership_periods(
        id,organization_id,site_id,customer_id,membership_id,
        starts_on,ends_on_exclusive,due_date,price_minor,status
      ) VALUES (
        ${periodId},${gym.org},${input.siteId},${input.customerId},${id},
        ${startsOn}::date,${endsOnExclusive}::date,${dueDate}::date,25000,'expected'
      )`;
    }
  });
  return { id, periodIds };
}

async function payPeriod(
  admin: CustomerPostgresHarness['admin'], gym: Gym, periodId: string,
  receivedAt = '2026-03-02T10:00:00Z', siteId = gym.siteA,
) {
  const id = randomUUID();
  await admin`INSERT INTO app.payments(
    id,organization_id,membership_period_id,amount_minor,received_at,recorded_at,
    recorded_by_auth_user_id,collected_site_id
  ) VALUES (
    ${id},${gym.org},${periodId},25000,${receivedAt}::timestamptz,
    ${receivedAt}::timestamptz,${gym.owner},${siteId}
  )`;
  await admin`INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id)
    VALUES (${gym.org},${periodId},${id})`;
  return id;
}

describe('gym closures on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: CustomerPostgresHarness['admin'];
  let app: INestApplication;
  let parallelApp: INestApplication;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 2 });
    admin = harness.admin;
    const options = {
      rollout: rbacRolloutFromList('*'),
      verifyJwt: async (token: string) => ({ id: token }),
    };
    app = await buildRbacTestApp({ database: harness.database, ...options });
    parallelApp = await buildRbacTestApp({
      database: harness.runtimeDatabases[1] ?? harness.database,
      ...options,
    });
  });

  afterAll(async () => {
    try {
      await parallelApp?.close();
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  it('previews, extends once, moves all periods and keeps receipts unchanged', async () => {
    const gym = await createGym(admin);
    const s = await seedScenario(admin, gym);
    const owner = memberApi(app, gym.owner, gym.org);
    const preview = await owner.post('/closures/preview').send({ siteId: gym.siteA, ...CLOSURE }).expect(200);
    expect(preview.body).toMatchObject({
      siteId: gym.siteA, siteName: 'Casa A', startsOn: '2026-02-10', endsOn: '2026-02-14',
      closureDays: 5, concernedCount: 6,
    });
    expect(preview.body.candidates.map((row: { name: string; lostDays: number; newEndDate: string }) =>
      [row.name, row.lostDays, row.newEndDate])).toEqual([
      ['A Full', 5, '2026-05-05'],
      ['B Ends', 3, '2026-02-15'],
      ['C Starts', 3, '2026-03-14'],
      ['D First', 1, '2026-02-11'],
      ['E Last', 1, '2026-03-14'],
      ['I Unpaid', 5, '2026-03-05'],
    ]);
    const siteB = await owner.post('/closures/preview').send({ siteId: gym.siteB, ...CLOSURE }).expect(200);
    expect(siteB.body.concernedCount).toBe(1);
    expect(siteB.body.candidates).toMatchObject([{ name: 'J Other', lostDays: 5, newEndDate: '2026-04-05' }]);

    for (const invalid of [
      { siteId: gym.siteA, startsOn: '2026-02-15', endsOn: '2026-02-10' },
      { siteId: gym.siteA },
      { siteId: gym.siteA, ...CLOSURE, extra: true },
      { siteId: gym.siteA, startsOn: '2026-02-30', endsOn: '2026-03-01' },
      { siteId: 'not-a-uuid', ...CLOSURE },
    ]) {
      await owner.post('/closures/preview').send(invalid).expect(400).expect(customerHttpErrors.validation);
    }

    const manager = memberApi(app, gym.staff.manager, gym.org);
    await manager.post('/closures/preview').send({ siteId: gym.siteA, ...CLOSURE }).expect(403).expect(forbiddenBody);
    await manager.get('/closures').expect(403).expect(forbiddenBody);
    for (const user of [gym.staff.reader, gym.staff.noSite, gym.staff.otherSite]) {
      await memberApi(app, user, gym.org)
        .post('/closures/preview').send({ siteId: gym.siteA, ...CLOSURE }).expect(403).expect(forbiddenBody);
      await memberApi(app, user, gym.org)
        .post('/closures').set('Idempotency-Key', randomUUID())
        .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(403).expect(forbiddenBody);
    }
    const other = await createGym(admin);
    await memberApi(app, other.owner, gym.org)
      .post('/closures/preview').send({ siteId: gym.siteA, ...CLOSURE }).expect(403);
    await owner.post('/closures').send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(400);
    const noCreate = await admin<{ count: number }[]>`SELECT count(*)::int AS count FROM app.site_closures WHERE organization_id = ${gym.org}`;
    expect(noCreate[0]?.count).toBe(0);

    const created = await memberApi(app, gym.staff.closure, gym.org)
      .post('/closures').set('Idempotency-Key', 'closure-create-0001')
      .send({ siteId: gym.siteA, ...CLOSURE, reason: ' Travaux ' }).expect(201);
    const closureId = created.body.closure.id as string;
    expect(created.body.closure).toMatchObject({
      siteId: gym.siteA, siteName: 'Casa A', startsOn: '2026-02-10', endsOn: '2026-02-14', reason: 'Travaux',
    });
    expect(created.body).toMatchObject({ closureDays: 5, concernedCount: 6, activeExtensionCount: 0 });

    const replayCreate = await memberApi(app, gym.staff.closure, gym.org)
      .post('/closures').set('Idempotency-Key', 'closure-create-0001')
      .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(201);
    expect(replayCreate.body.closure.id).toBe(closureId);

    const receipt = async (paymentId: string) => harness.database.withIdentity(gym.owner, (tx) => tx.execute<{
      period_start: string; period_end: string;
    }>(sql`SELECT period_start::text, period_end::text FROM private.payment_receipt_details(
      ${gym.org}::uuid, ARRAY[${paymentId}::uuid]
    )`));
    const receiptBefore = await receipt(s.paymentFull);
    expect(receiptBefore).toMatchObject([{ period_start: '2026-02-01', period_end: '2026-02-28' }]);
    const paymentsBefore = await admin<{
      id: string; membership_period_id: string; amount_minor: string;
      received_at: Date; recorded_at: Date; recorded_by_auth_user_id: string;
    }[]>`SELECT id, membership_period_id, amount_minor::text, received_at, recorded_at,
      recorded_by_auth_user_id FROM app.payments WHERE organization_id = ${gym.org} ORDER BY id`;

    const extended = await memberApi(app, gym.staff.closure, gym.org)
      .post(`/closures/${closureId}/extend`).set('Idempotency-Key', 'closure-extend-0001').send({}).expect(200);
    expect(extended.body.extendedCount).toBe(6);
    expect(extended.body.alreadyExtended).toBe(0);
    expect(extended.body.extended.map((item: { name: string; lostDays: number }) => [item.name, item.lostDays]))
      .toEqual([['A Full', 5], ['B Ends', 3], ['C Starts', 3], ['D First', 1], ['E Last', 1], ['I Unpaid', 5]]);
    const fullChange = extended.body.extended.find((item: { name: string }) => item.name === 'A Full');
    expect(fullChange.periods).toHaveLength(4);
    expect(fullChange.periods).toContainEqual({
      periodId: s.periodFullSecond,
      before: { startsOn: '2026-03-01', endsOnExclusive: '2026-04-01', dueDate: '2026-03-01' },
      after: { startsOn: '2026-03-06', endsOnExclusive: '2026-04-06', dueDate: '2026-03-06' },
    });

    const repeat = await memberApi(app, gym.staff.closure, gym.org)
      .post(`/closures/${closureId}/extend`).set('Idempotency-Key', 'closure-extend-0002').send({}).expect(200);
    expect(repeat.body).toMatchObject({ extendedCount: 0, alreadyExtended: 6, extended: [] });
    const replay = await memberApi(app, gym.staff.closure, gym.org)
      .post(`/closures/${closureId}/extend`).set('Idempotency-Key', 'closure-extend-0001').send({}).expect(200);
    expect(replay.body).toMatchObject({ extendedCount: 0, extended: [] });

    const stored = await admin<{ id: string; end_date: string }[]>`SELECT id, end_date::text FROM app.memberships WHERE organization_id = ${gym.org}`;
    const endDate = Object.fromEntries(stored.map((row) => [row.id, row.end_date]));
    expect(endDate).toMatchObject({
      [s.membershipFull]: '2026-05-05',
      [s.membershipEnds]: '2026-02-15',
      [s.membershipStarts]: '2026-03-14',
      [s.membershipFirst]: '2026-02-11',
      [s.membershipLast]: '2026-03-14',
      [s.membershipUnpaid]: '2026-03-05',
      [s.membershipOutside]: '2026-02-09',
      [s.membershipArchived]: '2026-03-31',
      [s.membershipCancelled]: '2026-03-31',
      [s.membershipOtherSite]: '2026-03-31',
    });

    const periods = await admin<{ id: string; starts_on: string; ends_on_exclusive: string; due_date: string }[]>`
      SELECT id, starts_on::text, ends_on_exclusive::text, due_date::text FROM app.membership_periods
      WHERE organization_id = ${gym.org}`;
    const byId = Object.fromEntries(periods.map((row) => [row.id, row]));
    expect(byId[s.periodFullPaid]).toMatchObject({ starts_on: '2026-02-01', ends_on_exclusive: '2026-03-06', due_date: '2026-02-01' });
    expect(byId[s.periodFullSecond]).toMatchObject({ starts_on: '2026-03-06', ends_on_exclusive: '2026-04-06', due_date: '2026-03-06' });
    expect(byId[s.periodFullThird]).toMatchObject({ starts_on: '2026-04-06', ends_on_exclusive: '2026-05-06', due_date: '2026-04-06' });
    expect(byId[s.periodEnds]).toMatchObject({ starts_on: '2026-01-13', ends_on_exclusive: '2026-02-16', due_date: '2026-01-13' });
    expect(byId[s.periodStarts]).toMatchObject({ starts_on: '2026-02-12', ends_on_exclusive: '2026-03-15', due_date: '2026-02-12' });
    expect(byId[s.periodFirst]).toMatchObject({ starts_on: '2026-01-11', ends_on_exclusive: '2026-02-12', due_date: '2026-01-11' });
    expect(byId[s.periodLast]).toMatchObject({ starts_on: '2026-02-14', ends_on_exclusive: '2026-03-15', due_date: '2026-02-14' });
    expect(byId[s.periodUnpaidSecond]).toMatchObject({ starts_on: '2026-02-01', ends_on_exclusive: '2026-03-06', due_date: '2026-02-01' });
    expect(byId[s.periodOtherSite]).toMatchObject({ starts_on: '2026-01-01', ends_on_exclusive: '2026-02-01', due_date: '2026-01-01' });

    const [extensions] = await admin<{ count: number }[]>`SELECT count(*)::int AS count FROM app.site_closure_extensions
      WHERE organization_id = ${gym.org} AND status = 'active'`;
    expect(extensions?.count).toBe(6);
    const [ledger] = await admin<{ count: number }[]>`SELECT count(*)::int AS count FROM app.site_closure_extension_days
      WHERE organization_id = ${gym.org} AND active`;
    expect(ledger?.count).toBe(5 + 3 + 3 + 1 + 1 + 5);

    const currentPeriod = await owner.get(`/membership-periods/${s.periodFullPaid}`).expect(200);
    expect(currentPeriod.body).toMatchObject({ startsOn: '2026-02-01', endsOnExclusive: '2026-03-06', dueDate: '2026-02-01' });
    const checkout = await owner.get(`/membership-periods/${s.periodFullPaid}/checkout`).expect(200);
    expect(checkout.body.period).toMatchObject({ startsOn: '2026-02-01', endsOnExclusive: '2026-03-01', dueDate: '2026-02-01' });
    expect(await receipt(s.paymentFull)).toEqual(receiptBefore);
    expect(await receipt(s.paymentEnds)).toMatchObject([{ period_start: '2026-01-13', period_end: '2026-02-12' }]);
    const paymentsAfter = await admin<{
      id: string; membership_period_id: string; amount_minor: string;
      received_at: Date; recorded_at: Date; recorded_by_auth_user_id: string;
    }[]>`SELECT id, membership_period_id, amount_minor::text, received_at, recorded_at,
      recorded_by_auth_user_id FROM app.payments WHERE organization_id = ${gym.org} ORDER BY id`;
    expect(paymentsAfter).toEqual(paymentsBefore);

    const detail = await owner.get(`/closures/${closureId}`).expect(200);
    expect(detail.body).toMatchObject({ activeExtensionCount: 6, undoneExtensionCount: 0 });
    expect(detail.body.candidates.find((row: { name: string }) => row.name === 'A Full')).toMatchObject({
      alreadyExtended: true, extensionStatus: 'active', currentEndDate: '2026-05-05', newEndDate: '2026-05-05',
    });
    const list = await owner.get('/closures').expect(200);
    expect(list.body.items).toMatchObject([{ id: closureId, siteName: 'Casa A', closureDays: 5, activeExtensionCount: 6, undoneExtensionCount: 0 }]);

    const audit = await admin<{ event_type: string; metadata: Record<string, unknown> }[]>`
      SELECT event_type, metadata FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'closure.membership_extended'`;
    expect(audit).toHaveLength(6);
    const auditFull = audit.find((row) => (row.metadata as { membershipId?: string }).membershipId === s.membershipFull);
    expect(auditFull).toBeDefined();
    const auditFullPeriods = (auditFull ? auditFull.metadata : {}) as { periods?: unknown[] };
    expect(auditFullPeriods.periods).toHaveLength(4);
    const history = await new GymHistoryService(new CredentialGateService(harness.database))
      .list({ id: gym.owner }, () => ({ organizationId: gym.org, query: { limit: 25, category: 'membership' } }));
    expect(history.items).toHaveLength(6);
    expect(history.items[0]).toMatchObject({
      action: 'closure.membership_extended', category: 'membership',
      changes: expect.arrayContaining([expect.objectContaining({ field: 'endDate' })]),
    });

    const loggedPhone = (await admin<{ phone: string }[]>`SELECT phone FROM app.customers WHERE id = ${s.customerFull}`)[0]!.phone;
    const messageReady = await memberApi(app, gym.staff.closure, gym.org)
      .post(`/membership-deadlines/${s.membershipFull}/message-check`)
      .send({ purpose: 'closure', phone: '+212600000001', endDate: '2026-05-05' }).expect(200);
    expect(messageReady.body).toEqual({ result: 'phone-changed', phone: loggedPhone });
    const messageOk = await memberApi(app, gym.staff.closure, gym.org)
      .post(`/membership-deadlines/${s.membershipFull}/message-check`)
      .send({ purpose: 'closure', phone: loggedPhone, endDate: '2026-05-05' }).expect(200);
    expect(messageOk.body).toEqual({ result: 'ready', phone: loggedPhone });
    const changed = await memberApi(app, gym.staff.closure, gym.org)
      .post(`/membership-deadlines/${s.membershipFull}/message-check`)
      .send({ purpose: 'closure', phone: loggedPhone, endDate: '2026-05-04' }).expect(200);
    expect(changed.body).toEqual({
      result: 'details-changed', phone: loggedPhone,
      details: { purpose: 'closure', endDate: '2026-05-05' },
    });
    await memberApi(app, gym.staff.noSite, gym.org)
      .post(`/membership-deadlines/${s.membershipFull}/message-check`)
      .send({ purpose: 'closure', phone: loggedPhone, endDate: '2026-05-05' }).expect(403).expect(forbiddenBody);
    await manager.post(`/membership-deadlines/${s.membershipFull}/message-check`)
      .send({ purpose: 'closure', phone: loggedPhone, endDate: '2026-05-05' }).expect(403).expect(forbiddenBody);
  });

  it('undo restores only the dates changed by the closure and records the reversal', async () => {
    const gym = await createGym(admin);
    const s = await seedScenario(admin, gym);
    const owner = memberApi(app, gym.owner, gym.org);
    const created = await owner.post('/closures').set('Idempotency-Key', 'undo-create-0001')
      .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(201);
    const closureId = created.body.closure.id as string;
    await owner.post(`/closures/${closureId}/extend`).set('Idempotency-Key', 'undo-extend-0001').send({}).expect(200);
    const undone = await memberApi(app, gym.staff.closure, gym.org)
      .post(`/closures/${closureId}/undo`).set('Idempotency-Key', 'undo-run-0001-key').send({}).expect(200);
    expect(undone.body).toMatchObject({ restoredCount: 6, skippedCount: 0, skipped: [] });
    const replay = await memberApi(app, gym.staff.closure, gym.org)
      .post(`/closures/${closureId}/undo`).set('Idempotency-Key', 'undo-run-0001-key').send({}).expect(200);
    expect(replay.body).toMatchObject({ restoredCount: 0, skippedCount: 0 });
    const secondUndo = await owner.post(`/closures/${closureId}/undo`)
      .set('Idempotency-Key', 'undo-run-0002-key').send({}).expect(200);
    expect(secondUndo.body).toMatchObject({ restoredCount: 0, skippedCount: 0 });

    const memberships = await admin<{ id: string; end_date: string }[]>`SELECT id, end_date::text FROM app.memberships WHERE organization_id = ${gym.org}`;
    expect(Object.fromEntries(memberships.map((row) => [row.id, row.end_date]))).toMatchObject({
      [s.membershipFull]: '2026-04-30', [s.membershipEnds]: '2026-02-12',
      [s.membershipStarts]: '2026-03-11', [s.membershipFirst]: '2026-02-10',
      [s.membershipLast]: '2026-03-13', [s.membershipUnpaid]: '2026-02-28',
    });
    const periods = await admin<{ id: string; starts_on: string; ends_on_exclusive: string; due_date: string }[]>`
      SELECT id, starts_on::text, ends_on_exclusive::text, due_date::text FROM app.membership_periods
      WHERE organization_id = ${gym.org}`;
    const byId = Object.fromEntries(periods.map((row) => [row.id, row]));
    expect(byId[s.periodFullPaid]).toMatchObject({ starts_on: '2026-02-01', ends_on_exclusive: '2026-03-01', due_date: '2026-02-01' });
    expect(byId[s.periodFullSecond]).toMatchObject({ starts_on: '2026-03-01', ends_on_exclusive: '2026-04-01', due_date: '2026-03-01' });
    expect(byId[s.periodFullThird]).toMatchObject({ starts_on: '2026-04-01', ends_on_exclusive: '2026-05-01', due_date: '2026-04-01' });
    expect(byId[s.periodStarts]).toMatchObject({ starts_on: '2026-02-12', ends_on_exclusive: '2026-03-12', due_date: '2026-02-12' });
    const [states] = await admin<{ active: number; inactive: number; undone: number }[]>`
      SELECT
        count(*) FILTER (WHERE status = 'active')::int AS active,
        count(*) FILTER (WHERE status = 'undone')::int AS undone,
        (SELECT count(*)::int FROM app.site_closure_extension_days WHERE organization_id = ${gym.org} AND active) AS inactive
      FROM app.site_closure_extensions WHERE organization_id = ${gym.org}`;
    expect(states).toEqual({ active: 0, undone: 6, inactive: 0 });
    const audit = await admin<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'closure.membership_undo'`;
    expect(audit).toHaveLength(6);
    const auditFull = audit.find((row) => (row.metadata as { membershipId?: string }).membershipId === s.membershipFull);
    expect(auditFull).toBeDefined();
    const auditFullChanges = (auditFull ? auditFull.metadata : {}) as {
      changes?: { endDate?: { from?: string; to?: string } };
    };
    expect(auditFullChanges.changes?.endDate)
      .toEqual({ from: '2026-05-05', to: '2026-04-30' });
    const detail = await owner.get(`/closures/${closureId}`).expect(200);
    expect(detail.body).toMatchObject({ activeExtensionCount: 0, undoneExtensionCount: 6 });
    expect(detail.body.candidates.find((row: { name: string }) => row.name === 'A Full')).toMatchObject({
      alreadyExtended: true, extensionStatus: 'undone', currentEndDate: '2026-04-30',
    });
  });

  it('composes overlapping closures and skips undo when a member changed since the extension', async () => {
    const gym = await createGym(admin);
    const s = await seedScenario(admin, gym);
    const owner = memberApi(app, gym.owner, gym.org);
    const first = await owner.post('/closures').set('Idempotency-Key', 'overlap-create-0001')
      .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Première fermeture' }).expect(201);
    const firstId = first.body.closure.id as string;
    await owner.post(`/closures/${firstId}/extend`).set('Idempotency-Key', 'overlap-extend-0001').send({}).expect(200);

    const overlap = { startsOn: '2026-02-12', endsOn: '2026-02-16' };
    const secondPreview = await owner.post('/closures/preview').send({ siteId: gym.siteA, ...overlap }).expect(200);
    expect(secondPreview.body.concernedCount).toBe(5);
    expect(secondPreview.body.candidates[0]).toMatchObject({ name: 'A Full', lostDays: 2, newEndDate: '2026-05-07' });
    expect(secondPreview.body.candidates.find((row: { name: string }) => row.name === 'B Ends'))
      .toMatchObject({ name: 'B Ends', lostDays: 3, newEndDate: '2026-02-18' });
    const second = await owner.post('/closures').set('Idempotency-Key', 'overlap-create-0002')
      .send({ siteId: gym.siteA, ...overlap, reason: 'Seconde fermeture' }).expect(201);
    const secondId = second.body.closure.id as string;
    const extended = await owner.post(`/closures/${secondId}/extend`)
      .set('Idempotency-Key', 'overlap-extend-0002').send({}).expect(200);
    expect(extended.body.extendedCount).toBe(5);
    const full = await admin<{ end_date: string }[]>`SELECT end_date::text FROM app.memberships WHERE id = ${s.membershipFull}`;
    expect(full[0]?.end_date).toBe('2026-05-07');

    const third = await owner.post('/closures').set('Idempotency-Key', 'overlap-create-0003')
      .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Même dates' }).expect(201);
    const thirdPreview = await owner.post('/closures/preview').send({ siteId: gym.siteA, ...CLOSURE }).expect(200);
    expect(thirdPreview.body.concernedCount).toBe(1);
    expect(thirdPreview.body.candidates).toMatchObject([{
      name: 'D First', lostDays: 1, currentEndDate: '2026-02-11', newEndDate: '2026-02-12',
    }]);
    const thirdExtend = await owner.post(`/closures/${third.body.closure.id}/extend`)
      .set('Idempotency-Key', 'overlap-extend-0003').send({}).expect(200);
    expect(thirdExtend.body).toMatchObject({ extendedCount: 1, alreadyExtended: 0 });
    const repeatThird = await owner.post(`/closures/${third.body.closure.id}/extend`)
      .set('Idempotency-Key', 'overlap-extend-0004').send({}).expect(200);
    expect(repeatThird.body).toMatchObject({ extendedCount: 0, alreadyExtended: 1 });

    const fourth = await owner.post('/closures').set('Idempotency-Key', 'overlap-create-0004')
      .send({ siteId: gym.siteA, startsOn: '2026-02-20', endsOn: '2026-02-21', reason: 'Après fermeture' })
      .expect(201);
    await owner.post(`/closures/${fourth.body.closure.id}/extend`)
      .set('Idempotency-Key', 'overlap-extend-0005').send({ membershipIds: [s.membershipFull] }).expect(200);
    const skippedFirst = await owner.post(`/closures/${firstId}/undo`)
      .set('Idempotency-Key', 'overlap-undo-0001').send({}).expect(200);
    expect(skippedFirst.body.restoredCount).toBe(0);
    expect(skippedFirst.body.skippedCount).toBe(6);

    const undoSecond = await owner.post(`/closures/${secondId}/undo`)
      .set('Idempotency-Key', 'overlap-undo-0002').send({}).expect(200);
    expect(undoSecond.body.restoredCount).toBe(4);
    expect(undoSecond.body.skippedCount).toBe(1);
    expect(undoSecond.body.skipped[0]).toMatchObject({ membershipId: s.membershipFull, reason: 'changed' });
    const undoThird = await owner.post(`/closures/${third.body.closure.id}/undo`)
      .set('Idempotency-Key', 'overlap-undo-0003').send({}).expect(200);
    expect(undoThird.body).toMatchObject({ restoredCount: 1, skippedCount: 0 });
  });

  it('refuses every direct API read or change from another gym or unauthorized staff without writing', async () => {
    const gym = await createGym(admin);
    const s = await seedScenario(admin, gym);
    const other = await createGym(admin);
    const owner = memberApi(app, gym.owner, gym.org);
    const created = await owner.post('/closures').set('Idempotency-Key', 'rbac-create-0001')
      .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(201);
    const id = created.body.closure.id as string;
    const before = await admin<{ end_date: string }[]>`SELECT end_date::text FROM app.memberships WHERE id = ${s.membershipFull}`;
    const deniedList = [
      memberApi(app, gym.staff.manager, gym.org),
      memberApi(app, gym.staff.reader, gym.org),
      memberApi(app, other.owner, gym.org),
    ];
    for (const client of deniedList) {
      await client.get('/closures').expect(403).expect(forbiddenBody);
    }
    for (const user of [gym.staff.noSite, gym.staff.otherSite]) {
      const list = await memberApi(app, user, gym.org).get('/closures').expect(200);
      expect(list.body).toMatchObject({ items: [], hasMore: false });
    }
    const operations = [
      memberApi(app, gym.staff.manager, gym.org),
      memberApi(app, gym.staff.reader, gym.org),
      memberApi(app, gym.staff.noSite, gym.org),
      memberApi(app, gym.staff.otherSite, gym.org),
      memberApi(app, other.owner, gym.org),
    ];
    for (const client of operations) {
      const detail = await client.get(`/closures/${id}`);
      expect([403, 404]).toContain(detail.status);
      const extend = await client.post(`/closures/${id}/extend`).set('Idempotency-Key', randomUUID()).send({});
      expect([403, 404]).toContain(extend.status);
      const undo = await client.post(`/closures/${id}/undo`).set('Idempotency-Key', randomUUID()).send({});
      expect([403, 404]).toContain(undo.status);
      await client.post('/closures/preview').send({ siteId: gym.siteA, ...CLOSURE }).expect(403).expect(forbiddenBody);
      await client.post('/closures').set('Idempotency-Key', randomUUID())
        .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(403).expect(forbiddenBody);
    }
    await memberApi(app, other.owner, other.org).get(`/closures/${id}`).expect(404).expect(notFoundBody);
    const [closures] = await admin<{ count: number }[]>`SELECT count(*)::int AS count FROM app.site_closures
      WHERE organization_id = ${gym.org}`;
    expect(closures?.count).toBe(1);
    const [extensions] = await admin<{ count: number }[]>`SELECT count(*)::int AS count FROM app.site_closure_extensions
      WHERE organization_id = ${gym.org}`;
    expect(extensions?.count).toBe(0);
    const after = await admin<{ end_date: string }[]>`SELECT end_date::text FROM app.memberships WHERE id = ${s.membershipFull}`;
    expect(after[0]?.end_date).toBe(before[0]?.end_date);

    const visible = async (identity: string) => (await harness.database.withIdentity(identity, (tx) =>
      tx.execute<{ id: string }>(sql`SELECT id FROM app.site_closures WHERE id = ${id}::uuid`))).length;
    expect(await visible(gym.owner)).toBe(1);
    expect(await visible(gym.staff.closure)).toBe(1);
    for (const identity of [
      gym.staff.manager, gym.staff.reader, gym.staff.noSite, gym.staff.otherSite, other.owner,
    ]) {
      expect(await visible(identity)).toBe(0);
    }
    const directWrite = async (identity: string, statement: ReturnType<typeof sql>) =>
      harness.database.withIdentityWrite(identity, (tx) => tx.execute(statement)).catch((error: unknown) => error);
    expectDatabaseCode(await directWrite(gym.owner, sql`
      INSERT INTO app.site_closures(organization_id, site_id, starts_on, ends_on, reason, created_by_auth_user_id)
      VALUES (${gym.org}::uuid, ${gym.siteA}::uuid, '2026-03-01', '2026-03-02', 'Direct', ${gym.owner}::uuid)
    `), '42501');
    expectDatabaseCode(await directWrite(gym.owner, sql`
      DELETE FROM app.site_closures WHERE id = ${id}::uuid RETURNING id
    `), '42501');
    const directExtend = await harness.database.withIdentityWrite(other.owner, (tx) =>
      tx.execute<{ result: { state: string } }>(sql`
        SELECT private.extend_site_closure(${gym.org}::uuid, ${id}::uuid, NULL::uuid[]) AS result
      `));
    expect(directExtend[0]?.result).toEqual({ state: 'denied' });
    const directUndo = await harness.database.withIdentityWrite(gym.staff.otherSite, (tx) =>
      tx.execute<{ result: { state: string } }>(sql`
        SELECT private.undo_site_closure(${gym.org}::uuid, ${id}::uuid) AS result
      `));
    expect(directUndo[0]?.result).toEqual({ state: 'denied' });
    const directPreview = await harness.database.withIdentityWrite(other.owner, (tx) =>
      tx.execute<{ result: { state: string } }>(sql`
        SELECT private.site_closure_preview(
          ${gym.org}::uuid, ${gym.siteA}::uuid, '2026-02-10'::date, '2026-02-14'::date, 25, 0
        ) AS result
      `));
    expect(directPreview[0]?.result).toEqual({ state: 'denied' });
    const unchanged = await admin<{ end_date: string }[]>`SELECT end_date::text FROM app.memberships WHERE id = ${s.membershipFull}`;
    expect(unchanged[0]?.end_date).toBe(before[0]?.end_date);
    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    await owner.post('/closures/preview').send({ siteId: gym.siteA, ...CLOSURE }).expect(409).expect(inactiveBody);
    await owner.post(`/closures/${id}/extend`).set('Idempotency-Key', randomUUID()).send({}).expect(409).expect(inactiveBody);
  });

  it('paginates preview and detail and extends bounded groups with the old request shapes', async () => {
    const gym = await createGym(admin);
    const s = await seedScenario(admin, gym);
    const owner = memberApi(app, gym.owner, gym.org);

    const oldPreview = await owner.post('/closures/preview').send({ siteId: gym.siteA, ...CLOSURE }).expect(200);
    expect(oldPreview.body).toMatchObject({
      concernedCount: 6, limit: 25, offset: 0, hasMore: false,
    });
    const firstPreview = await owner.post('/closures/preview?limit=2&offset=1')
      .send({ siteId: gym.siteA, ...CLOSURE }).expect(200);
    expect(firstPreview.body).toMatchObject({
      concernedCount: 6, limit: 2, offset: 1, hasMore: true,
    });
    expect(firstPreview.body.candidates.map((row: { name: string }) => row.name)).toEqual(['B Ends', 'C Starts']);
    expect(Object.keys(firstPreview.body.candidates[0]).sort()).toEqual([
      'currentEndDate', 'lostDays', 'memberCode', 'membershipId', 'movedCount',
      'movedEndDate', 'movedStartDate', 'name', 'newEndDate', 'skipReason',
    ]);
    const lastPreview = await owner.post('/closures/preview?limit=2&offset=4')
      .send({ siteId: gym.siteA, ...CLOSURE }).expect(200);
    expect(lastPreview.body).toMatchObject({ limit: 2, offset: 4, hasMore: false });
    expect(lastPreview.body.candidates.map((row: { name: string }) => row.name)).toEqual(['E Last', 'I Unpaid']);
    for (const query of ['limit=0', 'limit=101', 'offset=-1', 'offset=100001', 'limit=1&limit=2']) {
      await owner.post(`/closures/preview?${query}`)
        .send({ siteId: gym.siteA, ...CLOSURE }).expect(400).expect(customerHttpErrors.validation);
    }

    const created = await owner.post('/closures').set('Idempotency-Key', 'page-create-0001')
      .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(201);
    const closureId = created.body.closure.id as string;
    expect(created.body).toMatchObject({ limit: 25, offset: 0, hasMore: false });
    const detailPage = await owner.get(`/closures/${closureId}?limit=2&offset=2`).expect(200);
    expect(detailPage.body).toMatchObject({
      concernedCount: 6, limit: 2, offset: 2, hasMore: true, activeExtensionCount: 0,
    });
    expect(detailPage.body.candidates.map((row: { name: string }) => row.name)).toEqual(['C Starts', 'D First']);
    expect(detailPage.body.candidates[0]).toMatchObject({
      membershipId: s.membershipStarts, memberId: expect.any(String), firstName: 'C',
      phone: expect.any(String),
    });
    await owner.get(`/closures/${closureId}?limit=0`).expect(400).expect(customerHttpErrors.validation);

    const subset = [s.membershipFull, s.membershipEnds];
    const grouped = await owner.post(`/closures/${closureId}/extend`)
      .set('Idempotency-Key', 'page-extend-0001').send({ membershipIds: subset }).expect(200);
    expect(grouped.body).toMatchObject({ extendedCount: 2, alreadyExtended: 0 });
    expect(grouped.body.extended.map((item: { name: string }) => item.name)).toEqual(['A Full', 'B Ends']);
    expect(grouped.body.detail).toMatchObject({
      limit: 25, offset: 0, hasMore: false, activeExtensionCount: 2,
    });
    const repeated = await owner.post(`/closures/${closureId}/extend`)
      .set('Idempotency-Key', 'page-extend-0002').send({ membershipIds: subset }).expect(200);
    expect(repeated.body).toMatchObject({ extendedCount: 0, alreadyExtended: 2, extended: [] });
    const untouched = await admin<{ end_date: string }[]>`SELECT end_date::text FROM app.memberships WHERE id = ${s.membershipStarts}`;
    expect(untouched[0]?.end_date).toBe('2026-03-11');

    const oldBodyExtend = await owner.post(`/closures/${closureId}/extend`)
      .set('Idempotency-Key', 'page-extend-0003').send({}).expect(200);
    expect(oldBodyExtend.body).toMatchObject({ extendedCount: 4, alreadyExtended: 2 });
    const oldBodyRepeat = await owner.post(`/closures/${closureId}/extend`)
      .set('Idempotency-Key', 'page-extend-0004').send({}).expect(200);
    expect(oldBodyRepeat.body).toMatchObject({ extendedCount: 0, alreadyExtended: 6, extended: [] });
  });

  it('extends each membership once when two confirmations arrive together', async () => {
    const gym = await createGym(admin);
    const s = await seedScenario(admin, gym);
    const owner = memberApi(app, gym.owner, gym.org);
    const created = await owner.post('/closures').set('Idempotency-Key', 'race-create-0001')
      .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(201);
    const closureId = created.body.closure.id as string;
    const parallelOwner = memberApi(parallelApp, gym.owner, gym.org);
    const responses = await Promise.all([
      owner.post(`/closures/${closureId}/extend`).set('Idempotency-Key', 'race-extend-0001').send({}).expect(200),
      parallelOwner.post(`/closures/${closureId}/extend`).set('Idempotency-Key', 'race-extend-0002').send({}).expect(200),
    ]);
    const extendedCounts = responses.map((response) => response.body.extendedCount as number);
    const alreadyCounts = responses.map((response) => response.body.alreadyExtended as number);
    expect(extendedCounts.sort((a, b) => a - b)).toEqual([0, 6]);
    expect(alreadyCounts.sort((a, b) => a - b)).toEqual([0, 6]);
    const [extensions] = await admin<{ count: number }[]>`SELECT count(*)::int AS count
      FROM app.site_closure_extensions WHERE organization_id = ${gym.org} AND closure_id = ${closureId}::uuid`;
    expect(extensions?.count).toBe(6);
    const [days] = await admin<{ count: number }[]>`SELECT count(*)::int AS count
      FROM app.site_closure_extension_days WHERE organization_id = ${gym.org} AND active`;
    expect(days?.count).toBe(18);
    const [full] = await admin<{ end_date: string }[]>`SELECT end_date::text FROM app.memberships WHERE id = ${s.membershipFull}`;
    expect(full?.end_date).toBe('2026-05-05');
  });

  it('undo skips edited, renewed, cancelled and later-closure memberships without overwriting them', async () => {
    const gym = await createGym(admin);
    const s = await seedScenario(admin, gym);
    const owner = memberApi(app, gym.owner, gym.org);
    const created = await owner.post('/closures').set('Idempotency-Key', 'conflict-create-0001')
      .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(201);
    const closureId = created.body.closure.id as string;
    await owner.post(`/closures/${closureId}/extend`).set('Idempotency-Key', 'conflict-extend-0001')
      .send({}).expect(200);

    await owner.patch(`/memberships/${s.membershipFull}`).send({ status: 'suspended' }).expect(200);
    await owner.patch(`/memberships/${s.membershipStarts}`).send({ status: 'cancelled' }).expect(200);
    const renewal = await owner.post(`/membership-deadlines/${s.membershipEnds}/renewal`)
      .send({ planId: gym.plan, startDate: '2026-02-16', endDate: '2026-03-15', price: '250.00' })
      .expect(201);
    expect(renewal.body).toMatchObject({ id: expect.any(String), periodId: expect.any(String) });
    const later = await owner.post('/closures').set('Idempotency-Key', 'conflict-create-0002')
      .send({ siteId: gym.siteA, startsOn: '2026-02-01', endsOn: '2026-02-02', reason: 'Autre fermeture' })
      .expect(201);
    const laterId = later.body.closure.id as string;
    const laterExtend = await owner.post(`/closures/${laterId}/extend`)
      .set('Idempotency-Key', 'conflict-extend-0002').send({ membershipIds: [s.membershipFirst] }).expect(200);
    expect(laterExtend.body).toMatchObject({ extendedCount: 1, alreadyExtended: 0 });
    await admin`
      UPDATE app.membership_periods
      SET status = 'cancelled', cancelled_at = now(),
        cancelled_by_auth_user_id = ${gym.owner}::uuid, cancel_reason = 'Test'
      WHERE id = ${s.periodUnpaidSecond}::uuid
    `;

    const undone = await owner.post(`/closures/${closureId}/undo`)
      .set('Idempotency-Key', 'conflict-undo-0001').send({}).expect(200);
    expect(undone.body).toMatchObject({ restoredCount: 1, skippedCount: 5 });
    expect(undone.body.restored.map((item: { membershipId: string }) => item.membershipId))
      .toEqual([s.membershipLast]);
    const skippedIds = (undone.body.skipped as Array<{ membershipId: string; reason: string }>)
      .map((entry) => entry.membershipId).sort();
    expect(skippedIds).toEqual([
      s.membershipFull, s.membershipEnds, s.membershipStarts, s.membershipFirst, s.membershipUnpaid,
    ].sort());
    expect((undone.body.skipped as Array<{ reason: string }>).every((entry) => entry.reason === 'changed')).toBe(true);

    const memberships = await admin<{ id: string; end_date: string }[]>`
      SELECT id, end_date::text FROM app.memberships WHERE organization_id = ${gym.org}`;
    const ends = Object.fromEntries(memberships.map((row) => [row.id, row.end_date]));
    expect(ends).toMatchObject({
      [s.membershipFull]: '2026-05-05',
      [s.membershipEnds]: '2026-02-15',
      [s.membershipStarts]: '2026-03-14',
      [s.membershipFirst]: '2026-02-13',
      [s.membershipUnpaid]: '2026-03-05',
      [s.membershipLast]: '2026-03-13',
    });
    const periods = await admin<{ id: string; starts_on: string; ends_on_exclusive: string; status: string }[]>`
      SELECT id, starts_on::text, ends_on_exclusive::text, status FROM app.membership_periods
      WHERE organization_id = ${gym.org}`;
    const periodsById = Object.fromEntries(periods.map((row) => [row.id, row]));
    expect(periodsById[s.periodFullPaid]).toMatchObject({
      starts_on: '2026-02-01', ends_on_exclusive: '2026-03-06',
    });
    expect(periodsById[s.periodLast]).toMatchObject({
      starts_on: '2026-02-14', ends_on_exclusive: '2026-03-14',
    });
    expect(periodsById[s.periodUnpaidSecond]).toMatchObject({ status: 'cancelled' });
    const firstDetail = await owner.get(`/closures/${closureId}`).expect(200);
    expect(firstDetail.body).toMatchObject({ activeExtensionCount: 5, undoneExtensionCount: 1 });
    const laterDetail = await owner.get(`/closures/${laterId}`).expect(200);
    expect(laterDetail.body).toMatchObject({ activeExtensionCount: 1, undoneExtensionCount: 0 });
    const [undoHistory] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'closure.membership_undo'`;
    expect(undoHistory?.count).toBe(1);
  });

  it('moves a paid renewal chain, preserves its receipt and restores the chain on undo', async () => {
    const gym = await createGym(admin);
    const owner = memberApi(app, gym.owner, gym.org);
    const customer = await addCustomer(admin, gym, 'Renewal Paid');
    const first = await addMembership(admin, gym, {
      customerId: customer, start: '2026-01-01', end: '2026-02-28',
      periods: [['2026-01-01', '2026-02-01', '2026-01-01'], ['2026-02-01', '2026-03-01', '2026-02-01']],
    });
    const renewal = await addMembership(admin, gym, {
      customerId: customer, start: '2026-03-01', end: '2026-03-31',
      periods: [['2026-03-01', '2026-04-01', '2026-03-01']],
    });
    const payment = await payPeriod(admin, gym, renewal.periodIds[0]!);
    const receipt = async () => harness.database.withIdentity(gym.owner, (tx) => tx.execute<{
      period_start: string; period_end: string;
    }>(sql`SELECT period_start::text, period_end::text FROM private.payment_receipt_details(
      ${gym.org}::uuid, ARRAY[${payment}::uuid]
    )`));
    const receiptBefore = await receipt();
    expect(receiptBefore).toMatchObject([{ period_start: '2026-03-01', period_end: '2026-03-31' }]);

    const preview = await owner.post('/closures/preview').send({ siteId: gym.siteA, ...CLOSURE }).expect(200);
    expect(preview.body).toMatchObject({ concernedCount: 1 });
    expect(preview.body.candidates).toMatchObject([{
      membershipId: first.id, name: 'Renewal Paid', lostDays: 5, newEndDate: '2026-03-05',
      movedCount: 1, movedStartDate: '2026-03-06', movedEndDate: '2026-04-05', skipReason: null,
    }]);

    const created = await owner.post('/closures').set('Idempotency-Key', 'renewal-create-0001')
      .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(201);
    const closureId = created.body.closure.id as string;
    const detailBefore = await owner.get(`/closures/${closureId}`).expect(200);
    expect(detailBefore.body.candidates[0]).toMatchObject({
      membershipId: first.id, movedCount: 1, movedStartDate: '2026-03-06',
      movedEndDate: '2026-04-05', skipReason: null,
    });

    const extended = await owner.post(`/closures/${closureId}/extend`)
      .set('Idempotency-Key', 'renewal-extend-0001').send({}).expect(200);
    expect(extended.body).toMatchObject({ extendedCount: 2, alreadyExtended: 0, skippedCount: 0, skipped: [] });
    const firstChange = extended.body.extended.find((item: { membershipId: string }) => item.membershipId === first.id);
    expect(firstChange).toMatchObject({
      beforeStartDate: '2026-01-01', afterStartDate: '2026-01-01',
      beforeEndDate: '2026-02-28', afterEndDate: '2026-03-05', lostDays: 5,
    });
    const renewalChange = extended.body.extended.find((item: { membershipId: string }) => item.membershipId === renewal.id);
    expect(renewalChange).toMatchObject({
      beforeStartDate: '2026-03-01', afterStartDate: '2026-03-06',
      beforeEndDate: '2026-03-31', afterEndDate: '2026-04-05', lostDays: 0,
    });
    expect(renewalChange.periods).toContainEqual({
      periodId: renewal.periodIds[0],
      before: { startsOn: '2026-03-01', endsOnExclusive: '2026-04-01', dueDate: '2026-03-01' },
      after: { startsOn: '2026-03-06', endsOnExclusive: '2026-04-06', dueDate: '2026-03-06' },
    });

    const stored = await admin<{ id: string; start_date: string; end_date: string }[]>`
      SELECT id, start_date::text, end_date::text FROM app.memberships WHERE organization_id = ${gym.org}`;
    const byId = Object.fromEntries(stored.map((row) => [row.id, row]));
    expect(byId[first.id]).toMatchObject({ start_date: '2026-01-01', end_date: '2026-03-05' });
    expect(byId[renewal.id]).toMatchObject({ start_date: '2026-03-06', end_date: '2026-04-05' });
    const [renewalPeriod] = await admin<{ starts_on: string; ends_on_exclusive: string; due_date: string }[]>`
      SELECT starts_on::text, ends_on_exclusive::text, due_date::text FROM app.membership_periods
      WHERE id = ${renewal.periodIds[0]!}::uuid`;
    expect(renewalPeriod).toEqual({
      starts_on: '2026-03-06', ends_on_exclusive: '2026-04-06', due_date: '2026-03-06',
    });
    expect(await receipt()).toEqual(receiptBefore);
    const history = await admin<{ metadata: { changes?: Record<string, unknown> } }[]>`
      SELECT metadata FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'closure.membership_extended'
        AND resource_id = ${renewal.id}::uuid`;
    expect(history).toHaveLength(1);
    expect(history[0]?.metadata.changes).toMatchObject({
      startDate: { from: '2026-03-01', to: '2026-03-06' },
      endDate: { from: '2026-03-31', to: '2026-04-05' },
    });

    const repeated = await owner.post(`/closures/${closureId}/extend`)
      .set('Idempotency-Key', 'renewal-extend-0002').send({}).expect(200);
    expect(repeated.body).toMatchObject({ extendedCount: 0, alreadyExtended: 2, skippedCount: 0 });
    const undone = await owner.post(`/closures/${closureId}/undo`)
      .set('Idempotency-Key', 'renewal-undo-0001').send({}).expect(200);
    expect(undone.body).toMatchObject({ restoredCount: 2, skippedCount: 0, skipped: [] });
    const restored = await admin<{ id: string; start_date: string; end_date: string }[]>`
      SELECT id, start_date::text, end_date::text FROM app.memberships WHERE organization_id = ${gym.org}`;
    const restoredById = Object.fromEntries(restored.map((row) => [row.id, row]));
    expect(restoredById[first.id]).toMatchObject({ start_date: '2026-01-01', end_date: '2026-02-28' });
    expect(restoredById[renewal.id]).toMatchObject({ start_date: '2026-03-01', end_date: '2026-03-31' });
    const [restoredPeriod] = await admin<{ starts_on: string; ends_on_exclusive: string; due_date: string }[]>`
      SELECT starts_on::text, ends_on_exclusive::text, due_date::text FROM app.membership_periods
      WHERE id = ${renewal.periodIds[0]!}::uuid`;
    expect(restoredPeriod).toEqual({
      starts_on: '2026-03-01', ends_on_exclusive: '2026-04-01', due_date: '2026-03-01',
    });
    expect(await receipt()).toEqual(receiptBefore);
  });

  it('absorbs small gaps, leaves large gaps alone and cascades three linked memberships', async () => {
    const gym = await createGym(admin);
    const owner = memberApi(app, gym.owner, gym.org);
    const rootPeriods: Array<[string, string, string]> = [
      ['2026-01-01', '2026-02-01', '2026-01-01'], ['2026-02-01', '2026-03-01', '2026-02-01'],
    ];
    const smallCustomer = await addCustomer(admin, gym, 'Small Gap');
    const smallA = await addMembership(admin, gym, {
      customerId: smallCustomer, start: '2026-01-01', end: '2026-02-28', periods: rootPeriods,
    });
    const smallB = await addMembership(admin, gym, {
      customerId: smallCustomer, start: '2026-03-03', end: '2026-04-02',
      periods: [['2026-03-03', '2026-04-03', '2026-03-03']],
    });
    const largeCustomer = await addCustomer(admin, gym, 'Large Gap');
    const largeA = await addMembership(admin, gym, {
      customerId: largeCustomer, start: '2026-01-01', end: '2026-02-28', periods: rootPeriods,
    });
    const largeB = await addMembership(admin, gym, {
      customerId: largeCustomer, start: '2026-03-10', end: '2026-04-09',
      periods: [['2026-03-10', '2026-04-10', '2026-03-10']],
    });
    const threeCustomer = await addCustomer(admin, gym, 'Three Links');
    const threeA = await addMembership(admin, gym, {
      customerId: threeCustomer, start: '2026-01-01', end: '2026-02-28', periods: rootPeriods,
    });
    const threeB = await addMembership(admin, gym, {
      customerId: threeCustomer, start: '2026-03-01', end: '2026-03-31',
      periods: [['2026-03-01', '2026-04-01', '2026-03-01']],
    });
    const threeC = await addMembership(admin, gym, {
      customerId: threeCustomer, start: '2026-04-01', end: '2026-04-30',
      periods: [['2026-04-01', '2026-05-01', '2026-04-01']],
    });

    const preview = await owner.post('/closures/preview').send({ siteId: gym.siteA, ...CLOSURE }).expect(200);
    expect(preview.body).toMatchObject({ concernedCount: 3 });
    const previewById = Object.fromEntries(preview.body.candidates.map((row: { membershipId: string }) => [row.membershipId, row]));
    expect(previewById[smallA.id]).toMatchObject({
      movedCount: 1, movedStartDate: '2026-03-06', movedEndDate: '2026-04-05', skipReason: null,
    });
    expect(previewById[largeA.id]).toMatchObject({
      movedCount: 0, movedStartDate: null, movedEndDate: null, skipReason: null,
    });
    expect(previewById[threeA.id]).toMatchObject({
      movedCount: 2, movedStartDate: '2026-03-06', movedEndDate: '2026-05-05', skipReason: null,
    });

    const created = await owner.post('/closures').set('Idempotency-Key', 'small-gap-create-0001')
      .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(201);
    const extended = await owner.post(`/closures/${created.body.closure.id}/extend`)
      .set('Idempotency-Key', 'small-gap-extend-0001').send({}).expect(200);
    expect(extended.body).toMatchObject({ extendedCount: 6, alreadyExtended: 0, skippedCount: 0 });

    const memberships = await admin<{ id: string; start_date: string; end_date: string }[]>`
      SELECT id, start_date::text, end_date::text FROM app.memberships WHERE organization_id = ${gym.org}`;
    const dates = Object.fromEntries(memberships.map((row) => [row.id, row]));
    expect(dates[smallA.id]).toMatchObject({ start_date: '2026-01-01', end_date: '2026-03-05' });
    expect(dates[smallB.id]).toMatchObject({ start_date: '2026-03-06', end_date: '2026-04-05' });
    expect(dates[largeA.id]).toMatchObject({ start_date: '2026-01-01', end_date: '2026-03-05' });
    expect(dates[largeB.id]).toMatchObject({ start_date: '2026-03-10', end_date: '2026-04-09' });
    expect(dates[threeA.id]).toMatchObject({ start_date: '2026-01-01', end_date: '2026-03-05' });
    expect(dates[threeB.id]).toMatchObject({ start_date: '2026-03-06', end_date: '2026-04-05' });
    expect(dates[threeC.id]).toMatchObject({ start_date: '2026-04-06', end_date: '2026-05-05' });
    const largeRenewalPeriod = await admin<{ starts_on: string; ends_on_exclusive: string }[]>`
      SELECT starts_on::text, ends_on_exclusive::text FROM app.membership_periods
      WHERE id = ${largeB.periodIds[0]!}::uuid`;
    expect(largeRenewalPeriod[0]).toEqual({ starts_on: '2026-03-10', ends_on_exclusive: '2026-04-10' });
    const [extensions] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.site_closure_extensions
      WHERE organization_id = ${gym.org} AND status = 'active'`;
    expect(extensions?.count).toBe(6);
    const [unmoved] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.site_closure_extensions
      WHERE organization_id = ${gym.org} AND membership_id = ${largeB.id}::uuid`;
    expect(unmoved?.count).toBe(0);
  });

  it('gives a renewal across the closure boundary its own lost days once and moves it once', async () => {
    const gym = await createGym(admin);
    const owner = memberApi(app, gym.owner, gym.org);
    const customer = await addCustomer(admin, gym, 'Boundary Chain');
    const first = await addMembership(admin, gym, {
      customerId: customer, start: '2026-01-13', end: '2026-02-12',
      periods: [['2026-01-13', '2026-02-13', '2026-01-13']],
    });
    const renewal = await addMembership(admin, gym, {
      customerId: customer, start: '2026-02-13', end: '2026-03-12',
      periods: [['2026-02-13', '2026-03-13', '2026-02-13']],
    });

    const preview = await owner.post('/closures/preview').send({ siteId: gym.siteA, ...CLOSURE }).expect(200);
    expect(preview.body).toMatchObject({ concernedCount: 2 });
    const previewFirst = preview.body.candidates.find((row: { membershipId: string }) => row.membershipId === first.id);
    expect(previewFirst).toMatchObject({
      lostDays: 3, newEndDate: '2026-02-15', movedCount: 1,
      movedStartDate: '2026-02-16', movedEndDate: '2026-03-17', skipReason: null,
    });
    const previewRenewal = preview.body.candidates.find((row: { membershipId: string }) => row.membershipId === renewal.id);
    expect(previewRenewal).toMatchObject({
      lostDays: 2, newEndDate: '2026-03-17', movedCount: 0,
      movedStartDate: null, movedEndDate: null, skipReason: null,
    });

    const created = await owner.post('/closures').set('Idempotency-Key', 'boundary-create-0001')
      .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(201);
    const closureId = created.body.closure.id as string;
    const detail = await owner.get(`/closures/${closureId}`).expect(200);
    expect(detail.body.candidates.find((row: { membershipId: string }) => row.membershipId === renewal.id))
      .toMatchObject({ lostDays: 2, newEndDate: '2026-03-17' });

    const extended = await owner.post(`/closures/${closureId}/extend`)
      .set('Idempotency-Key', 'boundary-extend-0001').send({}).expect(200);
    expect(extended.body).toMatchObject({ extendedCount: 2, alreadyExtended: 0, skippedCount: 0 });
    const firstChange = extended.body.extended.find((item: { membershipId: string }) => item.membershipId === first.id);
    expect(firstChange).toMatchObject({
      beforeStartDate: '2026-01-13', afterStartDate: '2026-01-13',
      beforeEndDate: '2026-02-12', afterEndDate: '2026-02-15', lostDays: 3,
    });
    const renewalChange = extended.body.extended.find((item: { membershipId: string }) => item.membershipId === renewal.id);
    expect(renewalChange).toMatchObject({
      beforeStartDate: '2026-02-13', afterStartDate: '2026-02-16',
      beforeEndDate: '2026-03-12', afterEndDate: '2026-03-17', lostDays: 2,
    });

    const memberships = await admin<{ id: string; start_date: string; end_date: string }[]>`
      SELECT id, start_date::text, end_date::text FROM app.memberships WHERE organization_id = ${gym.org}`;
    const dates = Object.fromEntries(memberships.map((row) => [row.id, row]));
    expect(dates[first.id]).toMatchObject({ start_date: '2026-01-13', end_date: '2026-02-15' });
    expect(dates[renewal.id]).toMatchObject({ start_date: '2026-02-16', end_date: '2026-03-17' });
    const periods = await admin<{ id: string; starts_on: string; ends_on_exclusive: string; due_date: string }[]>`
      SELECT id, starts_on::text, ends_on_exclusive::text, due_date::text FROM app.membership_periods
      WHERE organization_id = ${gym.org}`;
    const periodsById = Object.fromEntries(periods.map((row) => [row.id, row]));
    expect(periodsById[first.periodIds[0]!]).toEqual({
      id: first.periodIds[0], starts_on: '2026-01-13', ends_on_exclusive: '2026-02-16', due_date: '2026-01-13',
    });
    expect(periodsById[renewal.periodIds[0]!]).toEqual({
      id: renewal.periodIds[0], starts_on: '2026-02-16', ends_on_exclusive: '2026-03-18', due_date: '2026-02-16',
    });
    const [days] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.site_closure_extension_days
      WHERE organization_id = ${gym.org} AND active`;
    expect(days?.count).toBe(5);

    const undone = await owner.post(`/closures/${closureId}/undo`)
      .set('Idempotency-Key', 'boundary-undo-0001').send({}).expect(200);
    expect(undone.body).toMatchObject({ restoredCount: 2, skippedCount: 0, skipped: [] });
    const restored = await admin<{ id: string; start_date: string; end_date: string }[]>`
      SELECT id, start_date::text, end_date::text FROM app.memberships WHERE organization_id = ${gym.org}`;
    const restoredDates = Object.fromEntries(restored.map((row) => [row.id, row]));
    expect(restoredDates[first.id]).toMatchObject({ start_date: '2026-01-13', end_date: '2026-02-12' });
    expect(restoredDates[renewal.id]).toMatchObject({ start_date: '2026-02-13', end_date: '2026-03-12' });
  });

  it('skips the whole renewal chain on undo when its renewal changed since extension', async () => {
    const gym = await createGym(admin);
    const owner = memberApi(app, gym.owner, gym.org);
    const customer = await addCustomer(admin, gym, 'Changed Chain');
    const first = await addMembership(admin, gym, {
      customerId: customer, start: '2026-01-01', end: '2026-02-28',
      periods: [['2026-01-01', '2026-02-01', '2026-01-01'], ['2026-02-01', '2026-03-01', '2026-02-01']],
    });
    const renewal = await addMembership(admin, gym, {
      customerId: customer, start: '2026-03-01', end: '2026-03-31',
      periods: [['2026-03-01', '2026-04-01', '2026-03-01']],
    });
    const created = await owner.post('/closures').set('Idempotency-Key', 'changed-create-0001')
      .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(201);
    const closureId = created.body.closure.id as string;
    await owner.post(`/closures/${closureId}/extend`)
      .set('Idempotency-Key', 'changed-extend-0001').send({}).expect(200);

    const second = await owner.post('/closures').set('Idempotency-Key', 'changed-create-0002')
      .send({ siteId: gym.siteA, startsOn: '2026-03-10', endsOn: '2026-03-11', reason: 'Autre' }).expect(201);
    const secondExtend = await owner.post(`/closures/${second.body.closure.id}/extend`)
      .set('Idempotency-Key', 'changed-extend-0002').send({ membershipIds: [renewal.id] }).expect(200);
    expect(secondExtend.body).toMatchObject({ extendedCount: 1, alreadyExtended: 0, skippedCount: 0 });

    const undone = await owner.post(`/closures/${closureId}/undo`)
      .set('Idempotency-Key', 'changed-undo-0001').send({}).expect(200);
    expect(undone.body).toMatchObject({ restoredCount: 0, skippedCount: 2 });
    expect(undone.body.skipped.map((entry: { membershipId: string }) => entry.membershipId).sort())
      .toEqual([first.id, renewal.id].sort());
    expect(undone.body.skipped.every((entry: { reason: string }) => entry.reason === 'changed')).toBe(true);
    const memberships = await admin<{ id: string; start_date: string; end_date: string }[]>`
      SELECT id, start_date::text, end_date::text FROM app.memberships WHERE organization_id = ${gym.org}`;
    const dates = Object.fromEntries(memberships.map((row) => [row.id, row]));
    expect(dates[first.id]).toMatchObject({ start_date: '2026-01-01', end_date: '2026-03-05' });
    expect(dates[renewal.id]).toMatchObject({ start_date: '2026-03-06', end_date: '2026-04-07' });
  });

  it('skips an unsafe renewal chain without failing the rest of the batch', async () => {
    const gym = await createGym(admin);
    const owner = memberApi(app, gym.owner, gym.org);
    const staff = memberApi(app, gym.staff.closure, gym.org);
    const unsafeCustomer = await addCustomer(admin, gym, 'Unsafe Site');
    const unsafe = await addMembership(admin, gym, {
      customerId: unsafeCustomer, start: '2026-01-01', end: '2026-02-28',
      periods: [['2026-01-01', '2026-02-01', '2026-01-01'], ['2026-02-01', '2026-03-01', '2026-02-01']],
    });
    const unsafeRenewal = await addCrossSiteMembership(admin, gym, {
      customerId: unsafeCustomer, siteId: gym.siteB, start: '2026-03-01', end: '2026-03-31',
      periods: [['2026-03-01', '2026-04-01', '2026-03-01']],
    });
    const safeCustomer = await addCustomer(admin, gym, 'Safe Site');
    const safe = await addMembership(admin, gym, {
      customerId: safeCustomer, start: '2026-01-01', end: '2026-02-28',
      periods: [['2026-01-01', '2026-02-01', '2026-01-01'], ['2026-02-01', '2026-03-01', '2026-02-01']],
    });

    const ownerPreview = await owner.post('/closures/preview').send({ siteId: gym.siteA, ...CLOSURE }).expect(200);
    expect(ownerPreview.body.candidates.find((row: { membershipId: string }) => row.membershipId === unsafe.id))
      .toMatchObject({
        movedCount: 1, movedStartDate: '2026-03-06', movedEndDate: '2026-04-05', skipReason: null,
      });
    const preview = await staff.post('/closures/preview').send({ siteId: gym.siteA, ...CLOSURE }).expect(200);
    const previewById = Object.fromEntries(preview.body.candidates.map((row: { membershipId: string }) => [row.membershipId, row]));
    expect(previewById[unsafe.id]).toMatchObject({
      movedCount: 0, movedStartDate: null, movedEndDate: null, skipReason: 'successor_site',
    });
    expect(previewById[safe.id]).toMatchObject({ skipReason: null });

    const created = await owner.post('/closures').set('Idempotency-Key', 'unsafe-create-0001')
      .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(201);
    const closureId = created.body.closure.id as string;
    const detail = await staff.get(`/closures/${closureId}`).expect(200);
    expect(detail.body.candidates.find((row: { membershipId: string }) => row.membershipId === unsafe.id))
      .toMatchObject({ skipReason: 'successor_site' });
    const extended = await staff.post(`/closures/${closureId}/extend`)
      .set('Idempotency-Key', 'unsafe-extend-0001').send({}).expect(200);
    expect(extended.body).toMatchObject({ extendedCount: 1, alreadyExtended: 0, skippedCount: 1 });
    expect(extended.body.extended.map((item: { membershipId: string }) => item.membershipId)).toEqual([safe.id]);
    expect(extended.body.skipped).toContainEqual({
      membershipId: unsafe.id, memberId: unsafeCustomer, name: 'Unsafe Site', reason: 'successor_site',
    });

    const afterStaff = await admin<{ id: string; start_date: string; end_date: string }[]>`
      SELECT id, start_date::text, end_date::text FROM app.memberships WHERE organization_id = ${gym.org}`;
    const afterStaffById = Object.fromEntries(afterStaff.map((row) => [row.id, row]));
    expect(afterStaffById[unsafe.id]).toMatchObject({ start_date: '2026-01-01', end_date: '2026-02-28' });
    expect(afterStaffById[unsafeRenewal.id]).toMatchObject({ start_date: '2026-03-01', end_date: '2026-03-31' });
    expect(afterStaffById[safe.id]).toMatchObject({ end_date: '2026-03-05' });

    const ownerExtend = await owner.post(`/closures/${closureId}/extend`)
      .set('Idempotency-Key', 'unsafe-extend-0002').send({}).expect(200);
    expect(ownerExtend.body).toMatchObject({
      extendedCount: 2, alreadyExtended: 1, skippedCount: 0, skipped: [],
    });
    const afterOwner = await admin<{ id: string; start_date: string; end_date: string }[]>`
      SELECT id, start_date::text, end_date::text FROM app.memberships WHERE organization_id = ${gym.org}`;
    const afterOwnerById = Object.fromEntries(afterOwner.map((row) => [row.id, row]));
    expect(afterOwnerById[unsafe.id]).toMatchObject({ start_date: '2026-01-01', end_date: '2026-03-05' });
    expect(afterOwnerById[unsafeRenewal.id]).toMatchObject({ start_date: '2026-03-06', end_date: '2026-04-05' });
  });

  it('adds a one-day closure once under a double confirmation', async () => {
    const gym = await createGym(admin);
    const s = await seedScenario(admin, gym);
    const owner = memberApi(app, gym.owner, gym.org);
    const parallelOwner = memberApi(parallelApp, gym.owner, gym.org);
    const created = await owner.post('/closures').set('Idempotency-Key', 'one-day-create-0001')
      .send({ siteId: gym.siteA, startsOn: '2026-02-10', endsOn: '2026-02-10', reason: 'Travaux' }).expect(201);
    const closureId = created.body.closure.id as string;
    const responses = await Promise.all([
      owner.post(`/closures/${closureId}/extend`).set('Idempotency-Key', 'one-day-extend-0001')
        .send({ membershipIds: [s.membershipFull] }).expect(200),
      parallelOwner.post(`/closures/${closureId}/extend`).set('Idempotency-Key', 'one-day-extend-0002')
        .send({ membershipIds: [s.membershipFull] }).expect(200),
    ]);
    expect(responses.map((response) => response.body.extendedCount as number).sort((a, b) => a - b))
      .toEqual([0, 1]);
    expect(responses.map((response) => response.body.alreadyExtended as number).sort((a, b) => a - b))
      .toEqual([0, 1]);
    const [membership] = await admin<{ end_date: string }[]>`
      SELECT end_date::text FROM app.memberships WHERE id = ${s.membershipFull}::uuid`;
    expect(membership?.end_date).toBe('2026-05-01');
    const [extensions] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.site_closure_extensions
      WHERE organization_id = ${gym.org} AND membership_id = ${s.membershipFull}::uuid`;
    expect(extensions?.count).toBe(1);
    const [days] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.site_closure_extension_days
      WHERE organization_id = ${gym.org} AND membership_id = ${s.membershipFull}::uuid AND active`;
    expect(days?.count).toBe(1);
    const [period] = await admin<{ ends_on_exclusive: string }[]>`
      SELECT ends_on_exclusive::text FROM app.membership_periods WHERE id = ${s.periodFullPaid}::uuid`;
    expect(period?.ends_on_exclusive).toBe('2026-03-02');
  });


  it('generates the missing periods of a renewal that moved across a month end', async () => {
    const gym = await createGym(admin);
    const owner = memberApi(app, gym.owner, gym.org);
    const customer = await addCustomer(admin, gym, 'Month End');
    await addMembership(admin, gym, {
      customerId: customer, start: '2025-12-29', end: '2026-01-28',
      periods: [['2025-12-29', '2026-01-29', '2025-12-29']],
    });
    const renewal = await addMembership(admin, gym, {
      customerId: customer, start: '2026-01-29', end: '2026-03-28', periods: [],
    });
    const created = await owner.post('/closures').set('Idempotency-Key', 'month-end-create-01')
      .send({ siteId: gym.siteA, startsOn: '2026-01-10', endsOn: '2026-01-14', reason: 'Travaux' }).expect(201);
    const extended = await owner.post(`/closures/${created.body.closure.id}/extend`)
      .set('Idempotency-Key', 'month-end-extend-01').send({}).expect(200);
    expect(extended.body.extended).toContainEqual(expect.objectContaining({
      membershipId: renewal.id, afterStartDate: '2026-02-03', afterEndDate: '2026-04-02',
    }));

    const generate = (api: ReturnType<typeof memberApi>, periodIndex: number) => api.post('/membership-periods')
      .set('Idempotency-Key', `month-end-period-${periodIndex}`)
      .send({ membershipId: renewal.id, periodIndex });
    const first = await generate(owner, 0).expect(201);
    expect(first.body).toMatchObject({ startsOn: '2026-02-03', endsOnExclusive: '2026-03-05', dueDate: '2026-02-03' });
    const second = await generate(owner, 1).expect(201);
    expect(second.body).toMatchObject({ startsOn: '2026-03-05', endsOnExclusive: '2026-04-03', dueDate: '2026-03-05' });
    await generate(owner, 2).expect(409);
  });

  async function prepareClosureLoad() {
    const started = performance.now();
    const gym = await createGym(admin);
    await admin`
      INSERT INTO app.customers(id, organization_id, site_id, full_name, first_name, last_name, status)
      SELECT ('00000000-0000-4000-8000-' || lpad((400000 + g)::text, 12, '0'))::uuid,
        ${gym.org}::uuid, ${gym.siteA}::uuid,
        'Perf ' || lpad(g::text, 4, '0'), 'Perf', lpad(g::text, 4, '0'), 'active'
      FROM generate_series(1, 2000) AS g
    `;
    await admin`
      INSERT INTO app.memberships(
        id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date
      )
      SELECT ('00000000-0000-4000-8000-' || lpad((200000 + g)::text, 12, '0'))::uuid,
        ${gym.org}::uuid, ${gym.siteA}::uuid,
        ('00000000-0000-4000-8000-' || lpad((400000 + g)::text, 12, '0'))::uuid,
        ${gym.plan}::uuid, '2026-01-01'::date, '2026-04-30'::date
      FROM generate_series(1, 2000) AS g
    `;
    await admin`
      INSERT INTO app.memberships(
        id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date
      )
      SELECT ('00000000-0000-4000-8000-' || lpad((300000 + g / 2)::text, 12, '0'))::uuid,
        ${gym.org}::uuid, ${gym.siteA}::uuid,
        ('00000000-0000-4000-8000-' || lpad((400000 + g)::text, 12, '0'))::uuid,
        ${gym.plan}::uuid, '2026-05-01'::date, '2026-05-31'::date
      FROM generate_series(2, 2000, 2) AS g
    `;
    await admin`
      INSERT INTO app.membership_periods(
        organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status
      )
      SELECT ${gym.org}::uuid, ${gym.siteA}::uuid,
        ('00000000-0000-4000-8000-' || lpad((400000 + g)::text, 12, '0'))::uuid,
        ('00000000-0000-4000-8000-' || lpad((200000 + g)::text, 12, '0'))::uuid,
        ('2026-01-01'::date + make_interval(months => m))::date,
        ('2026-01-01'::date + make_interval(months => m + 1))::date,
        ('2026-01-01'::date + make_interval(months => m))::date,
        25000, 'expected'
      FROM generate_series(1, 2000) AS g
      CROSS JOIN generate_series(0, 3) AS m
    `;
    await admin`
      INSERT INTO app.membership_periods(
        organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status
      )
      SELECT ${gym.org}::uuid, ${gym.siteA}::uuid,
        ('00000000-0000-4000-8000-' || lpad((400000 + g)::text, 12, '0'))::uuid,
        ('00000000-0000-4000-8000-' || lpad((300000 + g / 2)::text, 12, '0'))::uuid,
        '2026-05-01'::date, '2026-06-01'::date, '2026-05-01'::date,
        25000, 'expected'
      FROM generate_series(2, 2000, 2) AS g
    `;
    await admin`ANALYZE app.customers, app.memberships, app.membership_periods`;
    const paymentsStarted = performance.now();
    console.info(`[closures performance] members and periods: ${(paymentsStarted - started).toFixed(0)}ms`);
    await admin`
      WITH inserted_payments AS (
        INSERT INTO app.payments(
          organization_id, membership_period_id, amount_minor,
          received_at, recorded_at, recorded_by_auth_user_id, collected_site_id
        )
        SELECT p.organization_id, p.id, 25000, '2026-05-02T10:00:00Z'::timestamptz,
          '2026-05-02T10:00:00Z'::timestamptz, ${gym.owner}::uuid, ${gym.siteA}::uuid
        FROM app.membership_periods p
        JOIN app.memberships m
          ON m.organization_id = p.organization_id AND m.id = p.membership_id
        WHERE p.organization_id = ${gym.org}
          AND m.start_date = '2026-05-01'::date
        RETURNING id, organization_id, membership_period_id
      )
      INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
      SELECT organization_id, membership_period_id, id FROM inserted_payments
    `;
    console.info(`[closures performance] payments and settlements: ${(performance.now() - paymentsStarted).toFixed(0)}ms`);
    await admin`ANALYZE app.customers, app.memberships, app.membership_periods`;
    console.info(`[closures performance] fixture setup: ${(performance.now() - started).toFixed(0)}ms`);
    return gym;
  }

  describe('large closure', () => {
    let gym: Gym;

    beforeAll(async () => {
      gym = await prepareClosureLoad();
    });

    it('extends 2000 memberships in bounded groups under the write timeout budget', async () => {
      const startedCommand = performance.now();
      const owner = memberApi(app, gym.owner, gym.org);
      const created = await owner.post('/closures').set('Idempotency-Key', 'perf-create-0001')
        .send({ siteId: gym.siteA, ...CLOSURE, reason: 'Travaux' }).expect(201);
      const closureId = created.body.closure.id as string;
      const pagedPreview = await owner.post('/closures/preview?limit=100&offset=1900')
        .send({ siteId: gym.siteA, ...CLOSURE }).expect(200);
      expect(pagedPreview.body).toMatchObject({
        concernedCount: 2000, limit: 100, offset: 1900, hasMore: false,
      });
      expect(pagedPreview.body.candidates).toHaveLength(100);
      const membershipIds = (await admin<{ id: string }[]>`
        SELECT id::text AS id FROM app.memberships
        WHERE organization_id = ${gym.org} AND start_date = '2026-01-01'::date
        ORDER BY id`).map((row) => row.id);
      expect(membershipIds).toHaveLength(2000);

      console.info(`[closures performance] create and preview: ${(performance.now() - startedCommand).toFixed(0)}ms`);
      const timings: number[] = [];
      const startedAll = performance.now();
      for (let index = 0; index < membershipIds.length; index += 200) {
        const chunk = membershipIds.slice(index, index + 200);
        const started = performance.now();
        const extended = await owner.post(`/closures/${closureId}/extend`)
          .set('Idempotency-Key', `perf-extend-group-${index}`)
          .send({ membershipIds: chunk }).expect(200);
        timings.push(performance.now() - started);
        expect(extended.body).toMatchObject({ extendedCount: 300, alreadyExtended: 0, skippedCount: 0 });
        if (index === 0) {
          await admin`ANALYZE app.site_closure_extensions, app.site_closure_extension_periods, app.site_closure_extension_days`;
        }
      }
      const totalMs = performance.now() - startedAll;
      const maxMs = Math.max(...timings);
      console.info(
        `[closures performance] 2000 memberships and 1000 paid successors extended in ${timings.length} groups: ` +
        `total ${totalMs.toFixed(0)}ms, slowest group ${maxMs.toFixed(0)}ms`,
      );

      const lastChunk = membershipIds.slice(-200);
      const repeated = await owner.post(`/closures/${closureId}/extend`)
        .set('Idempotency-Key', 'perf-extend-repeat').send({ membershipIds: lastChunk }).expect(200);
      expect(repeated.body).toMatchObject({ extendedCount: 0, alreadyExtended: 200, extended: [] });
      const [extensions] = await admin<{ count: number }[]>`
        SELECT count(*)::int AS count FROM app.site_closure_extensions
        WHERE organization_id = ${gym.org} AND closure_id = ${closureId}::uuid AND status = 'active'`;
      expect(extensions?.count).toBe(3000);
      const [days] = await admin<{ count: number }[]>`
        SELECT count(*)::int AS count FROM app.site_closure_extension_days
        WHERE organization_id = ${gym.org} AND active`;
      expect(days?.count).toBe(10000);
      const [ended] = await admin<{ count: number }[]>`
        SELECT count(*)::int AS count FROM app.memberships
        WHERE organization_id = ${gym.org} AND end_date = '2026-05-05'::date`;
      expect(ended?.count).toBe(2000);
      const [movedSuccessors] = await admin<{ count: number }[]>`
        SELECT count(*)::int AS count FROM app.memberships
        WHERE organization_id = ${gym.org}
          AND start_date = '2026-05-06'::date AND end_date = '2026-06-05'::date`;
      expect(movedSuccessors?.count).toBe(1000);
      const [paidSuccessors] = await admin<{ count: number }[]>`
        SELECT count(*)::int AS count FROM app.period_settlements s
        JOIN app.membership_periods p
          ON p.organization_id = s.organization_id AND p.id = s.membership_period_id
        JOIN app.memberships m
          ON m.organization_id = p.organization_id AND m.id = p.membership_id
        WHERE m.organization_id = ${gym.org} AND m.start_date = '2026-05-06'::date`;
      expect(paidSuccessors?.count).toBe(1000);
    });
  });
});
