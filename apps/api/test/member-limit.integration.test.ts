import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { implementedActions } from '../src/authorization/implemented-actions.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { GymSubscriptionsController } from '../src/gym-subscriptions/gym-subscriptions.controller.js';
import { GymtrackPlansController } from '../src/gym-subscriptions/gymtrack-plans.controller.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { RegisterAndCollectService } from '../src/members/register-and-collect.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { customerFixture, startCustomerPostgres } from './support/customer-postgres-harness.js';

const {
  atlas,
  atlasOne,
  rif,
  rifOnly,
  atlasOwner,
  atlasManager,
  platformOnly,
} = customerFixture;

const platformAdmin = { id: platformOnly };
const ownerUser = { id: atlasOwner };
const managerUser = { id: atlasManager };


async function start() {
  const { admin, database, close } = await startCustomerPostgres();
  onTestFinished(close);
  const gate = new CredentialGateService(database);
  const platformAdmins = new PlatformAdminService();
  const audit = new AdminAuditService();
  const plans = new GymtrackPlansController(gate, platformAdmins, audit);
  const subscriptions = new GymSubscriptionsController(gate, platformAdmins, audit);
  const rollout = new RbacRolloutState(implementedActions);
  const membersWrite = new MembersWriteService(database, rollout);
  const registerAndCollect = new RegisterAndCollectService(database, rollout);

  const day = async (offset: number, orgId: string = atlas) => {
    const [row] = await admin`SELECT to_char((now() AT TIME ZONE timezone)::date + ${offset}::int, 'YYYY-MM-DD') AS day
      FROM app.organizations WHERE id = ${orgId}`;
    return String(row?.day);
  };

  const assignLimit = async (memberLimit: number, orgId: string = atlas) => {
    const plan = await plans.create(platformAdmin, {
      name: `Plan ${memberLimit} ${randomUUID().slice(0, 6)}`,
      priceMinor: 29_900,
      durationMonths: 1,
      memberLimit,
    });
    await subscriptions.assign(platformAdmin, orgId, {
      id: randomUUID(),
      planId: plan.id,
      startsOn: await day(0, orgId),
      endsOn: await day(30, orgId),
      replacesCurrent: true,
    });
    return plan;
  };

  const activeCount = async (orgId: string = atlas) => {
    const [row] = await admin`SELECT count(*)::int AS c FROM app.customers WHERE organization_id = ${orgId} AND archived_at IS NULL`;
    return Number(row?.c ?? 0);
  };

  return { admin, database, membersWrite, registerAndCollect, assignLimit, activeCount };
}

it('enforces the member limit atomically under parallel registrations (AC1, AC4)', async () => {
  const { admin, membersWrite, registerAndCollect, assignLimit, activeCount } = await start();
  const current = await activeCount();
  await assignLimit(current + 1);

  const [first, second] = await Promise.allSettled([
    membersWrite.create(ownerUser, atlas, {
      siteId: atlasOne,
      firstName: 'Amine',
      lastName: 'ParallelOne',
      status: 'active',
    }, randomUUID()),
    membersWrite.create(ownerUser, atlas, {
      siteId: atlasOne,
      firstName: 'Salma',
      lastName: 'ParallelTwo',
      status: 'active',
    }, randomUUID()),
  ]);

  const fulfilled = [first, second].filter((r) => r.status === 'fulfilled');
  const rejected = [first, second].filter((r) => r.status === 'rejected');
  expect(fulfilled).toHaveLength(1);
  expect(rejected).toHaveLength(1);
  expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
    response: { statusCode: 409, code: 'MEMBER_LIMIT_REACHED' },
  });
  expect(await activeCount()).toBe(current + 1);

  const [membershipPlan] = await admin`
    SELECT id FROM app.membership_plans WHERE organization_id = ${atlas} AND is_active = true LIMIT 1
  `;
  const [beforeCounts] = await admin`
    SELECT
      (SELECT count(*)::int FROM app.customers WHERE organization_id = ${atlas}) AS customers,
      (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${atlas}) AS memberships,
      (SELECT count(*)::int FROM app.payments WHERE organization_id = ${atlas}) AS payments
  `;
  await expect(registerAndCollect.registerAndCollect(ownerUser, atlas, randomUUID(), {
    siteId: atlasOne,
    planId: membershipPlan?.id,
    firstName: 'Refused',
    lastName: 'Member',
  })).rejects.toMatchObject({
    response: { statusCode: 409, code: 'MEMBER_LIMIT_REACHED' },
  });
  const [afterCounts] = await admin`
    SELECT
      (SELECT count(*)::int FROM app.customers WHERE organization_id = ${atlas}) AS customers,
      (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${atlas}) AS memberships,
      (SELECT count(*)::int FROM app.payments WHERE organization_id = ${atlas}) AS payments
  `;
  expect(afterCounts).toEqual(beforeCounts);
});

