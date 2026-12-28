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
      'currentEndDate', 'lostDays', 'memberCode', 'membershipId', 'name', 'newEndDate',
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

  it('extends 2000 memberships in bounded groups under the write timeout budget', async () => {
    const gym = await createGym(admin);
    const owner = memberApi(app, gym.owner, gym.org);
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
      WHERE organization_id = ${gym.org} ORDER BY id`).map((row) => row.id);
    expect(membershipIds).toHaveLength(2000);

    const timings: number[] = [];
    const startedAll = performance.now();
    for (let index = 0; index < membershipIds.length; index += 200) {
      const chunk = membershipIds.slice(index, index + 200);
      const started = performance.now();
      const extended = await owner.post(`/closures/${closureId}/extend`)
        .set('Idempotency-Key', `perf-extend-${index}`)
        .send({ membershipIds: chunk }).expect(200);
      timings.push(performance.now() - started);
      expect(extended.body).toMatchObject({ extendedCount: 200, alreadyExtended: 0 });
    }
    const totalMs = performance.now() - startedAll;
    const maxMs = Math.max(...timings);
    console.info(
      `[closures performance] 2000 memberships extended in ${timings.length} groups: ` +
      `total ${totalMs.toFixed(0)}ms, slowest group ${maxMs.toFixed(0)}ms`,
    );
    expect(maxMs).toBeLessThan(8000);
    expect(totalMs).toBeLessThan(30000);

    const lastChunk = membershipIds.slice(-200);
    const repeated = await owner.post(`/closures/${closureId}/extend`)
      .set('Idempotency-Key', 'perf-extend-repeat').send({ membershipIds: lastChunk }).expect(200);
    expect(repeated.body).toMatchObject({ extendedCount: 0, alreadyExtended: 200, extended: [] });
    const [extensions] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.site_closure_extensions
      WHERE organization_id = ${gym.org} AND closure_id = ${closureId}::uuid AND status = 'active'`;
    expect(extensions?.count).toBe(2000);
    const [days] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.site_closure_extension_days
      WHERE organization_id = ${gym.org} AND active`;
    expect(days?.count).toBe(10000);
    const [ended] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.memberships
      WHERE organization_id = ${gym.org} AND end_date = '2026-05-05'::date`;
    expect(ended?.count).toBe(2000);
  }, 120_000);
});
