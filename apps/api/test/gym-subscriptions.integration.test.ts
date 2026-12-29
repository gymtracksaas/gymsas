import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { AdminProvisioningService } from '../src/admin-provisioning/admin-provisioning.service.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import type { DatabaseService } from '../src/database/database.service.js';
import { GymSubscriptionsController } from '../src/gym-subscriptions/gym-subscriptions.controller.js';
import { GymtrackPlansController } from '../src/gym-subscriptions/gymtrack-plans.controller.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { customerFixture, expectDatabaseCode, startCustomerPostgres } from './support/customer-postgres-harness.js';

const { atlas, rif, atlasOwner, atlasManager, dualUser, platformOnly } = customerFixture;
const platformAdmin = { id: platformOnly };
const basic = { name: 'Basic', priceMinor: 30_000, durationMonths: 1, memberLimit: 300 };

async function start() {
  const { admin, database, close } = await startCustomerPostgres();
  onTestFinished(close);
  const gate = new CredentialGateService(database);
  const platformAdmins = new PlatformAdminService();
  const audit = new AdminAuditService();
  const plans = new GymtrackPlansController(gate, platformAdmins, audit);
  const subscriptions = new GymSubscriptionsController(gate, platformAdmins, audit);
  const day = async (offset: number) => {
    const [row] = await admin`SELECT to_char((now() AT TIME ZONE timezone)::date + ${offset}::int, 'YYYY-MM-DD') AS day
      FROM app.organizations WHERE id = ${atlas}`;
    return String(row?.day);
  };
  const assign = (planId: string, body: Record<string, unknown> = {}, organizationId: string = atlas) =>
    subscriptions.assign(platformAdmin, organizationId, { id: randomUUID(), planId, startsOn: '2030-01-01', ...body });
  return {
    admin, database, plans, subscriptions, day, assign,
    workspace: new AdminProvisioningService(database, audit, platformAdmins, gate),
  };
}

type Current = { state: string; plan_name: string; member_limit: number | null };
async function current(database: DatabaseService, actor: string, organizationId: string): Promise<Current | undefined> {
  const [row] = await database.withIdentity(actor, (tx) => tx.execute<Current>(
    sql`SELECT state, plan_name, member_limit FROM private.gym_subscription(${organizationId})`));
  return row;
}

const code = (value: string, status = 409) => ({ status, response: expect.objectContaining({ code: value }) as unknown });
const failure = (work: Promise<unknown>) => work.then(() => undefined, (error: unknown) => error);

async function existingAccess(admin: Awaited<ReturnType<typeof start>>['admin']) {
  await admin`INSERT INTO app.gym_subscriptions (id, organization_id, plan_name, starts_at)
    SELECT gen_random_uuid(), id, 'Existing access', now() - interval '30 days' FROM app.organizations`;
}

it('gives a gym a plan and shows its plan, dates and limit on the gym page', async () => {
  const { admin, database, plans, assign, workspace, day } = await start();
  const plan = await plans.create(platformAdmin, basic);
  expect(plan).toEqual({ id: expect.any(String), ...basic, active: true });
  const section = await assign(plan.id, { startsOn: await day(0) });
  expect(section.current).toMatchObject({ planName: 'Basic', state: 'active', trial: false, memberLimit: 300 });
  expect(section.items).toMatchObject([{ planName: 'Basic', priceMinor: 30_000, durationMonths: 1, memberLimit: 300, cancelledAt: null }]);
  const [dates] = await admin`SELECT
      (starts_at AT TIME ZONE 'Africa/Casablanca') + interval '1 month' = ends_at AT TIME ZONE 'Africa/Casablanca' AS one_month,
      starts_at <= now() AND starts_at > now() - interval '1 minute' AS from_now
    FROM app.gym_subscriptions`;
  expect(dates).toEqual({ one_month: true, from_now: true });
  const page = await workspace.getOrganizationWorkspace(platformAdmin, atlas);
  expect(page.subscription).toEqual({ ...section, plans: [plan] });
  expect(await current(database, atlasOwner, atlas)).toEqual({ state: 'active', plan_name: 'Basic', member_limit: 300 });
  expect(await admin`SELECT event_type, organization_id, actor_auth_user_id, history_category FROM private.audit_events ORDER BY created_at, event_type DESC`)
    .toEqual([
      { event_type: 'gymtrack_plan.created', organization_id: null, actor_auth_user_id: platformOnly, history_category: null },
      { event_type: 'gym_subscription.assigned', organization_id: atlas, actor_auth_user_id: platformOnly, history_category: null },
    ]);
});