it('allows owner to list unpaid candidates, batch archive to free space, and blocks unarchive at limit (AC3, AC5)', async () => {
  const { membersWrite, assignLimit, activeCount } = await start();
  const initial = await activeCount();
  await assignLimit(initial + 2);

  const createdA = await membersWrite.create(ownerUser, atlas, {
    siteId: atlasOne,
    firstName: 'Unpaid',
    lastName: 'Alpha',
    status: 'active',
  }, randomUUID());
  const createdB = await membersWrite.create(ownerUser, atlas, {
    siteId: atlasOne,
    firstName: 'Unpaid',
    lastName: 'Beta',
    status: 'active',
  }, randomUUID());
  if (!('id' in createdA) || !('id' in createdB)) throw new Error('Expected created members');

  const candidates = await membersWrite.limitCandidates(ownerUser, atlas);
  expect(candidates.memberLimit).toBe(initial + 2);
  expect(candidates.membersUsed).toBe(initial + 2);
  expect(candidates.candidates.some((c) => c.id === createdA.id)).toBe(true);
  expect(candidates.candidates.some((c) => c.id === createdB.id)).toBe(true);

  const batchRes = await membersWrite.archiveBatch(ownerUser, atlas, randomUUID(), {
    memberIds: [createdA.id, createdB.id],
  });
  expect(batchRes).toEqual({
    archivedCount: 2,
    membersUsed: initial,
    memberLimit: initial + 2,
  });

  await assignLimit(Math.max(1, initial - 1));
  expect(await activeCount()).toBe(initial);
  await expect(membersWrite.setArchived(ownerUser, atlas, createdA.id, randomUUID(), {}, false))
    .rejects.toMatchObject({ response: { statusCode: 409, code: 'MEMBER_LIMIT_REACHED' } });
});

it('deduplicates 80/90/100 threshold notifications per week and emits only highest level on jumps (AC6, AC9)', async () => {
  const { admin, database, membersWrite, assignLimit, activeCount } = await start();
  const initial = await activeCount();
  const limit = initial + 10;
  await assignLimit(limit);

  await admin`DELETE FROM app.staff_notifications WHERE organization_id = ${atlas}`;

  const target90 = Math.ceil(limit * 0.9);
  const toInsert = target90 - initial;
  await admin`
    INSERT INTO app.customers (organization_id, site_id, first_name, last_name, status)
    SELECT ${atlas}, ${atlasOne}, 'Bulk' || g::text, 'Member', 'active'
    FROM generate_series(1, ${toInsert}::int) AS g
  `;
  await database.withIdentityWrite(atlasOwner, (tx) =>
    tx.execute(sql`SELECT private.sync_member_limit_threshold(${atlas}::uuid)`));
  await database.withIdentityWrite(atlasOwner, (tx) =>
    tx.execute(sql`SELECT private.sync_member_limit_threshold(${atlas}::uuid)`));

  const rows90 = await admin`
    SELECT event_key, message FROM app.staff_notifications
    WHERE organization_id = ${atlas} AND event_key LIKE 'member_limit.threshold:%'
  `;
  expect(rows90).toHaveLength(1);
  expect(rows90[0]?.event_key).toMatch(/^member_limit\.threshold:90:/);

  const remaining = limit - (await activeCount());
  for (let i = 0; i < remaining; i++) {
    await membersWrite.create(ownerUser, atlas, {
      siteId: atlasOne,
      firstName: `Cap${i}`,
      lastName: 'Member',
      status: 'active',
    }, randomUUID());
  }
  const rows100 = await admin`
    SELECT event_key FROM app.staff_notifications
    WHERE organization_id = ${atlas} AND event_key LIKE 'member_limit.threshold:100:%'
  `;
  expect(rows100).toHaveLength(1);
});

it('enforces non-owner isolation, cross-gym denial, and daily dedup for staff alerts (AC7, AC8, AC12)', async () => {
  const { admin, membersWrite, assignLimit, activeCount } = await start();
  const initial = await activeCount();
  await assignLimit(initial);
  await admin`DELETE FROM app.staff_notifications WHERE organization_id = ${atlas}`;

  await expect(membersWrite.limitCandidates(managerUser, atlas))
    .rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
  await expect(membersWrite.archiveBatch(managerUser, atlas, randomUUID(), { memberIds: [randomUUID()] }))
    .rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });

  await expect(membersWrite.limitCandidates(ownerUser, rif))
    .rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
  await expect(membersWrite.notifyLimitReached(ownerUser, rif, { siteId: rifOnly }))
    .rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });

  const firstAlert = await membersWrite.notifyLimitReached(managerUser, atlas, { siteId: atlasOne });
  const secondAlert = await membersWrite.notifyLimitReached(managerUser, atlas, { siteId: atlasOne });
  const thirdAlert = await membersWrite.notifyLimitReached(ownerUser, atlas, { siteId: atlasOne });
  expect(firstAlert).toEqual({ status: 'notified' });
  expect(secondAlert).toEqual({ status: 'already_notified' });
  expect(thirdAlert).toEqual({ status: 'already_notified' });

  const alerts = await admin`
    SELECT event_key, message FROM app.staff_notifications
    WHERE organization_id = ${atlas} AND event_key LIKE 'member_limit.staff_alert:%'
  `;
  expect(alerts).toHaveLength(1);
});
