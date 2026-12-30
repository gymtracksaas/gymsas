import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import type { DatabaseService } from '../src/database/database.service.js';
import { GymHistoryService } from '../src/gym-history/gym-history.service.js';
import { addCalendarDays, calendarAnniversary } from '../src/payments/calendar.js';
import { startCustomerPostgres, expectDatabaseCode, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { buildRbacTestApp, forbiddenBody, inactiveBody, memberApi, notFoundBody } from './support/member-rbac-support.js';
import { overviewSections } from './support/overview-sections.js';

const LATER_PERMISSIONS = [
  'members.read', 'members.create', 'plans.read', 'memberships.read', 'memberships.create', 'periods.read', 'periods.generate',
];
const STAFF = {
  manager: { permissions: null, site: 'casa' },
  cashier: { permissions: [...LATER_PERMISSIONS, 'payments.read', 'payments.collect'], site: 'casa' },
  desk: { permissions: LATER_PERMISSIONS, site: 'casa' },
  memberDesk: { permissions: ['members.read', 'members.create', 'plans.read'], site: 'casa' },
} as const;
type StaffName = keyof typeof STAFF;
type Admin = CustomerPostgresHarness['admin'];

async function createGym(admin: Admin) {
  const [org, owner] = [randomUUID(), randomUUID()];
  const sites = { casa: randomUUID(), rabat: randomUUID() };
  const plans = { paid: randomUUID(), other: randomUUID() };
  await admin`INSERT INTO auth.users(id) VALUES (${owner})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${org},'Imported gym',${`imported-${org}`},'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${sites.casa},${org},'Casa'),(${sites.rabat},${org},'Rabat')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES
    (${plans.paid},${org},'Mensuel',1,200),(${plans.other},${org},'Boxe',1,300)`;
  await admin`INSERT INTO app.staff_memberships(organization_id,auth_user_id,role,display_name)
    VALUES (${org},${owner},'owner','Karim Alaoui')`;
  const staff: Record<string, string> = {};
  for (const [name, { permissions, site }] of Object.entries(STAFF)) {
    const [person, membership, role] = [randomUUID(), randomUUID(), randomUUID()];
    staff[name] = person;
    await admin`INSERT INTO auth.users(id) VALUES (${person})`;
    if (permissions === null) {
      await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role)
        VALUES (${membership},${org},${person},'manager')`;
    } else {
      await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${org},${name},1)`;
      await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key)
        SELECT ${role}, unnest(string_to_array(${permissions.join(',')}, ','))`;
      await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,custom_role_id)
        VALUES (${membership},${org},${person},${role})`;
    }
    await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
      VALUES (${org},${membership},${sites[site]})`;
  }
  return { org, owner, sites, plans, staff: staff as Record<StaffName, string> };
}
type Gym = Awaited<ReturnType<typeof createGym>>;

const phone = () => `+2126${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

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

describe('imported coverage on real PostgreSQL', () => {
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

  const today = async () => {
    const [row] = await admin<{ day: string }[]>`
      SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date::text AS day`;
    return row!.day;
  };

  const seedImported = async (gym: Gym, options: {
    endDate: string;
    startDate?: string;
    status?: string;
    customerId?: string;
    firstName?: string;
    lastName?: string;
    archivedAt?: Date | null;
    createdAt?: Date;
  }) => {
    const customerId = options.customerId ?? randomUUID();
    if (options.customerId === undefined) {
      await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone,status,archived_at)
        VALUES (${customerId},${gym.org},${gym.sites.casa},${options.firstName ?? 'Amina'},${options.lastName ?? 'Fassi'},
          ${phone()},'active',${options.archivedAt ?? null})`;
    }
    const [day] = await admin<{ day: string }[]>`
      SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date::text AS day`;
    const startDate = options.startDate ?? (day!.day < options.endDate ? day!.day : options.endDate);
    const membershipId = randomUUID();
    await admin`INSERT INTO app.memberships(
        id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status,imported_from_file,created_at
      ) VALUES (
        ${membershipId},${gym.org},${gym.sites.casa},${customerId},${gym.plans.paid},
        ${startDate}::date,${options.endDate}::date,${options.status ?? 'active'},true,
        ${options.createdAt ?? new Date()}
      )`;
    return { memberId: customerId, membershipId, startDate, endDate: options.endDate };
  };

  const seedMembership = async (gym: Gym, customerId: string, startDate: string, endDate: string, status = 'active') => {
    const membershipId = randomUUID();
    await admin`INSERT INTO app.memberships(
        id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status
      ) VALUES (
        ${membershipId},${gym.org},${gym.sites.casa},${customerId},${gym.plans.paid},
        ${startDate}::date,${endDate}::date,${status}
      )`;
    return membershipId;
  };

  const seedPaidOrdinary = async (gym: Gym) => {
    await admin`UPDATE app.dashboard_cash_site_state SET ready = true
      WHERE organization_id = ${gym.org} AND site_id = ${gym.sites.casa}`;
    const [customerId, membershipId, periodId, paymentId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await admin`INSERT INTO app.customers(id, organization_id, site_id, full_name, first_name, last_name, phone)
      VALUES (${customerId}, ${gym.org}, ${gym.sites.casa}, 'Payeur Ordinaire', 'Payeur', 'Ordinaire', ${phone()})`;
    await admin`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
      VALUES (${membershipId}, ${gym.org}, ${gym.sites.casa}, ${customerId}, ${gym.plans.paid}, '2026-12-01', '2026-12-31', 'active')`;
    await admin`INSERT INTO app.membership_periods(
        id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status
      ) VALUES (
        ${periodId}, ${gym.org}, ${gym.sites.casa}, ${customerId}, ${membershipId},
        '2026-12-01', '2027-01-01', '2026-12-01', 20000, 'expected'
      )`;
    await admin`INSERT INTO app.payments(
        id, organization_id, membership_period_id, amount_minor, received_at, recorded_by_auth_user_id, collected_site_id
      ) VALUES (${paymentId}, ${gym.org}, ${periodId}, 20000, now(), ${gym.owner}, ${gym.sites.casa})`;
    await admin`INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
      VALUES (${gym.org}, ${periodId}, ${paymentId})`;
  };

  const financial = async (gym: Gym) => {
    const tableRows = async (table: string) => (await admin<{ row: unknown }[]>`
      SELECT to_jsonb(entry) AS row FROM ${admin(`app.${table}`)} AS entry
      WHERE organization_id = ${gym.org} ORDER BY to_jsonb(entry)::text`).map(({ row }) => row);
    return {
      payments: await tableRows('payments'),
      settlements: await tableRows('period_settlements'),
      periods: await tableRows('membership_periods'),
      reversals: await tableRows('payment_reversals'),
      collectors: await tableRows('dashboard_cash_collectors'),
      daily: await tableRows('dashboard_cash_daily'),
      state: await tableRows('dashboard_cash_site_state'),
    };
  };

  const summary = async (gym: Gym, memberId: string, user: string = gym.owner) =>
    (await memberApi(app, user, gym.org).get(`/members/${memberId}?include=membership-summary`).expect(200)).body.membershipSummary;

  const deadlines = async (gym: Gym, view: string) =>
    (await memberApi(app, gym.owner, gym.org).get(`/membership-deadlines?view=${view}&limit=25`).expect(200)).body;

  const renewalOptions = async (gym: Gym, membershipId: string) =>
    (await memberApi(app, gym.owner, gym.org).get(`/membership-deadlines/${membershipId}/renewal`).expect(200)).body;

  const renewalBody = (gym: Gym, startDate: string, endDate?: string) => ({
    planId: gym.plans.paid,
    startDate,
    endDate: endDate ?? addCalendarDays(calendarAnniversary(startDate, 1), -1),
    price: '200.00',
    payment: 'later',
  });

  const renew = (gym: Gym, membershipId: string, body: object, key: string = randomUUID()) =>
    memberApi(app, gym.owner, gym.org)
      .post(`/membership-deadlines/${membershipId}/renewal`).set('Idempotency-Key', key).send(body);

  const correct = (gym: Gym, membershipId: string, body: object, options: {
    user?: string; key?: string | null; target?: INestApplication; org?: string;
  } = {}) => {
    const { user = gym.owner, key = randomUUID(), target = app, org = gym.org } = options;
    const call = memberApi(target, user, org).post(`/memberships/${membershipId}/correct-import`);
    return (key === null ? call : call.set('Idempotency-Key', key)).send(body);
  };

  const historyLines = async (gym: Gym) => (await new GymHistoryService(new CredentialGateService(database))
    .list({ id: gym.owner }, () => ({ organizationId: gym.org, query: { limit: 25, category: 'membership' } }))).items
    .filter(({ action }) => action === 'membership.import_corrected');

  const membershipRow = async (membershipId: string) => {
    const [row] = await admin<{
      start_date: string; end_date: string; imported_from_file: boolean; status: string;
      site_id: string; created_day: string;
    }[]>`SELECT start_date::text, end_date::text, imported_from_file, status, site_id,
      (created_at AT TIME ZONE 'Africa/Casablanca')::date::text AS created_day
      FROM app.memberships WHERE id = ${membershipId}`;
    return row!;
  };

  const periodRows = (membershipId: string) => admin<{
    starts_on: string; ends_on_exclusive: string; status: string; origin: string; price_minor: string;
  }[]>`SELECT starts_on::text, ends_on_exclusive::text, status, origin, price_minor::text
    FROM app.membership_periods WHERE membership_id = ${membershipId} ORDER BY starts_on`;

  const asRuntime = (user: string, statement: ReturnType<typeof sql>) =>
    database.withIdentityWrite(user, (tx) => tx.execute(statement));

  const databaseCode = async (work: Promise<unknown>, code: string) => {
    const error = await work.then(() => null, (reason: unknown) => reason);
    expectDatabaseCode(error, code);
  };

  it('AC1 shows imported coverage as the previous file with its deadline and CSV label', async () => {
    const gym = await createGym(admin);
    const day = await today();
    const soon = await seedImported(gym, { endDate: addCalendarDays(day, 3), firstName: 'Proche', lastName: 'Membre' });
    const far = await seedImported(gym, { endDate: addCalendarDays(day, 20), firstName: 'Loin', lastName: 'Membre' });

    expect(await summary(gym, soon.memberId)).toEqual({
      membershipId: soon.membershipId, membershipStatus: 'active', membershipStartDate: soon.startDate,
      membershipEndDate: soon.endDate, membershipEnded: false, payment: 'unrecorded', imported: true,
      dueMembershipId: null, duePeriodId: null, dueAmountMinor: null,
    });
    expect(await summary(gym, far.memberId)).toMatchObject({ imported: true, payment: 'unrecorded', membershipEndDate: far.endDate });

    const list = await memberApi(app, gym.owner, gym.org).get('/members?include=membership-summary').expect(200);
    const listed = list.body.items as Array<{ id: string; membershipSummary: { imported: boolean; payment: string } | null }>;
    expect(listed.find((item) => item.id === soon.memberId)?.membershipSummary).toMatchObject({
      imported: true, payment: 'unrecorded', membershipId: soon.membershipId,
    });

    const upcoming = await deadlines(gym, 'upcoming');
    expect(upcoming.items).toEqual([expect.objectContaining({
      membershipId: soon.membershipId, memberId: soon.memberId, imported: true, paymentState: 'review',
      periodId: null, amountMinor: null, date: soon.endDate, site: 'Casa', plan: 'Mensuel',
    })]);
    expect(upcoming.items.some((item: { membershipId: string }) => item.membershipId === far.membershipId)).toBe(false);

    const csv = await memberApi(app, gym.owner, gym.org).get('/membership-deadlines/export?view=upcoming').expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('"Repris de votre ancien fichier"');
    expect(csv.text).toContain('"Proche Membre"');
    expect(csv.text).not.toContain('"À vérifier"');
  });

  it('AC3 renews imported coverage the day after its last day, also when renewed on that last day', async () => {
    const gym = await createGym(admin);
    const day = await today();
    for (const endDate of [addCalendarDays(day, 3), day]) {
      const seeded = await seedImported(gym, { endDate, firstName: 'Renouvel', lastName: 'Membre' });
      const nextDay = addCalendarDays(endDate, 1);
      expect(await renewalOptions(gym, seeded.membershipId)).toMatchObject({
        start: nextDay, isLate: false, expiredOn: null, defaultStart: nextDay,
        contiguousStart: nextDay, todayStart: day, planId: gym.plans.paid,
      });
      await renew(gym, seeded.membershipId, renewalBody(gym, endDate)).expect(409);
      const created = await renew(gym, seeded.membershipId, renewalBody(gym, nextDay)).expect(201);
      expect(created.body.receipt).toBeNull();
      expect(created.body.id).not.toBe(seeded.membershipId);
      const renewed = await membershipRow(String(created.body.id));
      expect(renewed).toMatchObject({
        start_date: nextDay, end_date: addCalendarDays(calendarAnniversary(nextDay, 1), -1), imported_from_file: false,
      });
      expect(await periodRows(String(created.body.id))).toEqual([{
        starts_on: nextDay, ends_on_exclusive: calendarAnniversary(nextDay, 1), status: 'expected', origin: 'unpaid', price_minor: '20000',
      }]);
      expect(await membershipRow(seeded.membershipId)).toMatchObject({
        start_date: seeded.startDate, end_date: endDate, imported_from_file: true,
      });
      expect(await periodRows(seeded.membershipId)).toEqual([]);
      expect(await summary(gym, seeded.memberId)).toMatchObject({
        membershipId: created.body.id, imported: false, payment: 'unpaid', dueMembershipId: created.body.id,
        duePeriodId: created.body.periodId, dueAmountMinor: '20000',
      });
    }
    expect(await counts(admin, gym)).toMatchObject({ memberships: 4, periods: 2, payments: 0 });
  });

  it('AC4 AC8 expires imported coverage in the past at zero owed and renews it from today without debt', async () => {
    const gym = await createGym(admin);
    const day = await today();
    const pastEnd = addCalendarDays(day, -60);
    const seeded = await seedImported(gym, { endDate: pastEnd, firstName: 'Ancien', lastName: 'Membre' });

    expect(await summary(gym, seeded.memberId)).toMatchObject({
      membershipId: seeded.membershipId, membershipStatus: 'active', membershipStartDate: pastEnd,
      membershipEndDate: pastEnd, membershipEnded: true, payment: 'unrecorded', imported: true,
      dueMembershipId: null, duePeriodId: null, dueAmountMinor: null,
    });
    const overdue = await deadlines(gym, 'overdue');
    expect(overdue.items.some((item: { membershipId: string }) => item.membershipId === seeded.membershipId)).toBe(false);
    const expired = await deadlines(gym, 'expired');
    expect(expired.items).toMatchObject([{
      membershipId: seeded.membershipId, imported: true, paymentState: 'review', periodId: null,
      amountMinor: null, date: pastEnd,
    }]);
    const overview = await memberApi(app, gym.owner, gym.org).get('/dashboard-overview').expect(200);
    const sections = overviewSections(overview.text);
    expect(sections.expired).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({
        membershipId: seeded.membershipId, imported: true, paymentState: 'review',
      })]),
    });
    const overdueSection = sections.overdue as { items: unknown[] } | null;
    expect(overdueSection).not.toBeNull();
    expect(overdueSection!.items).toEqual([]);
    expect(await renewalOptions(gym, seeded.membershipId)).toMatchObject({
      start: day, isLate: true, expiredOn: pastEnd, defaultStart: day,
      contiguousStart: addCalendarDays(pastEnd, 1), todayStart: day,
    });

    const created = await renew(gym, seeded.membershipId, renewalBody(gym, day)).expect(201);
    expect(created.body.receipt).toBeNull();
    expect(await membershipRow(String(created.body.id))).toMatchObject({
      start_date: day, end_date: addCalendarDays(calendarAnniversary(day, 1), -1), imported_from_file: false,
    });
    expect(await periodRows(String(created.body.id))).toEqual([{
      starts_on: day, ends_on_exclusive: calendarAnniversary(day, 1), status: 'expected', origin: 'unpaid', price_minor: '20000',
    }]);
    expect(await membershipRow(seeded.membershipId)).toMatchObject({
      start_date: pastEnd, end_date: pastEnd, imported_from_file: true,
    });
    expect(await periodRows(seeded.membershipId)).toEqual([]);
    expect(await counts(admin, gym)).toMatchObject({ memberships: 2, periods: 1, payments: 0 });
    expect(await summary(gym, seeded.memberId)).toMatchObject({
      membershipId: created.body.id, imported: false, payment: 'unpaid', dueMembershipId: created.body.id,
      duePeriodId: created.body.periodId, dueAmountMinor: '20000',
    });
  });

  it('AC6 protects imported coverage from runtime writes and billing while keeping ordinary unpaid coverage', async () => {
    const gym = await createGym(admin);
    const day = await today();
    const imported = await seedImported(gym, { endDate: addCalendarDays(day, 10) });
    const settleable = await seedImported(gym, { startDate: '2026-01-01', endDate: '2026-01-31' });
    const member = await memberApi(app, gym.owner, gym.org)
      .post('/members').send({ siteId: gym.sites.casa, firstName: 'Omar', lastName: 'Alami' }).expect(201);
    const memberId = String(member.body.id);

    await databaseCode(asRuntime(gym.owner, sql`
      UPDATE app.memberships SET imported_from_file = false WHERE id = ${imported.membershipId}`), '42501');
    await databaseCode(asRuntime(gym.owner, sql`
      INSERT INTO app.memberships(organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status,imported_from_file)
      VALUES (${gym.org},${gym.sites.casa},${memberId},${gym.plans.paid},${day}::date,${addCalendarDays(day, 5)}::date,'active',true)`), '42501');
    await databaseCode(asRuntime(gym.owner, sql`
      UPDATE app.memberships SET end_date = end_date + 1 WHERE id = ${imported.membershipId}`), '23514');
    await databaseCode(asRuntime(gym.owner, sql`
      UPDATE app.memberships SET membership_plan_id = ${gym.plans.other} WHERE id = ${imported.membershipId}`), '23514');
    await databaseCode(asRuntime(gym.owner, sql`
      INSERT INTO app.membership_periods(organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status)
      VALUES (${gym.org},${gym.sites.casa},${settleable.memberId},${settleable.membershipId},${settleable.startDate}::date,
        ${addCalendarDays(settleable.endDate, 1)}::date,${settleable.startDate}::date,20000,'expected')`), '23514');

    const before = await counts(admin, gym);
    await correct(gym, imported.membershipId, {
      expectedEndDate: imported.endDate, endDate: addCalendarDays(imported.endDate, 1), reason: 'Test',
    }, { user: gym.staff.memberDesk }).expect(403, forbiddenBody);
    expect(await counts(admin, gym)).toEqual(before);

    await memberApi(app, gym.owner, gym.org)
      .post(`/memberships/${settleable.membershipId}/settlement`).set('Idempotency-Key', randomUUID())
      .send({ price: '200.00', payment: 'later' }).expect(409);
    await memberApi(app, gym.owner, gym.org)
      .post('/membership-periods').set('Idempotency-Key', randomUUID())
      .send({ membershipId: imported.membershipId, periodIndex: 0 }).expect(409);
    await memberApi(app, gym.owner, gym.org)
      .patch(`/memberships/${imported.membershipId}`).send({ endDate: addCalendarDays(imported.endDate, 1) }).expect(409);
    await memberApi(app, gym.owner, gym.org)
      .patch(`/memberships/${imported.membershipId}`).send({ planId: gym.plans.other }).expect(409);
    expect(await counts(admin, gym)).toEqual(before);
    expect(await periodRows(imported.membershipId)).toEqual([]);
    expect(await periodRows(settleable.membershipId)).toEqual([]);

    const created = await memberApi(app, gym.owner, gym.org)
      .post('/memberships').send({
        memberId, siteId: gym.sites.casa, planId: gym.plans.paid,
        startDate: '2026-12-01', endDate: '2026-12-31', status: 'active',
      }).expect(201);
    const ordinaryId = String(created.body.id);
    const settled = await memberApi(app, gym.owner, gym.org)
      .post(`/memberships/${ordinaryId}/settlement`).set('Idempotency-Key', randomUUID())
      .send({ price: '200.00', payment: 'later' }).expect(201);
    expect(settled.body).toMatchObject({ id: ordinaryId, receipt: null });
    expect(await periodRows(ordinaryId)).toEqual([{
      starts_on: '2026-12-01', ends_on_exclusive: '2027-01-01', status: 'expected', origin: 'unpaid', price_minor: '20000',
    }]);
    expect(await summary(gym, memberId)).toMatchObject({
      membershipId: ordinaryId, imported: false, payment: 'unpaid', dueMembershipId: ordinaryId,
      duePeriodId: settled.body.periodId, dueAmountMinor: '20000',
    });
  });

  it('AC9 keeps a separate unpaid renewal period on its own dates when it is paid', async () => {
    const gym = await createGym(admin);
    const day = await today();
    const endDate = addCalendarDays(day, 3);
    const seeded = await seedImported(gym, { endDate });
    const startDate = addCalendarDays(endDate, 1);
    const created = await renew(gym, seeded.membershipId, renewalBody(gym, startDate)).expect(201);
    const membershipId = String(created.body.id);
    const periodId = String(created.body.periodId);
    const beforePeriods = await periodRows(membershipId);

    const payment = await memberApi(app, gym.owner, gym.org)
      .post('/payments').set('Idempotency-Key', randomUUID())
      .send({ periodId, amountMinor: '20000' }).expect(201);
    expect(payment.body).toMatchObject({ membershipPeriodId: periodId, amountMinor: '20000' });
    expect(await periodRows(membershipId)).toEqual(beforePeriods);
    expect(beforePeriods).toEqual([{
      starts_on: startDate, ends_on_exclusive: calendarAnniversary(startDate, 1), status: 'expected', origin: 'unpaid', price_minor: '20000',
    }]);
    expect(await membershipRow(membershipId)).toMatchObject({
      start_date: startDate, end_date: addCalendarDays(calendarAnniversary(startDate, 1), -1), imported_from_file: false,
    });
    expect(await membershipRow(seeded.membershipId)).toMatchObject({
      start_date: seeded.startDate, end_date: endDate, imported_from_file: true,
    });
    expect(await periodRows(seeded.membershipId)).toEqual([]);
    expect(await summary(gym, seeded.memberId)).toMatchObject({
      membershipId, imported: false, payment: 'paid', dueMembershipId: null, duePeriodId: null, dueAmountMinor: null,
    });
  });

  it('AC11 corrects one imported date with its reason in history and leaves cash unchanged', async () => {
    const gym = await createGym(admin);
    const day = await today();
    const oldEnd = addCalendarDays(day, 10);
    const newEnd = addCalendarDays(day, -30);
    const seeded = await seedImported(gym, { endDate: oldEnd });
    await seedPaidOrdinary(gym);
    const before = await financial(gym);
    expect(before.payments).toHaveLength(1);
    expect(before.settlements).toHaveLength(1);
    expect(before.periods).toHaveLength(1);
    expect(before.collectors).toHaveLength(1);
    expect(before.daily).toHaveLength(1);

    const corrected = await correct(gym, seeded.membershipId, {
      expectedEndDate: oldEnd, endDate: newEnd, reason: '  Corrigé depuis le fichier papier  ',
    }).expect(200);
    expect(corrected.body).toEqual({ id: seeded.membershipId, endDate: newEnd });
    const row = await membershipRow(seeded.membershipId);
    expect(row).toMatchObject({ start_date: newEnd, end_date: newEnd, imported_from_file: true, status: 'active' });
    expect(row.start_date).toBe(row.created_day < newEnd ? row.created_day : newEnd);
    expect(await periodRows(seeded.membershipId)).toEqual([]);
    expect(await financial(gym)).toEqual(before);
    expect(await summary(gym, seeded.memberId)).toMatchObject({
      membershipId: seeded.membershipId, membershipEndDate: newEnd, membershipEnded: true,
      payment: 'unrecorded', imported: true, dueAmountMinor: null,
    });
    expect(await historyLines(gym)).toEqual([expect.objectContaining({
      action: 'membership.import_corrected', category: 'membership', siteId: gym.sites.casa,
      membershipId: seeded.membershipId,
      actor: expect.objectContaining({ authUserId: gym.owner, name: 'Karim Alaoui' }),
      member: expect.objectContaining({ id: seeded.memberId }),
      reason: 'Corrigé depuis le fichier papier',
      changes: [{ field: 'endDate', from: oldEnd, to: newEnd }],
    })]);
  });

  it('AC12 refuses an overlapping correction but ignores a cancelled overlap', async () => {
    const gym = await createGym(admin);
    const day = await today();
    const oldEnd = addCalendarDays(day, 10);
    const seeded = await seedImported(gym, { endDate: oldEnd });
    const overlapId = await seedMembership(gym, seeded.memberId, addCalendarDays(day, 15), addCalendarDays(day, 40));
    const before = await counts(admin, gym);
    const refused = await correct(gym, seeded.membershipId, {
      expectedEndDate: oldEnd, endDate: addCalendarDays(day, 20), reason: 'Correction en conflit',
    }).expect(409);
    expect(refused.body).toMatchObject({ code: 'BUSINESS_CONFLICT' });
    expect(await membershipRow(seeded.membershipId)).toMatchObject({
      start_date: seeded.startDate, end_date: oldEnd, imported_from_file: true,
    });
    expect(await historyLines(gym)).toEqual([]);
    expect(await counts(admin, gym)).toEqual(before);

    const secondGym = await createGym(admin);
    const second = await seedImported(secondGym, { endDate: oldEnd });
    const cancelledId = await seedMembership(secondGym, second.memberId, addCalendarDays(day, 15), addCalendarDays(day, 40), 'cancelled');
    const newEnd = addCalendarDays(day, 20);
    await correct(secondGym, second.membershipId, {
      expectedEndDate: oldEnd, endDate: newEnd, reason: 'Date juste',
    }).expect(200, { id: second.membershipId, endDate: newEnd });
    const corrected = await membershipRow(second.membershipId);
    expect(corrected).toMatchObject({ start_date: corrected.created_day, end_date: newEnd, imported_from_file: true });
    expect(await membershipRow(cancelledId)).toMatchObject({
      start_date: addCalendarDays(day, 15), end_date: addCalendarDays(day, 40), imported_from_file: false,
    });
    expect(await historyLines(secondGym)).toHaveLength(1);
  });

  it('AC12 refuses stale, unchanged, non-imported and inactive corrections', async () => {
    const gym = await createGym(admin);
    const day = await today();
    const oldEnd = addCalendarDays(day, 10);
    const imported = await seedImported(gym, { endDate: oldEnd });
    const ordinaryMember = await seedImported(gym, { endDate: oldEnd });
    const [ordinary] = await admin<{ id: string }[]>`
      SELECT id FROM app.memberships
      WHERE organization_id = ${gym.org} AND customer_id = ${ordinaryMember.memberId} LIMIT 1`;
    await admin`UPDATE app.memberships SET imported_from_file = false WHERE id = ${ordinary!.id}`;
    const inactive = await seedImported(gym, { endDate: oldEnd, status: 'expired' });
    const before = await counts(admin, gym);
    const cases = [
      [imported.membershipId, addCalendarDays(oldEnd, -1), addCalendarDays(day, 20)],
      [imported.membershipId, oldEnd, oldEnd],
      [ordinary!.id, oldEnd, addCalendarDays(day, 20)],
      [inactive.membershipId, oldEnd, addCalendarDays(day, 20)],
    ] as const;
    for (const [membershipId, expectedEndDate, endDate] of cases) {
      const refused = await correct(gym, membershipId, {
        expectedEndDate, endDate, reason: 'Correction refusée',
      }).expect(409);
      expect(refused.body).toMatchObject({ code: 'BUSINESS_CONFLICT' });
    }
    expect(await membershipRow(imported.membershipId)).toMatchObject({
      start_date: imported.startDate, end_date: oldEnd, imported_from_file: true,
    });
    expect(await historyLines(gym)).toEqual([]);
    expect(await counts(admin, gym)).toEqual(before);
  });

  it('AC12 replays one correction key and lets only one of two concurrent corrections win', async () => {
    const gym = await createGym(admin);
    const day = await today();
    const oldEnd = addCalendarDays(day, 10);
    const newEnd = addCalendarDays(day, 20);
    const key = randomUUID();
    const body = { expectedEndDate: oldEnd, endDate: newEnd, reason: 'Corrigé depuis le papier' };
    const seeded = await seedImported(gym, { endDate: oldEnd });
    const first = await correct(gym, seeded.membershipId, body, { key }).expect(200);
    expect(first.body).toEqual({ id: seeded.membershipId, endDate: newEnd });
    const retry = await correct(gym, seeded.membershipId, body, { key }).expect(200);
    expect(retry.body).toEqual(first.body);
    expect(await historyLines(gym)).toHaveLength(1);
    expect(await counts(admin, gym)).toMatchObject({ requests: 1 });
    const changed = await correct(gym, seeded.membershipId, { ...body, reason: 'Autre motif' }, { key }).expect(409);
    expect(changed.body).toMatchObject({ code: 'BUSINESS_CONFLICT' });
    expect(await historyLines(gym)).toHaveLength(1);
    expect(await counts(admin, gym)).toMatchObject({ requests: 1 });

    const same = await createGym(admin);
    const sameKey = randomUUID();
    const sameSeeded = await seedImported(same, { endDate: oldEnd });
    const sameBody = { expectedEndDate: oldEnd, endDate: newEnd, reason: 'Corrigé depuis le papier' };
    const both = await Promise.all([app, secondApp].map((target) =>
      correct(same, sameSeeded.membershipId, sameBody, { key: sameKey, target }).expect(200)));
    expect(both[0].body).toEqual(both[1].body);
    expect(both[0].body).toEqual({ id: sameSeeded.membershipId, endDate: newEnd });
    expect(await historyLines(same)).toHaveLength(1);
    expect(await counts(admin, same)).toMatchObject({ requests: 1 });
    expect(await membershipRow(sameSeeded.membershipId)).toMatchObject({
      start_date: (await membershipRow(sameSeeded.membershipId)).created_day, end_date: newEnd, imported_from_file: true,
    });

    const race = await createGym(admin);
    const raceSeeded = await seedImported(race, { endDate: oldEnd });
    const raceBody = { expectedEndDate: oldEnd, endDate: newEnd, reason: 'Corrigé depuis le papier' };
    const answers = await Promise.all([app, secondApp].map((target) =>
      correct(race, raceSeeded.membershipId, raceBody, { key: randomUUID(), target })));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(answers.find(({ status }) => status === 409)?.body).toMatchObject({ code: 'BUSINESS_CONFLICT' });
    expect(await membershipRow(raceSeeded.membershipId)).toMatchObject({ end_date: newEnd, imported_from_file: true });
    expect(await historyLines(race)).toHaveLength(1);
    expect(await counts(admin, race)).toMatchObject({ requests: 1 });
  });

  it('AC14 denies the correction to other gyms, staff, invalid input, archived members and revoked owners', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    const day = await today();
    const oldEnd = addCalendarDays(day, 10);
    const newEnd = addCalendarDays(day, 20);
    const seeded = await seedImported(gym, { endDate: oldEnd });
    const before = await counts(admin, gym);
    const body = { expectedEndDate: oldEnd, endDate: newEnd, reason: 'Correction valide' };

    for (const user of [gym.staff.manager, gym.staff.cashier, gym.staff.desk, other.owner]) {
      await correct(gym, seeded.membershipId, body, { user }).expect(403, forbiddenBody);
    }
    await correct(gym, seeded.membershipId, body, { user: other.owner, org: other.org }).expect(404, notFoundBody);
    const invalid = [
      { expectedEndDate: oldEnd, endDate: newEnd },
      { expectedEndDate: oldEnd, endDate: newEnd, reason: '   ' },
      { expectedEndDate: oldEnd, endDate: '2026-02-30', reason: 'Date invalide' },
      { expectedEndDate: oldEnd, endDate: newEnd, reason: 'x'.repeat(501) },
      { ...body, extra: true },
    ];
    for (const request of invalid) await correct(gym, seeded.membershipId, request).expect(400);
    await correct(gym, seeded.membershipId, body, { key: null }).expect(400);

    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    await correct(gym, seeded.membershipId, body).expect(409, inactiveBody);
    await admin`UPDATE app.organizations SET status = 'active' WHERE id = ${gym.org}`;

    await admin`UPDATE app.customers SET archived_at = now() WHERE id = ${seeded.memberId}`;
    const archived = await correct(gym, seeded.membershipId, body).expect(409);
    expect(archived.body).toMatchObject({ code: 'MEMBER_ARCHIVED' });
    await admin`UPDATE app.customers SET archived_at = NULL WHERE id = ${seeded.memberId}`;

    await admin`UPDATE app.staff_memberships SET revoked_at = now()
      WHERE organization_id = ${gym.org} AND auth_user_id = ${gym.owner}`;
    await correct(gym, seeded.membershipId, body).expect(403, forbiddenBody);
    expect(await counts(admin, gym)).toEqual(before);
    expect(await membershipRow(seeded.membershipId)).toMatchObject({
      start_date: seeded.startDate, end_date: oldEnd, imported_from_file: true,
    });
    expect(await periodRows(seeded.membershipId)).toEqual([]);
  });

  it('extends and undoes a closure on imported coverage and still moves its site', async () => {
    const gym = await createGym(admin);
    const day = await today();
    const oldEnd = addCalendarDays(day, 10);
    const closureStart = addCalendarDays(day, 8);
    const closureEnd = addCalendarDays(day, 12);
    const imported = await seedImported(gym, { endDate: oldEnd });
    const created = await memberApi(app, gym.owner, gym.org)
      .post('/closures').set('Idempotency-Key', randomUUID())
      .send({ siteId: gym.sites.casa, startsOn: closureStart, endsOn: closureEnd, reason: 'Travaux' })
      .expect(201);
    const closureId = String(created.body.closure.id);
    const extended = await memberApi(app, gym.owner, gym.org)
      .post(`/closures/${closureId}/extend`).set('Idempotency-Key', randomUUID()).send({}).expect(200);
    expect(extended.body).toMatchObject({ extendedCount: 1, alreadyExtended: 0, skippedCount: 0 });
    expect(extended.body.extended).toMatchObject([{
      membershipId: imported.membershipId, lostDays: 3,
      beforeEndDate: oldEnd, afterEndDate: addCalendarDays(oldEnd, 3), periods: [],
    }]);
    expect(await membershipRow(imported.membershipId)).toMatchObject({
      start_date: imported.startDate, end_date: addCalendarDays(oldEnd, 3), imported_from_file: true,
    });
    expect(await periodRows(imported.membershipId)).toEqual([]);
    expect(await counts(admin, gym)).toMatchObject({ periods: 0, payments: 0 });

    const undone = await memberApi(app, gym.owner, gym.org)
      .post(`/closures/${closureId}/undo`).set('Idempotency-Key', randomUUID()).send({}).expect(200);
    expect(undone.body).toMatchObject({ restoredCount: 1, skippedCount: 0 });
    expect(await membershipRow(imported.membershipId)).toMatchObject({
      start_date: imported.startDate, end_date: oldEnd, imported_from_file: true,
    });
    expect(await periodRows(imported.membershipId)).toEqual([]);

    const movable = await seedImported(gym, { endDate: oldEnd, firstName: 'Mobile', lastName: 'Membre' });
    const moved = await memberApi(app, gym.owner, gym.org)
      .post(`/members/${movable.memberId}/site`).set('Idempotency-Key', randomUUID())
      .send({ fromSiteId: gym.sites.casa, toSiteId: gym.sites.rabat }).expect(200);
    expect(moved.body).toMatchObject({ id: movable.memberId, siteId: gym.sites.rabat });
    expect(await membershipRow(movable.membershipId)).toMatchObject({
      start_date: movable.startDate, end_date: oldEnd, imported_from_file: true, site_id: gym.sites.rabat,
    });
    expect(await periodRows(movable.membershipId)).toEqual([]);
  });
});
