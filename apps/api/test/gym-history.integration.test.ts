import { type INestApplication } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdminAuditService, recordAuditEvent } from '../src/admin-provisioning/admin-audit.service.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { GymHistoryModule } from '../src/gym-history/gym-history.module.js';
import { historyPageSql } from '../src/gym-history/gym-history.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { MembershipPlansWriteService } from '../src/membership-plans/membership-plans-write.service.js';
import { MembershipsWriteService } from '../src/memberships/memberships-write.service.js';
import { CashCommandService } from '../src/payments/cash-command.service.js';
import { isQuoteChanged } from '../src/payments/quote.js';
import { FinancialWriteService } from '../src/payments/financial-write.service.js';
import { SitesService } from '../src/sites/sites.service.js';
import { StaffRolesWriteService } from '../src/staff-roles/staff-roles-write.service.js';
import { StaffWriteService } from '../src/staff/staff-write.service.js';
import { customerHttpErrors } from './support/customer-http-test.js';
import {
  customerFixture,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import { applyCustomerMigrations } from './support/isolated-customer-db.js';

const HISTORY_VERSION = '20261228005500';
const PREVIOUS_VERSION = '20261227230805';
const { platformOnly } = customerFixture;

type Admin = CustomerPostgresHarness['admin'];

async function createGym(admin: Admin) {
  const gym = {
    org: randomUUID(), owner: randomUUID(), manager: randomUUID(), managerMembership: randomUUID(),
    site: randomUUID(), member: randomUUID(), plan: randomUUID(), membership: randomUUID(),
  };
  await admin`INSERT INTO auth.users(id) VALUES (${gym.owner}), (${gym.manager})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${gym.org},'History gym',${`history-${gym.org}`},'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${gym.site},${gym.org},'Centre')`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,display_name,contact_email) VALUES
    (${randomUUID()},${gym.org},${gym.owner},'owner','Karim Alaoui','karim@example.test'),
    (${gym.managerMembership},${gym.org},${gym.manager},'manager',' ','manager@example.test')`;
  await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
    VALUES (${gym.org},${gym.managerMembership},${gym.site})`;
  await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone)
    VALUES (${gym.member},${gym.org},${gym.site},'Sara','Test','+212600000001')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price)
    VALUES (${gym.plan},${gym.org},'Mensuel',1,250)`;
  await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
    VALUES (${gym.membership},${gym.org},${gym.site},${gym.member},${gym.plan},'2026-10-01','2026-10-31')`;
  return gym;
}

type Gym = Awaited<ReturnType<typeof createGym>>;