it('keeps the price and limit a gym already bought when the plan changes', async () => {
  const { plans, assign, workspace, day } = await start();
  const plan = await plans.create(platformAdmin, basic);
  await assign(plan.id, { startsOn: await day(0) });
  expect(await plans.update(platformAdmin, plan.id, { name: 'Basic 2', priceMinor: 45_000, memberLimit: 100 }))
    .toMatchObject({ name: 'Basic 2', priceMinor: 45_000, memberLimit: 100, durationMonths: 1 });
  const { subscription } = await workspace.getOrganizationWorkspace(platformAdmin, atlas);
  expect(subscription.items).toMatchObject([{ planName: 'Basic', priceMinor: 30_000, memberLimit: 300 }]);
  expect(subscription.current).toMatchObject({ planName: 'Basic', memberLimit: 300 });
  await expect(plans.create(platformAdmin, { ...basic, name: 'BASIC 2' })).rejects.toMatchObject(code('GYMTRACK_PLAN_NAME_TAKEN'));
  await plans.update(platformAdmin, plan.id, { active: false });
  await expect(assign(plan.id)).rejects.toMatchObject(code('GYMTRACK_PLAN_INACTIVE'));
  expect((await workspace.getOrganizationWorkspace(platformAdmin, atlas)).subscription.plans).toEqual([]);
  expect((await plans.list(platformAdmin)).items).toMatchObject([{ id: plan.id, active: false }]);
});

