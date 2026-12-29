import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { AnnouncementsController } from '../src/announcements/announcements.module.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { GymSubscriptionsController } from '../src/gym-subscriptions/gym-subscriptions.controller.js';
import { GymtrackPlansController } from '../src/gym-subscriptions/gymtrack-plans.controller.js';
import { OwnerSubscriptionService } from '../src/gym-subscriptions/owner-subscription.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { customerFixture, expectDatabaseCode, startCustomerPostgres } from './support/customer-postgres-harness.js';

const { atlas, rif, atlasOwner, atlasManager, platformOnly } = customerFixture;
const platformAdmin = { id: platformOnly };
const ownerUser = { id: atlasOwner };
const managerUser = { id: atlasManager };
const proPlan = { name: 'Pro Mensuel', priceMinor: 49_900, durationMonths: 1, memberLimit: 300 };

async function start() {
  const { admin, database, close } = await startCustomerPostgres();
  onTestFinished(close);
  const gate = new CredentialGateService(database);
  const platformAdmins = new PlatformAdminService();
  const audit = new AdminAuditService();
  const plans = new GymtrackPlansController(gate, platformAdmins, audit);
  const subscriptions = new GymSubscriptionsController(gate, platformAdmins, audit);
  const ownerSub = new OwnerSubscriptionService(gate);
  const announcements = new AnnouncementsController(gate);
  const day = async (offset: number, orgId: string = atlas) => {
    const [row] = await admin`SELECT to_char((now() AT TIME ZONE timezone)::date + ${offset}::int, 'YYYY-MM-DD') AS day
      FROM app.organizations WHERE id = ${orgId}`;
    return String(row?.day);
  };
  const assign = (planId: string, body: Record<string, unknown> = {}, orgId: string = atlas) =>
    subscriptions.assign(platformAdmin, orgId, { id: randomUUID(), planId, startsOn: '2030-01-01', ...body });
  return { admin, database, plans, subscriptions, ownerSub, announcements, day, assign };
}

it('shows no reminder at 6 days, creates one notification at 5 days and never duplicates across 10 opens (AC1, AC2)', async () => {
  const { admin, plans, ownerSub, announcements, day, assign } = await start();
  const plan = await plans.create(platformAdmin, proPlan);

  await assign(plan.id, { startsOn: await day(-10), endsOn: await day(6) });
  const atSix = await ownerSub.getForOwner(ownerUser, atlas);
  expect(atSix.subscription).toMatchObject({
    planName: 'Pro Mensuel',
    priceMinor: 49_900,
    memberLimit: 300,
    state: 'active',
    daysRemaining: 6,
    reminderKind: null,
  });
  expect(await admin`SELECT count(*)::int AS c FROM app.staff_notifications WHERE organization_id = ${atlas}`).toEqual([{ c: 0 }]);

  await admin`UPDATE app.gym_subscriptions SET ends_at = (${await day(5)}::date::timestamp AT TIME ZONE 'Africa/Casablanca') WHERE organization_id = ${atlas}`;
  for (let i = 0; i < 10; i++) {
    const res = await ownerSub.getForOwner(ownerUser, atlas);
    expect(res.subscription).toMatchObject({ state: 'ending_soon', daysRemaining: 5, reminderKind: 'ending_soon' });
  }
  const rows = await admin`SELECT event_key, message, link FROM app.staff_notifications WHERE organization_id = ${atlas}`;
  expect(rows).toHaveLength(1);
  expect(rows[0]?.link).toBe(`/dashboard/subscription?organization=${atlas}`);

  const bell = await announcements.list(ownerUser, atlas);
  expect(bell.notifications.items).toHaveLength(1);
  expect(bell.unreadNotifications).toBe(1);
});