describe('gym history on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let app: INestApplication;
  let admin: Admin;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template' });
    admin = harness.admin;
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), DatabaseModule, GymHistoryModule],
    })
      .overrideProvider(DatabaseService)
      .useValue(harness.database)
      .overrideProvider(SupabaseJwtService)
      .useValue({ verify: async (token: string) => ({ id: token }) })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  const history = (user: string, org: string, query = '') =>
    request(app.getHttpServer()).get(`/history${query}`).set('Authorization', `Bearer ${user}`).set('X-Organization-Id', org);
  const ownerPage = async (gym: Gym, query = '') => (await history(gym.owner, gym.org, query).expect(200)).body;
  const lines = (gym: Gym) => admin`SELECT event_type, history_category, site_id, member_id, member_code, metadata
    FROM private.audit_events WHERE organization_id = ${gym.org} ORDER BY created_at, id`;
  const members = () => new MembersWriteService(harness.database);
  const visibleTo = (user: string) => harness.database.withIdentity(user, async (tx) => {
    const [row] = await tx.execute<{ events: number; personal: number }>(sql`SELECT
      (SELECT count(*)::int FROM private.audit_events) AS events,
      (SELECT count(*)::int FROM private.audit_event_personal_values) AS personal`);
    return row;
  });

  it('records a member change once, keeps personal values out of metadata and ignores an empty save', async () => {
    const gym = await createGym(admin);
    const user = { id: gym.manager };
    const patch = { phone: '+212600000002', status: 'inactive' };
    await members().patch(user, gym.org, gym.member, patch);
    await members().patch(user, gym.org, gym.member, patch);

    const recorded = await lines(gym);
    expect(recorded).toEqual([{
      event_type: 'member.updated', history_category: 'member', site_id: gym.site, member_id: gym.member,
      member_code: 100, metadata: { changes: { status: { from: 'active', to: 'inactive' } }, fields: ['phone'] },
    }]);
    const page = await ownerPage(gym);
    expect(page).toMatchObject({ hasNewer: false, hasOlder: false });
    expect(page).not.toHaveProperty('selectedActor');
    expect(page.items).toEqual([expect.objectContaining({
      action: 'member.updated', category: 'member', siteId: gym.site,
      actor: { authUserId: gym.manager, name: 'manager@example.test' },
      member: { id: gym.member, code: '100', name: 'Sara Test', available: true },
      target: { type: 'member', id: gym.member, name: 'Sara Test' },
      changes: [
        { field: 'phone', from: '+212600000001', to: '+212600000002' },
        { field: 'status', from: 'active', to: 'inactive' },
      ],
      erasedFields: [],
    })]);
  });

  it('records membership, plan, settings, role, site and staff changes with their old and new values', async () => {
    const gym = await createGym(admin);
    const user = { id: gym.owner };
    const audit = new AdminAuditService();
    const plans = new MembershipPlansWriteService(harness.database);
    const cash = new CashCommandService(harness.database, new ConfigService());
    const sites = new SitesService(harness.database);
    const roles = new StaffRolesWriteService(harness.database, audit);
    const staff = new StaffWriteService(harness.database, undefined, audit);

    const plan = await plans.create(user, gym.org, { name: 'Annuel', durationMonths: 12, price: '2500.00' });
    await plans.patch(user, gym.org, plan.id, { price: '2400.00' });
    await plans.patch(user, gym.org, plan.id, { price: '2400.00' });
    const memberships = new MembershipsWriteService(harness.database);
    await memberships.patch(user, gym.org, gym.membership, { planId: plan.id });
    await memberships.patch(user, gym.org, gym.membership, { planId: plan.id });
    await cash.setPolicy(user, gym.org, { cashPinRequired: false });
    await cash.setPolicy(user, gym.org, { cashPinRequired: true });
    await cash.setPolicy(user, gym.org, { cashPinRequired: true });
    const save = (name: string) => sites.save(user, gym.org, gym.site, () => ({ name }));
    await save('Agdal');
    await save('Agdal');
    const role = await roles.create(user, gym.org, { name: 'Accueil', permissions: ['members.read'] });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const preview = await roles.previewEdit(user, gym.org, role.id, { permissions: ['plans.read'] });
      await roles.confirmEdit(user, gym.org, role.id, { intent: preview.intent });
    }
    await staff.resetCashPin(user, gym.org, gym.managerMembership);
    await admin`INSERT INTO private.staff_cash_pins(organization_id,auth_user_id) VALUES (${gym.org},${gym.manager})`;
    await staff.resetCashPin(user, gym.org, gym.managerMembership);
    await staff.deactivate(user, gym.org, gym.managerMembership);

    const page = await ownerPage(gym);
    expect(page.items.reverse()).toMatchObject([
      { action: 'membership_plan.created', category: 'plan', target: { id: plan.id, name: 'Annuel' }, member: null },
      { action: 'membership_plan.updated', changes: [{ field: 'price', from: '2500.00', to: '2400.00' }] },
      {
        action: 'membership.updated', category: 'membership', membershipId: gym.membership, siteId: gym.site,
        member: { id: gym.member, code: '100' }, changes: [{ field: 'planName', from: 'Mensuel', to: 'Annuel' }],
      },
      {
        action: 'settings.cash_pin_policy_updated', category: 'settings', target: { type: 'cash_settings', id: gym.org },
        changes: [{ field: 'cashPinRequired', from: 'false', to: 'true' }],
      },
      { action: 'site.updated', category: 'site', siteId: gym.site, changes: [{ field: 'name', from: 'Centre', to: 'Agdal' }] },
      { action: 'staff_role.created', category: 'role', permissions: { added: ['members.read'], removed: [] } },
      { action: 'staff_role.permissions_updated', permissions: { added: ['plans.read'], removed: ['members.read'] } },
      { action: 'staff.cash_pin_reset', category: 'staff', target: { id: gym.managerMembership, name: 'manager@example.test' } },
      { action: 'staff_membership.deactivated', category: 'staff' },
    ]);
  });

  it('records a reversal with its amount, reason, site and member, and hides the normal collection', async () => {
    const gym = await createGym(admin);
    const user = { id: gym.owner };
    const cash = new CashCommandService(harness.database, new ConfigService());
    const period = await new FinancialWriteService(harness.database)
      .period(user, gym.org, 'history-period-key-1', { membershipId: gym.membership, periodIndex: 0 });
    const payment = await cash.collect(user, gym.org, 'history-collect-key-1', { periodId: period.id, amountMinor: '25000' });
    if (isQuoteChanged(payment)) throw new Error('Unexpected quote change');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await cash.correct(user, gym.org, 'history-reverse-key-1', payment.id, { reason: 'Mauvais membre' });
    }

    const { items } = await ownerPage(gym);
    expect(items).toHaveLength(2);
    expect(items).toContainEqual(expect.objectContaining({
      action: 'membership.unpaid_again', category: 'membership', siteId: gym.site, membershipId: gym.membership,
      reason: 'Mauvais membre', membershipTerms: expect.objectContaining({ planName: 'Mensuel', priceMinor: '25000' }),
    }));
    expect(items).toContainEqual(expect.objectContaining({
      action: 'payment.reverse', category: 'payment', siteId: gym.site, membershipId: gym.membership,
      amountMinor: '25000', reason: 'Mauvais membre', target: { type: 'payment', id: payment.id, name: null },
      member: { id: gym.member, code: '100', name: 'Sara Test', available: true },
    }));
    expect(JSON.stringify(await lines(gym))).not.toContain('Mauvais membre');
  });

  it('rolls the action back with its line', async () => {
    const gym = await createGym(admin);
    await admin.unsafe(`CREATE FUNCTION private.reject_history_values() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic history failure'; END $$;
      CREATE TRIGGER reject_history_values BEFORE INSERT ON private.audit_event_personal_values
      FOR EACH ROW EXECUTE FUNCTION private.reject_history_values()`);
    try {
      await expect(members().patch({ id: gym.owner }, gym.org, gym.member, { firstName: 'Salma' })).rejects.toThrow();
    } finally {
      await admin.unsafe(`DROP TRIGGER reject_history_values ON private.audit_event_personal_values;
        DROP FUNCTION private.reject_history_values()`);
    }
    expect(await lines(gym)).toHaveLength(0);
    expect(await admin`SELECT first_name FROM app.customers WHERE id = ${gym.member}`).toEqual([{ first_name: 'Sara' }]);
  });

  it('shows the lines of a gym to its owner only', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    await members().patch({ id: gym.owner }, gym.org, gym.member, { firstName: 'Salma' });
    await harness.database.withIdentityWrite(gym.owner, (tx) => recordAuditEvent(tx, {
      actorAuthUserId: gym.owner, eventType: 'credential.delivery_recorded', organizationId: gym.org,
      resourceType: 'credential_delivery', resourceId: randomUUID(),
    }));

    expect((await ownerPage(gym)).items).toHaveLength(1);
    expect((await ownerPage(other)).items).toEqual([]);
    await history(gym.manager, gym.org).expect(403).expect(customerHttpErrors.forbidden);
    await history(other.owner, gym.org).expect(403).expect(customerHttpErrors.forbidden);
    await history(platformOnly, gym.org).expect(403).expect(customerHttpErrors.forbidden);
    await history(gym.owner, gym.org, '?offset=0').expect(400).expect(customerHttpErrors.validation);

    expect(await visibleTo(gym.owner)).toEqual({ events: 1, personal: 1 });
    for (const user of [gym.manager, other.owner, platformOnly]) {
      expect(await visibleTo(user)).toEqual({ events: 0, personal: 0 });
    }
  });

  it('refuses a custom role even when it holds every permission key', async () => {
    const gym = await createGym(admin);
    const [person, role] = [randomUUID(), randomUUID()];
    await admin`INSERT INTO auth.users(id) VALUES (${person})`;
    await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${gym.org},'Tout',1)`;
    await admin`INSERT INTO app.staff_memberships(organization_id,auth_user_id,role,custom_role_id)
      VALUES (${gym.org},${person},NULL,${role})`;
    await members().patch({ id: gym.owner }, gym.org, gym.member, { firstName: 'Salma' });
    await history(person, gym.org).expect(403).expect(customerHttpErrors.forbidden);
    expect(await visibleTo(person)).toEqual({ events: 0, personal: 0 });
  });

  it('refuses changes to a line and forged writes from the runtime role', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    await members().patch({ id: gym.owner }, gym.org, gym.member, { firstName: 'Salma' });
    const denied = { cause: { code: '42501' } };
    for (const statement of [
      sql`UPDATE private.audit_events SET metadata = '{}'::jsonb`,
      sql`DELETE FROM private.audit_events`,
      sql`UPDATE private.audit_event_personal_values SET personal_values = '{}'::jsonb`,
      sql`DELETE FROM private.audit_event_personal_values`,
      sql`SELECT private.erase_member_history_values(${gym.org}::uuid, ${gym.member}::uuid)`,
    ]) {
      await expect(harness.database.withIdentityWrite(gym.owner, (tx) => tx.execute(statement))).rejects.toMatchObject(denied);
    }
    const forge = (organizationId: string, memberId: string) =>
      harness.database.withIdentityWrite(gym.owner, (tx) => recordAuditEvent(tx, {
        actorAuthUserId: gym.owner, eventType: 'member.updated', organizationId, resourceType: 'member',
        resourceId: memberId, history: { category: 'member', memberId },
      }));
    await expect(forge(other.org, other.member)).rejects.toMatchObject(denied);
    await expect(forge(gym.org, other.member)).rejects.toMatchObject({ cause: { code: '23503' } });
    await harness.database.withIdentityWrite(gym.owner, (tx) => tx.execute(sql`INSERT INTO private.audit_events
      (event_type, actor_auth_user_id, organization_id, resource_type, resource_id, history_category, member_id, member_code)
      VALUES ('member.updated', ${gym.owner}, ${gym.org}, 'member', ${gym.member}, 'member', ${gym.member}, 999)`));
    expect((await lines(gym)).map((line) => line.member_code)).toEqual([100, 100]);
  });

  it('erases the personal values of a member while the line stays', async () => {
    const gym = await createGym(admin);
    await members().patch({ id: gym.owner }, gym.org, gym.member, { firstName: 'Salma' });
    const [before] = (await ownerPage(gym)).items;
    const [erased] = await admin`SELECT private.erase_member_history_values(${gym.org}, ${gym.member}) AS count`;
    expect(erased?.count).toBe(1);
    expect((await ownerPage(gym)).items).toEqual([{ ...before, changes: [], erasedFields: ['firstName'] }]);
  });

  it('keeps the line and finds it by code after the member row is deleted', async () => {
    const gym = await createGym(admin);
    const user = { id: gym.owner };
    const created = await members().create(user, gym.org, { siteId: gym.site, firstName: 'Nora', lastName: 'Test' });
    if ('possibleDuplicates' in created) throw new Error('Expected a created member');
    await members().patch(user, gym.org, created.id, { lastName: 'Essai' });
    await members().patch(user, gym.org, gym.member, { lastName: 'Autre' });
    await admin`DELETE FROM app.customers WHERE id = ${created.id}`;

    expect(await admin`SELECT event_id FROM private.audit_event_personal_values WHERE member_id = ${created.id}`).toHaveLength(0);
    expect((await ownerPage(gym, '?member=101')).items).toEqual([expect.objectContaining({
      member: { id: created.id, code: '101', name: null, available: false },
      changes: [], erasedFields: ['lastName'],
    })]);
  });

  it('filters by member, person, site, action type and local day', async () => {
    const gym = await createGym(admin);
    const user = { id: gym.owner };
    await members().patch(user, gym.org, gym.member, { firstName: 'Salma' });
    await members().patch({ id: gym.manager }, gym.org, gym.member, { firstName: 'Sanaa' });
    await new CashCommandService(harness.database, new ConfigService()).setPolicy(user, gym.org, { cashPinRequired: true });
    const [{ number }] = await admin<[{ number: string }]>`SELECT 'GT-' || lpad(member_number::text, 6, '0') AS number
      FROM app.customers WHERE id = ${gym.member}`;
    const count = async (query: string) => (await ownerPage(gym, query)).items.length;

    expect(await count('?member=100')).toBe(2);
    expect(await count(`?member=${number}`)).toBe(2);
    expect(await count('?member=999')).toBe(0);
    expect(await count(`?siteId=${gym.site}`)).toBe(2);
    expect(await count('?category=settings')).toBe(1);
    expect(await count(`?category=member&actorAuthUserId=${gym.manager}`)).toBe(1);

    await admin`UPDATE private.audit_events SET created_at = '2026-03-10 23:30:00+00'
      WHERE organization_id = ${gym.org} AND history_category = 'settings'`;
    const [{ day }] = await admin<[{ day: string }]>`SELECT
      ('2026-03-10 23:30:00+00'::timestamptz AT TIME ZONE 'Africa/Casablanca')::date::text AS day`;
    expect(await count(`?from=${day}&to=${day}`)).toBe(1);
    expect(await count('?to=2026-03-09')).toBe(0);
  });

  it('names the selected person with or without lines', async () => {
    const gym = await createGym(admin);
    await members().patch({ id: gym.owner }, gym.org, gym.member, { firstName: 'Salma' });
    const selected = async (person: string) => (await ownerPage(gym, `?actorAuthUserId=${person}`)).selectedActor;
    expect(await selected(gym.owner)).toEqual({ authUserId: gym.owner, name: 'Karim Alaoui' });
    expect(await selected(gym.manager)).toEqual({ authUserId: gym.manager, name: 'manager@example.test' });
    expect(await selected(randomUUID())).toBeNull();
  });

  it('opens an old line that has no member code', async () => {
    const gym = await createGym(admin);
    await admin.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = 'replica'`;
      await tx`INSERT INTO private.audit_events
        (event_type,actor_auth_user_id,organization_id,resource_type,resource_id,metadata,history_category,member_id)
        VALUES ('member.updated',${gym.owner},${gym.org},'member',${gym.member},'{"changes":"old"}','member',${randomUUID()})`;
    });
    const [line] = (await ownerPage(gym)).items;
    expect(line).toMatchObject({ member: { code: null, name: null, available: false }, changes: [], erasedFields: [] });
  });

  it('pages both ways through lines written at the same instant', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    for (const target of [gym, other]) {
      await admin`INSERT INTO private.audit_events
        (event_type,actor_auth_user_id,organization_id,resource_type,resource_id,history_category,created_at)
        SELECT 'settings.cash_pin_policy_updated',${target.owner},${target.org},'cash_settings',${target.org},'settings','2026-12-01T10:00:00Z'
        FROM generate_series(1, 7)`;
    }
    const ids = (page: { items: Array<{ id: string }> }) => page.items.map((item) => item.id);
    const all = ids(await ownerPage(gym));
    expect(all).toHaveLength(7);

    const first = await ownerPage(gym, '?limit=3');
    const second = await ownerPage(gym, `?limit=3&afterId=${all[2]}`);
    const last = await ownerPage(gym, `?limit=3&afterId=${all[5]}`);
    expect([ids(first), ids(second), ids(last)]).toEqual([all.slice(0, 3), all.slice(3, 6), all.slice(6)]);
    expect([first, second, last].map(({ hasNewer, hasOlder }) => [hasNewer, hasOlder]))
      .toEqual([[false, true], [true, true], [true, false]]);

    const back = await ownerPage(gym, `?limit=3&beforeId=${all[6]}`);
    expect(ids(back)).toEqual(all.slice(3, 6));
    expect(back).toMatchObject({ hasNewer: true, hasOlder: true });
    const start = await ownerPage(gym, `?limit=3&beforeId=${all[3]}`);
    expect(ids(start)).toEqual(all.slice(0, 3));
    expect(start).toMatchObject({ hasNewer: false, hasOlder: true });

    const foreign = ids(await ownerPage(other))[0];
    expect(await ownerPage(gym, `?afterId=${foreign}`)).toEqual({ items: [], hasNewer: false, hasOlder: false });
  });

  describe('with 100,000 lines', () => {
    let gym: Gym;

    beforeAll(async () => {
      gym = await createGym(admin);
      const gyms = [gym, await createGym(admin)];
      await admin.begin(async (tx) => {
        await tx`SET LOCAL session_replication_role = 'replica'`;
        for (const target of gyms) {
          await tx`INSERT INTO private.audit_events
            (event_type,actor_auth_user_id,organization_id,resource_type,resource_id,history_category,site_id,member_id,member_code,created_at)
            SELECT 'member.updated',${target.owner}::uuid,${target.org}::uuid,'member',${target.member}::uuid,'member',${target.site}::uuid,
              CASE WHEN line % 1000 = 0 THEN ${target.member}::uuid ELSE gen_random_uuid() END,
              CASE WHEN line % 1000 = 0 THEN 100 ELSE 1000 + line END,
              '2026-01-01T00:00:00Z'::timestamptz + line * interval '1 minute'
            FROM generate_series(1, 50000) AS line`;
        }
      });
      await admin`ANALYZE private.audit_events`;
    }, 120_000);

    it('reads the first page and one member from partial indexes', async () => {
      const explain = (query: Parameters<typeof historyPageSql>[1]) =>
        harness.database.withIdentity(gym.owner, async (tx) => {
          await tx.execute(sql`SELECT set_config('gymtrack.staff_admin_organization_id', ${gym.org}, true)`);
          const rows = await tx.execute<{ 'QUERY PLAN': Array<{ 'Execution Time': number }> }>(
            sql`EXPLAIN (ANALYZE, FORMAT JSON) ${historyPageSql(gym.org, query)}`,
          );
          const [plan] = rows[0]?.['QUERY PLAN'] ?? [];
          return { text: JSON.stringify(plan), milliseconds: plan?.['Execution Time'] };
        });
      const first = await explain({ limit: 25 });
      const member = await explain({ limit: 25, member: { code: 100 } });
      process.stdout.write(`gym history, 100000 lines: first page ${first.milliseconds} ms, one member ${member.milliseconds} ms\n`);
      expect(first.text).toContain('"audit_events_history_idx"');
      expect(member.text).toContain('"audit_events_history_member_idx"');
      expect((await ownerPage(gym)).items).toHaveLength(25);
      const found = (await ownerPage(gym, '?member=100&limit=50')).items;
      expect(found).toHaveLength(50);
      expect(new Set(found.map((line: { member: { id: string } }) => line.member.id))).toEqual(new Set([gym.member]));
    });
  });
});