it('refuses overlapping subscriptions, also when two are sent at the same time', async () => {
  const { admin, plans, assign } = await start();
  const plan = await plans.create(platformAdmin, basic);
  await assign(plan.id, { startsOn: '2030-01-01', endsOn: '2030-02-01' });
  await expect(assign(plan.id, { startsOn: '2030-01-15' })).rejects.toMatchObject(code('SUBSCRIPTION_OVERLAP'));
  const both = await Promise.allSettled([
    assign(plan.id, { startsOn: '2030-02-01' }), assign(plan.id, { startsOn: '2030-02-10' }),
  ]);
  expect(both.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(await admin`SELECT 1 FROM app.gym_subscriptions`).toHaveLength(2);
  await expect(assign(plan.id, { startsOn: '2030-01-10' }, rif)).resolves.toMatchObject({ items: [{ planName: 'Basic' }] });
});

it('saves a repeated request once and refuses the same id for another gym', async () => {
  const { admin, plans, assign, day } = await start();
  await existingAccess(admin);
  const plan = await plans.create(platformAdmin, basic);
  const body = { id: randomUUID(), startsOn: await day(0), replacesCurrent: true };
  const [first, second] = await Promise.all([assign(plan.id, body), assign(plan.id, body)]);
  expect(second).toEqual(first);
  expect(first?.current?.planName).toBe('Basic');
  expect(first?.items).toHaveLength(2);
  expect(await admin`SELECT 1 FROM private.audit_events WHERE event_type = 'gym_subscription.assigned'`).toHaveLength(1);
  await expect(assign(plan.id, body, rif)).rejects.toMatchObject(code('SUBSCRIPTION_ID_REUSED'));
});

it('ends the running subscription only when the admin asks for it', async () => {
  const { admin, database, plans, assign, day } = await start();
  await existingAccess(admin);
  expect(await current(database, atlasOwner, atlas)).toEqual({ state: 'active', plan_name: 'Existing access', member_limit: null });
  const plan = await plans.create(platformAdmin, basic);
  const startsOn = await day(10);
  await expect(assign(plan.id, { startsOn })).rejects.toMatchObject(code('SUBSCRIPTION_OVERLAP'));
  const section = await assign(plan.id, { startsOn, replacesCurrent: true });
  expect(section.current).toMatchObject({ planName: 'Existing access', state: 'active', memberLimit: null });
  expect(section.items.map((item) => item.planName)).toEqual(['Basic', 'Existing access']);
  expect(section.items[1]?.endsAt).toBe(section.items[0]?.startsAt);
  expect(await current(database, dualUser, rif)).toMatchObject({ plan_name: 'Existing access' });
});

it('applies more places as soon as they are bought and fewer places only from the paid start', async () => {
  const { database, plans, assign, day } = await start();
  const plan = await plans.create(platformAdmin, basic);
  const large = await plans.create(platformAdmin, { ...basic, name: 'Large', memberLimit: 800 });
  const small = await plans.create(platformAdmin, { ...basic, name: 'Small', memberLimit: 100 });
  await assign(plan.id, { startsOn: await day(0), endsOn: await day(20) });
  await assign(small.id, { startsOn: await day(20), endsOn: await day(40) });
  expect(await current(database, atlasOwner, atlas)).toMatchObject({ plan_name: 'Basic', member_limit: 300 });
  await assign(large.id, { startsOn: await day(40) });
  expect(await current(database, atlasOwner, atlas)).toMatchObject({ plan_name: 'Basic', member_limit: 800 });
});

it('calculates the state from the dates, and an expired gym still works', async () => {
  const { admin, database, plans, assign, subscriptions, day } = await start();
  expect(await current(database, atlasOwner, atlas)).toBeUndefined();
  const plan = await plans.create(platformAdmin, basic);
  const section = await assign(plan.id, { startsOn: await day(-3), endsOn: await day(6), trial: true });
  const [saved] = section.items;
  if (!saved) throw new Error('Missing subscription');
  const state = async () => (await current(database, atlasOwner, atlas))?.state;
  expect(await state()).toBe('trial');
  await admin`UPDATE app.gym_subscriptions SET is_trial = false`;
  expect(await state()).toBe('active');
  const end = async (endsOn: string | null) => (await subscriptions.changeEnd(platformAdmin, atlas, saved.id, { endsOn })).current?.state;
  expect(await end(await day(5))).toBe('ending_soon');
  await assign(plan.id, { startsOn: await day(5) });
  expect(await state()).toBe('active');
  expect(await end(await day(0))).toBe('expired');
  expect(await admin`SELECT status FROM app.organizations WHERE id = ${atlas}`).toEqual([{ status: 'active' }]);
  expect(await database.withIdentity(atlasOwner, (tx) =>
    tx.execute(sql`SELECT 1 FROM app.customers WHERE organization_id = ${atlas} LIMIT 1`))).toHaveLength(1);
  await expect(end(null)).rejects.toMatchObject(code('SUBSCRIPTION_OVERLAP'));
  await expect(end('2020-01-01')).rejects.toMatchObject(code('SUBSCRIPTION_DATES_INVALID', 400));
});

it('removes a subscription only before it starts, and keeps it in the history', async () => {
  const { admin, plans, assign, subscriptions, day } = await start();
  const plan = await plans.create(platformAdmin, basic);
  const [running] = (await assign(plan.id, { startsOn: await day(0) })).items;
  const [planned] = (await assign(plan.id, { startsOn: '2030-01-01' })).items;
  if (!running || !planned) throw new Error('Missing subscription');
  await expect(subscriptions.cancel(platformAdmin, atlas, running.id)).rejects.toMatchObject(code('SUBSCRIPTION_STARTED'));
  const after = await subscriptions.cancel(platformAdmin, atlas, planned.id);
  expect(after.items[0]).toMatchObject({ id: planned.id, cancelledAt: expect.any(String) as unknown });
  await subscriptions.cancel(platformAdmin, atlas, planned.id);
  expect(await admin`SELECT 1 FROM private.audit_events WHERE event_type = 'gym_subscription.cancelled'`).toHaveLength(1);
  await expect(assign(plan.id, { startsOn: '2030-01-01' })).resolves.toBeDefined();
  await expect(subscriptions.cancel(platformAdmin, rif, planned.id)).rejects.toMatchObject({ status: 404 });
  await expect(subscriptions.changeEnd(platformAdmin, atlas, planned.id, { endsOn: '2031-01-01' })).rejects.toMatchObject({ status: 404 });
});

it('refuses gym people everywhere, in the API and in the database', async () => {
  const { admin, database, plans, assign, subscriptions, day } = await start();
  const plan = await plans.create(platformAdmin, basic);
  const [saved] = (await assign(plan.id, { startsOn: await day(0) })).items;
  if (!saved) throw new Error('Missing subscription');
  const body = { id: randomUUID(), planId: plan.id, startsOn: '2030-01-01' };
  for (const actor of [atlasOwner, atlasManager, dualUser]) {
    const person = { id: actor };
    for (const attempt of [
      () => plans.list(person), () => plans.create(person, basic), () => plans.update(person, plan.id, { priceMinor: 0 }),
      () => subscriptions.assign(person, atlas, body), () => subscriptions.changeEnd(person, atlas, saved.id, { endsOn: null }),
      () => subscriptions.cancel(person, atlas, saved.id),
    ]) await expect(attempt()).rejects.toMatchObject({ status: 403 });
    expect(await database.withIdentity(actor, (tx) => tx.execute(sql`SELECT id FROM app.gym_subscriptions`))).toHaveLength(0);
    expect(await database.withIdentity(actor, (tx) => tx.execute(sql`SELECT id FROM private.gymtrack_plans`))).toHaveLength(0);
    expect(await database.withIdentityWrite(actor, (tx) =>
      tx.execute(sql`UPDATE app.gym_subscriptions SET ends_at = NULL RETURNING id`))).toHaveLength(0);
  }
  expectDatabaseCode(await failure(database.withIdentityWrite(atlasOwner, (tx) => tx.execute(sql`
    INSERT INTO app.gym_subscriptions (id, organization_id, plan_name, starts_at, created_by_auth_user_id)
    VALUES (${randomUUID()}, ${rif}, 'Free', now(), ${atlasOwner})`))), '42501');
  expectDatabaseCode(await failure(database.withIdentityWrite(platformOnly, (tx) =>
    tx.execute(sql`UPDATE app.gym_subscriptions SET price_minor = 0`))), '42501');
  expect(await current(database, atlasOwner, rif)).toBeUndefined();
  expect(await current(database, atlasManager, atlas)).toMatchObject({ member_limit: 300 });
  expect(await admin`SELECT 1 FROM app.gym_subscriptions`).toHaveLength(1);
});

it('refuses unusable values', async () => {
  const { plans, assign, subscriptions } = await start();
  for (const invalid of [
    {}, { ...basic, name: ' ' }, { ...basic, priceMinor: -1 }, { ...basic, priceMinor: 1.5 }, { ...basic, durationMonths: 0 },
    { ...basic, memberLimit: 0 }, { ...basic, memberLimit: '300' }, { ...basic, active: true },
  ]) await expect(plans.create(platformAdmin, invalid)).rejects.toMatchObject({ status: 400 });
  const plan = await plans.create(platformAdmin, basic);
  await expect(plans.update(platformAdmin, plan.id, {})).rejects.toMatchObject({ status: 400 });
  await expect(plans.update(platformAdmin, randomUUID(), { priceMinor: 1 })).rejects.toMatchObject({ status: 404 });
  for (const invalid of [{ startsOn: '2030-02-30' }, { trial: 'yes' }, { id: 'x' }, { extra: true }]) {
    await expect(assign(plan.id, invalid)).rejects.toMatchObject({ status: 400 });
  }
  await expect(assign(plan.id, { endsOn: '2030-01-01' })).rejects.toMatchObject(code('SUBSCRIPTION_DATES_INVALID', 400));
  await expect(assign(plan.id, { trial: true, endsOn: null })).rejects.toMatchObject(code('SUBSCRIPTION_DATES_INVALID', 400));
  await expect(assign(randomUUID())).rejects.toMatchObject({ status: 404 });
  await expect(assign(plan.id, {}, randomUUID())).rejects.toMatchObject({ status: 404 });
  const [trial] = (await assign(plan.id, { trial: true })).items;
  if (!trial) throw new Error('Missing subscription');
  await expect(subscriptions.changeEnd(platformAdmin, atlas, trial.id, { endsOn: null })).rejects.toMatchObject(code('SUBSCRIPTION_DATES_INVALID', 400));
});

it('requires a reason and extends an expired trial once from today', async () => {
  const { plans, assign, subscriptions, day } = await start();
  const plan = await plans.create(platformAdmin, basic);
  const [trial] = (await assign(plan.id, { startsOn: await day(-10), endsOn: await day(-2), trial: true })).items;
  if (!trial) throw new Error('Missing trial');
  const input = { days: 7, expectedEndsAt: trial.endsAt, reason: 'Delayed opening' };
  const extend = (body: unknown) => subscriptions.changeEnd(platformAdmin, atlas, trial.id, body);
  await expect(extend({ ...input, reason: ' ' })).rejects.toMatchObject({ status: 400 });
  await expect(extend({ ...input, days: 31 })).rejects.toMatchObject({ status: 400 });
  await expect(subscriptions.changeEnd({ id: atlasOwner }, atlas, trial.id, input)).rejects.toMatchObject({ status: 403 });
  const result = await extend(input);
  expect(result.extensions).toHaveLength(1);
  expect(result.extensions[0]).toMatchObject({ days: 7, reason: input.reason });
  expect(result.current?.state).toBe('trial');
  await expect(extend(input)).rejects.toMatchObject({ status: 409 });
});