it('shows expired reminder after end date without blocking gym operations (AC3)', async () => {
  const { admin, plans, ownerSub, day, assign } = await start();
  const plan = await plans.create(platformAdmin, proPlan);
  await assign(plan.id, { startsOn: await day(-35), endsOn: await day(-1) });

  const res = await ownerSub.getForOwner(ownerUser, atlas);
  expect(res.subscription).toMatchObject({ state: 'expired', reminderKind: 'expired' });
  const rows = await admin`SELECT message FROM app.staff_notifications WHERE organization_id = ${atlas}`;
  expect(rows).toHaveLength(1);
  expect(rows[0]?.message).toContain('expiré');
});

it('hides plan price, reminders and page from non-owners and other gyms (AC4, AC10)', async () => {
  const { database, plans, ownerSub, day, assign } = await start();
  const plan = await plans.create(platformAdmin, proPlan);
  await assign(plan.id, { startsOn: await day(-10), endsOn: await day(3) });

  await expect(ownerSub.getForOwner(managerUser, atlas)).rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
  await expect(ownerSub.getForOwner(ownerUser, rif)).rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });

  const directManager = await database.withIdentity(atlasManager, (tx) =>
    tx.execute(sql`SELECT * FROM private.owner_gym_subscription(${atlas}::uuid)`));
  expect(directManager).toEqual([]);

  const directOtherGym = await database.withIdentity(atlasOwner, (tx) =>
    tx.execute(sql`SELECT * FROM private.owner_gym_subscription(${rif}::uuid)`));
  expect(directOtherGym).toEqual([]);

  const syncError = await database.withIdentityWrite(atlasManager, (tx) =>
    tx.execute(sql`SELECT private.sync_owner_subscription_reminder(${atlas}::uuid)`))
    .then(() => undefined, (error: unknown) => error);
  expectDatabaseCode(syncError, '42501');
});

it('emits no reminder when ends_at is null (AC5) or during a trial with 5 days left (AC7)', async () => {
  const { admin, plans, ownerSub, day, assign } = await start();
  await admin`INSERT INTO app.gym_subscriptions (id, organization_id, plan_name, starts_at)
    VALUES (gen_random_uuid(), ${atlas}, 'Existing access', now() - interval '30 days')`;

  const openEnded = await ownerSub.getForOwner(ownerUser, atlas);
  expect(openEnded.subscription).toMatchObject({ planName: 'Existing access', endsAt: null, reminderKind: null });
  expect(await admin`SELECT count(*)::int AS c FROM app.staff_notifications WHERE organization_id = ${atlas}`).toEqual([{ c: 0 }]);

  const plan = await plans.create(platformAdmin, proPlan);
  await assign(plan.id, { startsOn: await day(0), endsOn: await day(5), trial: true, replacesCurrent: true });
  const trialRes = await ownerSub.getForOwner(ownerUser, atlas);
  expect(trialRes.subscription).toMatchObject({ state: 'trial', trial: true, daysRemaining: 5, reminderKind: null });
  expect(await admin`SELECT count(*)::int AS c FROM app.staff_notifications WHERE organization_id = ${atlas}`).toEqual([{ c: 0 }]);
});

it('removes old date reminders after renewal or extension (AC6, AC8)', async () => {
  const { admin, plans, ownerSub, announcements, day, assign } = await start();
  const plan = await plans.create(platformAdmin, proPlan);
  const oldEnd = await day(4);
  await assign(plan.id, { startsOn: await day(-20), endsOn: oldEnd });

  await ownerSub.getForOwner(ownerUser, atlas);
  expect(await admin`SELECT count(*)::int AS c FROM app.staff_notifications WHERE organization_id = ${atlas}`).toEqual([{ c: 1 }]);

  await assign(plan.id, { startsOn: oldEnd, endsOn: await day(34) });
  const afterRenewal = await ownerSub.getForOwner(ownerUser, atlas);
  expect(afterRenewal.subscription).toMatchObject({ state: 'active', reminderKind: null });
  expect(await admin`SELECT count(*)::int AS c FROM app.staff_notifications WHERE organization_id = ${atlas}`).toEqual([{ c: 0 }]);

  const bell = await announcements.list(ownerUser, atlas);
  expect(bell.notifications.items).toHaveLength(0);
  expect(bell.unreadNotifications).toBe(0);
});