describe('gym history migration on an existing database', () => {
  let harness: CustomerPostgresHarness;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'cluster', throughVersion: PREVIOUS_VERSION });
  }, 180_000);

  afterAll(async () => harness.close());

  it('shows old owner actions, keeps administrator actions private and never invents a code', async () => {
    const { admin } = harness;
    const gym = await createGym(admin);
    const [period, payment, secondSite, firstSite] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const [exOwner, stranger] = [randomUUID(), randomUUID()];
    await admin`INSERT INTO auth.users(id) VALUES (${exOwner}), (${stranger})`;
    await admin.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = 'replica'`;
      await tx`INSERT INTO app.sites(id,organization_id,name) VALUES (${secondSite},${gym.org},'Deux'),(${firstSite},${gym.org},'Un')`;
      await tx`INSERT INTO private.owner_first_sites(organization_id,operation_id,site_id,name,timezone)
        VALUES (${gym.org},${randomUUID()},${firstSite},'Un','Africa/Casablanca')`;
      await tx`INSERT INTO app.staff_memberships(organization_id,auth_user_id,role,revoked_at)
        VALUES (${gym.org},${exOwner},'owner','2026-01-01T00:00:00Z')`;
      await tx`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
        VALUES (${period},${gym.org},${gym.site},${gym.member},${gym.membership},'2026-10-01','2026-11-01','2026-10-01',25000)`;
      await tx`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
        VALUES (${payment},${gym.org},${period},25000,'2026-10-02T10:00:00Z',${gym.owner},${gym.site})`;
      await tx`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason)
        VALUES (${gym.org},${payment},${gym.owner},'Ancienne erreur')`;
      const line = (type: string, actor: string, resource: string, resourceId: string, metadata = '{}') =>
        tx`INSERT INTO private.audit_events(event_type,actor_auth_user_id,organization_id,resource_type,resource_id,metadata)
          VALUES (${type},${actor},${gym.org},${resource},${resourceId},${metadata}::text::jsonb)`;
      await line('payment.reverse', gym.owner, 'payment', payment);
      await line('payment.record', gym.owner, 'payment', payment);
      await line('staff_membership.deactivated', exOwner, 'staff_membership', gym.managerMembership);
      await line('staff_role.created', stranger, 'staff_role', randomUUID());
      await line('site.updated', gym.owner, 'site', gym.site);
      await line('site.updated', gym.owner, 'site', secondSite, '{"changedFields":["name"]}');
      await line('site.updated', platformOnly, 'site', secondSite);
      await line('site.created', gym.owner, 'site', secondSite);
      await line('site.created', gym.owner, 'site', firstSite);
      await line('credential.delivery_recorded', gym.owner, 'credential_delivery', randomUUID());
    });

    await applyCustomerMigrations(admin, { afterVersion: PREVIOUS_VERSION, throughVersion: HISTORY_VERSION });

    expect(await admin`SELECT event_type, history_category, site_id, member_id, member_code, metadata
      FROM private.audit_events WHERE organization_id = ${gym.org} AND history_category IS NOT NULL
      ORDER BY history_category, event_type`).toEqual([
      {
        event_type: 'payment.reverse', history_category: 'payment', site_id: gym.site, member_id: gym.member,
        member_code: null, metadata: { amountMinor: '25000', membershipId: gym.membership, fields: ['reason'] },
      },
      { event_type: 'site.created', history_category: 'site', site_id: secondSite, member_id: null, member_code: null, metadata: {} },
      { event_type: 'site.updated', history_category: 'site', site_id: gym.site, member_id: null, member_code: null, metadata: {} },
      { event_type: 'staff_membership.deactivated', history_category: 'staff', site_id: null, member_id: null, member_code: null, metadata: {} },
    ]);
    expect(await admin`SELECT member_id, personal_values FROM private.audit_event_personal_values`).toEqual([
      { member_id: gym.member, personal_values: { reason: 'Ancienne erreur' } },
    ]);
  });
});
