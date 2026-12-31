import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RbacRolloutState, rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DashboardOverviewController } from '../src/dashboard-overview/dashboard-overview.controller.js';
import { DashboardOverviewService } from '../src/dashboard-overview/dashboard-overview.service.js';
import { FeesController } from '../src/fees/fees.controller.js';
import { FeesService } from '../src/fees/fees.service.js';
import { GymDetailsController } from '../src/gym-details/gym-details.controller.js';
import { GymDetailsService } from '../src/gym-details/gym-details.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { SetupChecklistController } from '../src/setup-checklist/setup-checklist.controller.js';
import { SetupChecklistService } from '../src/setup-checklist/setup-checklist.service.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import { customerHttpErrors } from './support/customer-http-test.js';
import {
  customerFixture,
  expectDatabaseCode,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import { forbiddenBody, inactiveBody, memberApi } from './support/member-rbac-support.js';

const rollout = rbacRolloutFromList('*');
let harness: CustomerPostgresHarness;
let admin: CustomerPostgresHarness['admin'];
let app: INestApplication;

function parseLines(text: string): Array<Record<string, unknown>> {
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

function captureStatements() {
  const previous = getActiveTelemetryRuntime();
  const operations: string[] = [];
  let count = 0;
  setActiveTelemetryRuntime({
    reportUnexpectedError: () => undefined,
    countDatabaseStatement: () => { count += 1; },
    async traceDatabaseOperation(operation, work) {
      operations.push(operation);
      return work(() => undefined);
    },
  });
  return {
    operations,
    count: () => count,
    restore: () => setActiveTelemetryRuntime(previous),
  };
}

async function createGym() {
  const org = randomUUID();
  const owner = randomUUID();
  const site = randomUUID();
  const membership = randomUUID();
  await admin`INSERT INTO auth.users(id) VALUES (${owner})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status)
    VALUES (${org},'Setup gym',${`setup-${org}`},'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${site},${org},'Casa')`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role)
    VALUES (${membership},${org},${owner},'owner')`;
  return { org, owner, site };
}

async function addStaff(gym: Awaited<ReturnType<typeof createGym>>, role: 'manager' | 'cashier') {
  const user = randomUUID();
  const membership = randomUUID();
  await admin`INSERT INTO auth.users(id) VALUES (${user})`;
  if (role === 'manager') {
    await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role)
      VALUES (${membership},${gym.org},${user},'manager')`;
  } else {
    const customRole = randomUUID();
    await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version)
      VALUES (${customRole},${gym.org},'Caisse',1)`;
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key)
      VALUES (${customRole},'members.read'), (${customRole},'plans.read')`;
    await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,custom_role_id)
      VALUES (${membership},${gym.org},${user},${customRole})`;
  }
  return user;
}

async function dashboard(gym: { org: string }, user: string) {
  const response = await memberApi(app, user, gym.org).get('/dashboard-overview').expect(200);
  return parseLines(response.text).flatMap((line) => Object.entries(line).slice(0, 1) as Array<[string, unknown]>);
}

function patch(gym: { org: string }, user: string, body: object) {
  return memberApi(app, user, gym.org).patch('/setup-checklist').send(body);
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  admin = harness.admin;
  const gate = new CredentialGateService(harness.database);
  const module = await Test.createTestingModule({
    controllers: [DashboardOverviewController, SetupChecklistController, GymDetailsController, FeesController],
    providers: [
      SupabaseJwtGuard,
      DashboardOverviewService,
      SetupChecklistService,
      GymDetailsService,
      FeesService,
      { provide: DatabaseService, useValue: harness.database },
      { provide: CredentialGateService, useValue: gate },
      { provide: RbacRolloutState, useValue: rollout },
      { provide: SupabaseJwtService, useValue: { verify: async (token: string) => ({ id: token }) } },
      { provide: FinancialReadService, useValue: new FinancialReadService(harness.database, rollout) },
      {
        provide: MembershipDeadlinesService,
        useValue: new MembershipDeadlinesService(harness.database, rollout, gate),
      },
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180_000);

afterAll(async () => {
  try {
    await app?.close();
  } finally {
    await harness?.close();
  }
});

describe('setup checklist on real PostgreSQL', () => {
  it('limits fee settings to the owner, keeps stopped fees and permits only twenty active slots', async () => {
    const gym = await createGym();
    const other = await createGym();
    const manager = await addStaff(gym, 'manager');
    const cashier = await addStaff(gym, 'cashier');
    const terms = { name: 'Carte', priceMinor: '2000', required: false, repeatable: true, active: true };
    const list = (user: string = gym.owner) => memberApi(app, user, gym.org).get('/fees?limit=25&offset=0');
    const add = (body: object, user: string = gym.owner) => memberApi(app, user, gym.org).post('/fees').send(body);
    expect((await list().expect(200)).body.items).toEqual([]);
    await patch(gym, gym.owner, { action: 'skip', step: 'fees' }).expect(200);
    expect((await list().expect(200)).body.items).toEqual([]);
    for (const user of [manager, cashier, other.owner]) {
      await list(user).expect(403);
      await add(terms, user).expect(403);
    }
    await add({ ...terms, priceMinor: '0' }).expect(400);
    const first = await add(terms).expect(201);
    const feeId = first.body.id;
    expect(await admin`SELECT id FROM app.payments WHERE organization_id = ${gym.org}`).toHaveLength(0);
    const member = randomUUID();
    const payment = randomUUID();
    await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name) VALUES (${member},${gym.org},${gym.site},'Carte','Test')`;
    await admin.begin(async tx => {
      await tx`INSERT INTO app.payments(id,organization_id,customer_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
        VALUES (${payment},${gym.org},${member},2000,now(),${gym.owner},${gym.site})`;
      await tx`INSERT INTO app.payment_lines(organization_id,payment_id,position,kind,label,amount_minor)
        VALUES (${gym.org},${payment},1,'fee','Carte',2000)`;
    });

    const edit = (body: object, user: string = gym.owner) => memberApi(app, user, gym.org).patch(`/fees/${feeId}`).send(body);
    await add({ ...terms, name: ' carte ' }).expect(409);
    await edit({ ...terms, priceMinor: '2500' }).expect(200);
    await edit({ ...terms, priceMinor: '2500' }).expect(200);
    await edit({ ...terms, priceMinor: '2500' }, manager).expect(403);
    await memberApi(app, other.owner, other.org).patch(`/fees/${feeId}`).send({ ...terms, priceMinor: '1' }).expect(404);
    expect(await admin`SELECT price_minor::text AS price FROM app.organization_fees WHERE id = ${feeId}`).toEqual([{ price: '2500' }]);
    await admin`INSERT INTO app.organization_fees(organization_id,name,price_minor,active)
      SELECT ${gym.org}, 'Frais ' || slot, 1000, true FROM generate_series(1,19) slot`;
    await add({ ...terms, name: 'Casier' }).expect(409);
    await edit({ ...terms, priceMinor: '2500', active: false }).expect(200);
    await add(terms).expect(201);
    const all = (await list().expect(200)).body.items;
    expect(all.filter((fee: { active: boolean }) => fee.active)).toHaveLength(20);
    expect(all).toContainEqual(expect.objectContaining({ id: feeId, name: 'Carte', priceMinor: '2500', active: false }));
    expect((await memberApi(app, other.owner, other.org).get('/fees').expect(200)).body.items).toEqual([]);
    expect(await admin`SELECT event_type FROM private.audit_events WHERE organization_id = ${gym.org} AND resource_id = ${feeId}
      ORDER BY created_at`).toEqual([{ event_type: 'fee.created' }, { event_type: 'fee.updated' }, { event_type: 'fee.stopped' }]);
    expect(await admin`SELECT id FROM app.payments WHERE organization_id = ${gym.org}`).toEqual([{ id: payment }]);
    expect(await admin`SELECT label, amount_minor::text AS amount FROM app.payment_lines WHERE payment_id = ${payment}`)
      .toEqual([{ label: 'Carte', amount: '2000' }]);
  });

  it('keeps insurance off until the owner sets it, records changes once and rejects foreign and staff writes', async () => {
    const gym = await createGym();
    const other = await createGym();
    const manager = await addStaff(gym, 'manager');
    const cashier = await addStaff(gym, 'cashier');
    const details = (user: string = gym.owner) => memberApi(app, user, gym.org).get('/gym-details');
    const save = (body: object, user: string = gym.owner) => memberApi(app, user, gym.org).patch('/gym-details/insurance').send(body);
    const off = { enabled: false, kind: 'once', priceMinor: null, required: false };
    const yearly = { enabled: true, kind: 'yearly', priceMinor: '10000', required: true };
    expect((await details().expect(200)).body.insurance).toEqual(off);
    await patch(gym, gym.owner, { action: 'skip', step: 'insurance' }).expect(200);
    expect((await details().expect(200)).body.insurance).toEqual(off);
    for (const user of [manager, cashier, other.owner]) {
      await details(user).expect(403);
      await save(yearly, user).expect(403);
    }
    for (const priceMinor of ['0', '-1', null]) await save({ ...yearly, priceMinor }).expect(400);
    const before = captureStatements();
    try { await save(yearly).expect(200).expect(yearly); } finally { before.restore(); }
    expect((await details().expect(200)).body.insurance).toEqual(yearly);
    await save(yearly).expect(200).expect(yearly);
    const after = captureStatements();
    const calendar = { ...yearly, kind: 'calendar', priceMinor: '12000' };
    try { await save(calendar).expect(200).expect(calendar); } finally { after.restore(); }
    expect(after.count()).toBe(before.count());
    expect(after.count()).toBe(6);
    for (const caller of [manager, cashier, other.owner]) {
      expect(await harness.database.withIdentity(caller, (tx) => tx.execute(sql`
        SELECT organization_id FROM app.organization_insurance_settings WHERE organization_id = ${gym.org}`))).toHaveLength(0);
      expect(await harness.database.withIdentityWrite(caller, (tx) => tx.execute(sql`
        UPDATE app.organization_insurance_settings SET price_minor = 1 WHERE organization_id = ${gym.org} RETURNING organization_id`))).toHaveLength(0);
    }
    const read = captureStatements();
    try { await details().expect(200); } finally { read.restore(); }
    expect(read.count()).toBe(3);
    const events = await admin`SELECT metadata FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'settings.insurance_updated' ORDER BY created_at`;
    expect(events).toHaveLength(2);
    expect(events[1]?.metadata).toMatchObject({ changes: { insurancePriceMinor: { from: '10000', to: '12000' }, insuranceKind: { from: 'yearly', to: 'calendar' } } });
    await save({ ...calendar, enabled: false }).expect(200);
    expect((await details().expect(200)).body.insurance).toEqual({ ...calendar, enabled: false });
    expect((await memberApi(app, other.owner, other.org).get('/gym-details').expect(200)).body.insurance).toEqual(off);
  });

  it('starts a new gym at zero steps and derives each step from saved data', async () => {
    const gym = await createGym();
    const initial = await dashboard(gym, gym.owner);
    expect(initial[0]?.[0]).toBe('workspace');
    expect(initial[1]).toEqual([
      'setupChecklist',
      { steps: { gym: false, plan: false, member: false, staff: false, offers: false, insurance: false, fees: false, schedule: false, payment: false }, skippedSteps: [] },
    ]);

    const planId = randomUUID();
    const customerId = randomUUID();
    const membershipId = randomUUID();
    const periodId = randomUUID();
    await admin`UPDATE app.organizations
      SET logo_version = ${randomUUID()}, phone = '+212600000000' WHERE id = ${gym.org}`;
    await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price)
      VALUES (${planId},${gym.org},'Mensuel',1,250)`;
    await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,status)
      VALUES (${customerId},${gym.org},${gym.site},'Salma','Idrissi','active')`;
    const otherGym = await createGym();
    await addStaff(otherGym, 'manager');
    expect((await dashboard(gym, gym.owner))[1]).toMatchObject(['setupChecklist', { steps: { staff: false } }]);
    await addStaff(gym, 'cashier');
    await admin`INSERT INTO app.offers(id,organization_id,name,audience,reduction,percent_off)
      VALUES (${randomUUID()},${gym.org},'Rentrée','all','percent',20)`;
    await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES (${membershipId},${gym.org},${gym.site},${customerId},${planId},CURRENT_DATE,CURRENT_DATE + 30)`;
    await admin`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status)
      VALUES (${periodId},${gym.org},${gym.site},${customerId},${membershipId},CURRENT_DATE,(CURRENT_DATE + INTERVAL '1 month')::date,CURRENT_DATE,25000,'expected')`;
    await admin`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
      VALUES (${randomUUID()},${gym.org},${periodId},25000,now(),${gym.owner},${gym.site})`;

    const completed = await dashboard(gym, gym.owner);
    expect(completed[1]).toEqual([
      'setupChecklist',
      { steps: { gym: true, plan: true, member: true, staff: true, offers: true, insurance: false, fees: false, schedule: false, payment: true }, skippedSteps: [] },
    ]);
  });

  it('hides, reopens, skips and unskips while adding exactly two statements when visible', async () => {
    const gym = await createGym();

    const visibleProbe = captureStatements();
    let sections: Array<[string, unknown]>;
    try {
      sections = await dashboard(gym, gym.owner);
    } finally {
      visibleProbe.restore();
    }
    expect(sections.map(([name]) => name)).toContain('setupChecklist');
    expect(visibleProbe.operations).toContain('dashboard_setup_checklist');
    const visibleStatements = visibleProbe.count();

    const hidden = await patch(gym, gym.owner, { action: 'hide' }).expect(200);
    expect(hidden.body).toEqual({ visible: false, skippedSteps: [] });
    const hiddenAgain = await patch(gym, gym.owner, { action: 'hide' }).expect(200);
    expect(hiddenAgain.body).toEqual({ visible: false, skippedSteps: [] });

    const hiddenProbe = captureStatements();
    let hiddenSections: Array<[string, unknown]>;
    try {
      hiddenSections = await dashboard(gym, gym.owner);
    } finally {
      hiddenProbe.restore();
    }
    expect(hiddenSections.map(([name]) => name)).not.toContain('setupChecklist');
    expect(hiddenProbe.operations).not.toContain('dashboard_setup_checklist');
    expect(visibleStatements).toBe(hiddenProbe.count() + 2);

    const reopened = await patch(gym, gym.owner, { action: 'reopen' }).expect(200);
    expect(reopened.body).toEqual({ visible: true, skippedSteps: [] });
    expect((await dashboard(gym, gym.owner)).map(([name]) => name)).toContain('setupChecklist');

    const skipped = await patch(gym, gym.owner, { action: 'skip', step: 'staff' }).expect(200);
    expect(skipped.body).toEqual({ visible: true, skippedSteps: ['staff'] });
    expect(await patch(gym, gym.owner, { action: 'skip', step: 'staff' }).expect(200)).toMatchObject({
      body: { visible: true, skippedSteps: ['staff'] },
    });
    expect((await dashboard(gym, gym.owner))[1]).toEqual([
      'setupChecklist',
      { steps: { gym: false, plan: false, member: false, staff: false, offers: false, insurance: false, fees: false, schedule: false, payment: false }, skippedSteps: ['staff'] },
    ]);

    const hiddenWithSkip = await patch(gym, gym.owner, { action: 'hide' }).expect(200);
    expect(hiddenWithSkip.body).toEqual({ visible: false, skippedSteps: ['staff'] });
    const unskipped = await patch(gym, gym.owner, { action: 'unskip', step: 'staff' }).expect(200);
    expect(unskipped.body).toEqual({ visible: false, skippedSteps: [] });

    const withoutOffers = await patch(gym, gym.owner, { action: 'skip', step: 'offers' }).expect(200);
    expect(withoutOffers.body).toEqual({ visible: false, skippedSteps: ['offers'] });
    const both = await patch(gym, gym.owner, { action: 'skip', step: 'staff' }).expect(200);
    expect(both.body).toEqual({ visible: false, skippedSteps: ['staff', 'offers'] });
    await patch(gym, gym.owner, { action: 'reopen' }).expect(200);
    expect((await dashboard(gym, gym.owner))[1]).toMatchObject(['setupChecklist', { skippedSteps: ['staff', 'offers'] }]);
    const wanted = await patch(gym, gym.owner, { action: 'unskip', step: 'offers' }).expect(200);
    expect(wanted.body).toEqual({ visible: true, skippedSteps: ['staff'] });

    for (const invalid of [
      {},
      { action: 'hide', step: 'staff' },
      { action: 'reopen', extra: true },
      { action: 'skip' },
      { action: 'skip', step: 'payment' },
      { action: 'unknown' },
    ]) {
      await patch(gym, gym.owner, invalid).expect(400).expect(customerHttpErrors.validation);
    }
  });

  it('keeps existing gyms hidden and refuses managers, cashiers and foreign owners', async () => {
    const existing = await dashboard({ org: customerFixture.atlas }, customerFixture.atlasOwner);
    expect(existing.map(([name]) => name)).not.toContain('setupChecklist');

    const gym = await createGym();
    const other = await createGym();
    const manager = await addStaff(gym, 'manager');
    const cashier = await addStaff(gym, 'cashier');

    expect((await dashboard(gym, gym.owner)).map(([name]) => name)).toContain('setupChecklist');
    expect((await dashboard(gym, manager)).map(([name]) => name)).not.toContain('setupChecklist');
    expect((await dashboard(gym, cashier)).map(([name]) => name)).not.toContain('setupChecklist');

    for (const caller of [manager, cashier]) {
      const refused = await patch(gym, caller, { action: 'hide' }).expect(403);
      expect(refused.body).toEqual(forbiddenBody);
    }
    await patch(gym, gym.owner, { action: 'hide' }).set('X-Organization-Id', other.org).expect(403).expect(forbiddenBody);
    await memberApi(app, other.owner, gym.org).get('/dashboard-overview').expect(403).expect(forbiddenBody);
    await memberApi(app, other.owner, gym.org).patch('/setup-checklist').send({ action: 'hide' })
      .expect(403).expect(forbiddenBody);
    expect(await patch(gym, gym.owner, { action: 'reopen' }).expect(200)).toMatchObject({ body: { visible: true } });

    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    const suspended = await patch(gym, gym.owner, { action: 'hide' }).expect(409);
    expect(suspended.body).toEqual(inactiveBody);
    expect((await dashboard(gym, gym.owner)).map(([name]) => name)).not.toContain('setupChecklist');
  });

  it('denies direct runtime reads and writes outside the owner policy', async () => {
    const gym = await createGym();
    const other = await createGym();
    const manager = await addStaff(gym, 'manager');
    const cashier = await addStaff(gym, 'cashier');
    await patch(gym, gym.owner, { action: 'skip', step: 'staff' }).expect(200);

    for (const caller of [manager, cashier]) {
      const rows = await harness.database.withIdentity(caller, (tx) =>
        tx.execute<{ organization_id: string }>(sql`
          SELECT organization_id FROM app.organization_setup_checklists WHERE organization_id = ${gym.org}`));
      expect(rows).toHaveLength(0);
      const updated = await harness.database.withIdentityWrite(caller, (tx) =>
        tx.execute<{ organization_id: string }>(sql`
          UPDATE app.organization_setup_checklists SET hidden = true
          WHERE organization_id = ${gym.org} RETURNING organization_id`));
      expect(updated).toHaveLength(0);
    }

    const foreignRows = await harness.database.withIdentity(other.owner, (tx) =>
      tx.execute<{ organization_id: string }>(sql`
        SELECT organization_id FROM app.organization_setup_checklists WHERE organization_id = ${gym.org}`));
    expect(foreignRows).toHaveLength(0);
    const foreignUpdate = await harness.database.withIdentityWrite(other.owner, (tx) =>
      tx.execute<{ organization_id: string }>(sql`
        UPDATE app.organization_setup_checklists SET hidden = true
        WHERE organization_id = ${gym.org} RETURNING organization_id`));
    expect(foreignUpdate).toHaveLength(0);

    const failure = await harness.database.withIdentityWrite(manager, (tx) =>
      tx.execute(sql`
        INSERT INTO app.organization_setup_checklists (organization_id, hidden)
        VALUES (${other.org}, true)`)).catch((error: unknown) => error);
    expectDatabaseCode(failure, '42501');

    const [row] = await admin`SELECT hidden, skipped_staff FROM app.organization_setup_checklists
      WHERE organization_id = ${gym.org}`;
    expect(row).toEqual({ hidden: false, skipped_staff: true });
    const otherRows = await admin`SELECT 1 FROM app.organization_setup_checklists WHERE organization_id = ${other.org}`;
    expect(otherRows).toHaveLength(0);
  });
});
