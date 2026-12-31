import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import { claimArchiveRun } from '../src/database/archive-transactions.js';
import {
  decideArchive,
  type ArchiveBatchDecision,
  type ArchiveWorkItem,
} from '../src/member-auto-archive/archive-decision.js';
import {
  processArchiveBatchDetailed,
  type ArchiveBatchSummary,
} from '../src/member-auto-archive/archive-store.js';
import { addCalendarDays, calendarAnniversary } from '../src/payments/calendar.js';
import { customerFixture, expectDatabaseCode, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { buildRbacTestApp, forbiddenBody, inactiveBody, memberApi, notFoundBody } from './support/member-rbac-support.js';

type Admin = CustomerPostgresHarness['admin'];
type AutoGym = { org: string; owner: string; site: string; plan: string };
type WorkRow = {
  revision: string;
  next_action_at: Date | null;
  notice_revision: string | null;
  notice_delivered_at: Date | null;
  notice_anchor_on: string | null;
  notice_reason: string | null;
  kept_on: string | null;
};

describe('automatic archive storage', () => {
  const { atlas, atlasOne, rif, atlasOwner } = customerFixture;
  let harness: CustomerPostgresHarness;
  let admin: Admin;
  let archiveDb: ReturnType<typeof postgres>;
  let app: INestApplication;
  let appOff: INestApplication;
  let archiveStatements = 0;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'cluster' });
    admin = harness.admin;
    await admin`ALTER ROLE gymtrack_archive LOGIN`;
    archiveDb = postgres({
      host: '127.0.0.1',
      port: harness.port,
      database: harness.databaseName,
      user: 'gymtrack_archive',
      max: 1,
      onnotice: () => {},
      debug: (_connection: number, text: string) => {
        if (/private\.(?:claim|apply)_member_auto_archive_batch\(/.test(text)) archiveStatements += 1;
      },
    });
    const verifyJwt = async (token: string) => ({ id: token });
    const rollout = rbacRolloutFromList('*');
    app = await buildRbacTestApp({
      database: harness.database,
      rollout,
      verifyJwt,
      config: new ConfigService({ AUTO_ARCHIVE_ENABLED: 'true' }),
    });
    appOff = await buildRbacTestApp({
      database: harness.database,
      rollout,
      verifyJwt,
      config: new ConfigService({ AUTO_ARCHIVE_ENABLED: 'false' }),
    });
  });
  afterAll(async () => {
    try {
      await app?.close();
      await appOff?.close();
    } finally {
      try {
        await archiveDb?.end({ timeout: 5 });
      } finally {
        await harness?.close();
      }
    }
  });

  function decideAll(members: readonly ArchiveWorkItem[], now: Date): ArchiveBatchDecision[] {
    return members.map((member) => ({
      organizationId: member.organizationId,
      memberId: member.memberId,
      revision: member.revision,
      ...decideArchive(member, now),
    }));
  }

  async function runBatch(limit = 25): Promise<ArchiveBatchSummary> {
    return archiveDb.begin((tx) => processArchiveBatchDetailed(tx, limit, decideAll));
  }

  async function cleanArchiveQueue() {
    const [row] = await admin<{ max: string }[]>`SELECT COALESCE(max(member_number), 0)::text AS max FROM app.customers`;
    await admin`INSERT INTO private.member_auto_archive_lease (
        singleton, owner_id, expires_at, scan_after, epoch_started_at, last_batch_at
      ) VALUES (
        true, ${randomUUID()}, now() + interval '90 seconds', ${row?.max ?? '0'}::bigint,
        now() - interval '1 hour', now()
      )
      ON CONFLICT (singleton) DO UPDATE SET
        scan_after = EXCLUDED.scan_after,
        epoch_started_at = EXCLUDED.epoch_started_at,
        last_batch_at = now(),
        expires_at = EXCLUDED.expires_at`;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if ((await runBatch(25)).outcome === 'drained') break;
    }
  }

  async function casablancaToday() {
    const [row] = await admin<{ day: string }[]>`
      SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date::text AS day`;
    return row?.day ?? '';
  }

  async function createAutoGym() {
    const gym: AutoGym = { org: randomUUID(), owner: randomUUID(), site: randomUUID(), plan: randomUUID() };
    await admin`INSERT INTO auth.users(id) VALUES (${gym.owner})`;
    await admin`INSERT INTO app.organizations(id, name, slug, status)
      VALUES (${gym.org}, 'Auto archive', ${`auto-${gym.org}`}, 'active')`;
    await admin`INSERT INTO app.sites(id, organization_id, name) VALUES (${gym.site}, ${gym.org}, 'Casa')`;
    await admin`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
      VALUES (${gym.plan}, ${gym.org}, 'Mensuel', 1, 250)`;
    await admin`INSERT INTO app.staff_memberships(organization_id, auth_user_id, role)
      VALUES (${gym.org}, ${gym.owner}, 'owner')`;
    return gym;
  }

  async function addManager(gym: AutoGym) {
    const manager = randomUUID();
    await admin`INSERT INTO auth.users(id) VALUES (${manager})`;
    const [membership] = await admin<{ id: string }[]>`
      INSERT INTO app.staff_memberships(organization_id, auth_user_id, role)
      VALUES (${gym.org}, ${manager}, 'manager') RETURNING id`;
    await admin`INSERT INTO app.site_assignments(organization_id, staff_membership_id, site_id)
      VALUES (${gym.org}, ${membership?.id}, ${gym.site})`;
    return manager;
  }

  async function addAutoMember(gym: AutoGym, createdAt: string | null = null) {
    const id = randomUUID();
    await admin`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status, created_at)
      VALUES (${id}, ${gym.org}, ${gym.site}, 'Auto', 'Member', 'active',
        COALESCE(${createdAt}::timestamptz, now()))`;
    const [row] = await admin<{ member_code: number; member_number: string }[]>`
      SELECT member_code, member_number::text FROM app.customers WHERE id = ${id}`;
    return { id, code: String(row?.member_code), number: String(row?.member_number) };
  }

  async function addCoverage(
    gym: AutoGym,
    memberId: string,
    startDate: string,
    endDate: string,
    status = 'active',
    imported = false,
  ) {
    const [row] = await admin<{ id: string }[]>`
      INSERT INTO app.memberships(organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status, imported_from_file)
      VALUES (${gym.org}, ${gym.site}, ${memberId}, ${gym.plan}, ${startDate}::date, ${endDate}::date, ${status}, ${imported})
      RETURNING id`;
    return String(row?.id);
  }

  async function addPeriod(gym: AutoGym, memberId: string, membershipId: string) {
    const [row] = await admin<{ id: string }[]>`
      INSERT INTO app.membership_periods(
        organization_id, site_id, customer_id, membership_id, starts_on, ends_on_exclusive, due_date, price_minor, status
      ) VALUES (
        ${gym.org}, ${gym.site}, ${memberId}, ${membershipId},
        '2025-01-10'::date, '2025-02-10'::date, '2025-01-10'::date, 25000, 'expected'
      ) RETURNING id`;
    return String(row?.id);
  }

  async function workRow(memberId: string) {
    const [row] = await admin<WorkRow[]>`
      SELECT revision, next_action_at, notice_revision, notice_delivered_at,
        to_char(notice_anchor_on, 'YYYY-MM-DD') AS notice_anchor_on,
        notice_reason, to_char(kept_on, 'YYYY-MM-DD') AS kept_on
      FROM private.member_auto_archive_work WHERE customer_id = ${memberId}`;
    return row;
  }

  async function archivedAt(memberId: string) {
    const [row] = await admin<{ archived_at: Date | null }[]>`
      SELECT archived_at FROM app.customers WHERE id = ${memberId}`;
    return row?.archived_at ?? null;
  }

  it('renews only the current run until expiry and rolls back failed takeovers', async () => {
    const owner = randomUUID();
    const other = randomUUID();
    const claim = (id: string) => admin.begin((tx) => claimArchiveRun(tx, id));
    expect(await claim(owner)).toBe(true);
    const [lease] = await admin`SELECT expires_at > now() + interval '60 seconds' AS covers_run
      FROM private.member_auto_archive_lease WHERE owner_id = ${owner}`;
    expect(lease.covers_run).toBe(true);
    expect(await claim(owner)).toBe(true);
    expect(await claim(other)).toBe(false);
    await admin`UPDATE private.member_auto_archive_lease SET expires_at = now() - interval '1 second'`;
    await expect(admin.begin(async (tx) => {
      expect(await claimArchiveRun(tx, other)).toBe(true);
      throw new Error('batch failed');
    })).rejects.toThrow('batch failed');
    expect(await claim(owner)).toBe(true);
    expect(await claim(other)).toBe(false);
  });

  it('rejects wrong gyms, stale notices and scheduling less than seven days after delivery', async () => {
    const member = randomUUID();
    await admin`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
      VALUES (${member}, ${atlas}, ${atlasOne}, 'Test', 'Archive', 'active')`;
    const queue = (gym: string) => admin`INSERT INTO private.member_auto_archive_work(organization_id, customer_id)
      VALUES (${gym}, ${member})`;
    await expect(queue(rif)).rejects.toMatchObject({ code: '23503' });
    await queue(atlas);
    const schedule = (hours: number) => admin`UPDATE private.member_auto_archive_work
      SET notice_revision = revision, notice_delivered_at = now(),
          notice_anchor_on = current_date, notice_reason = 'coverage_ended',
          next_action_at = now() + ${hours} * interval '1 hour'
      WHERE customer_id = ${member} RETURNING customer_id`;
    await expect(schedule(167)).rejects.toMatchObject({ code: '23514' });
    expect(await schedule(168)).toHaveLength(1);
    await expect(admin`UPDATE private.member_auto_archive_work SET revision = gen_random_uuid()
      WHERE customer_id = ${member}`).rejects.toMatchObject({ code: '23514' });
  });

  it('keeps work and coordination private even from the gym owner', async () => {
    const { database } = harness;
    for (const query of [
      sql`SELECT * FROM private.member_auto_archive_work`,
      sql`DELETE FROM private.member_auto_archive_work`,
      sql`SELECT * FROM private.member_auto_archive_lease`,
      sql`DELETE FROM private.member_auto_archive_lease`,
    ]) {
      await expect(database.withIdentityWrite(atlasOwner, (tx) => tx.execute(query)))
        .rejects.toMatchObject({ cause: { code: '42501' } });
    }
  });

  it('AC10 notices an imported membership that ended eight months ago before archiving it', async () => {
    await cleanArchiveQueue();
    const day = await casablancaToday();
    const gym = await createAutoGym();
    const member = await addAutoMember(gym, '2024-01-10T12:00:00.000Z');
    const endedOn = addCalendarDays(day, -240);
    const membershipId = await addCoverage(gym, member.id, addCalendarDays(day, -270), endedOn, 'active', true);

    const first = await runBatch();
    expect(first).toMatchObject({ outcome: 'drained', claimed: 1, deferred: 0, noticed: 1, archived: 0 });
    expect(await archivedAt(member.id)).toBeNull();
    const work = await workRow(member.id);
    expect(work).toMatchObject({ notice_reason: 'coverage_ended', notice_anchor_on: endedOn, kept_on: null });
    expect(work?.notice_revision).toBe(work?.revision);
    expect(await admin`SELECT 1 FROM app.member_archive_events WHERE organization_id = ${gym.org}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM app.staff_notifications WHERE organization_id = ${gym.org}`).toHaveLength(1);
    const [stored] = await admin<{ imported_from_file: boolean }[]>`
      SELECT imported_from_file FROM app.memberships WHERE id = ${membershipId}`;
    expect(stored?.imported_from_file).toBe(true);
  });

  it('keeps an automatically archived pending answer separate from confirmed departure reasons', async () => {
    await cleanArchiveQueue();
    const gym=await createAutoGym();
    const manager=await addManager(gym);
    const member=await addAutoMember(gym,'2025-01-10T00:00:00Z');
    const answerId=randomUUID();
    await memberApi(app,manager,gym.org).post(`/member-answers/${member.id}`)
      .send({id:answerId,answer:'not_returning',reason:'moved'}).expect(201);
    expect((await runBatch()).noticed).toBe(1);
    await admin`UPDATE private.member_auto_archive_lease SET epoch_started_at=now()-interval '30 days' WHERE singleton`;
    await admin`UPDATE private.member_auto_archive_work SET notice_delivered_at=now()-interval '8 days 1 hour',next_action_at=now()-interval '1 minute' WHERE organization_id=${gym.org}`;
    expect((await runBatch()).archived).toBe(1);
    const owner=memberApi(app,gym.owner,gym.org);
    const month=(await casablancaToday()).slice(0,7);
    expect((await owner.get(`/member-answers/totals?month=${month}`).expect(200)).body).toEqual({items:[],automatic:1});
    expect((await owner.get(`/member-answers/${member.id}`).expect(200)).body.items[0]).toMatchObject({id:answerId,state:'dismissed'});
    expect((await owner.post(`/member-answers/${member.id}/${answerId}/resolve`).send({archive:true}).expect(201)).body).toEqual({state:'dismissed'});
    expect((await owner.get(`/member-answers/totals?month=${month}`).expect(200)).body).toEqual({items:[],automatic:1});
  });

  it('notifies before archiving, runs twice without a second effect, and records the automatic history', async () => {
    await cleanArchiveQueue();
    const day = await casablancaToday();
    const gym = await createAutoGym();
    const never = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    const covered = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    await addCoverage(gym, covered.id, '2025-01-10', '2025-07-10');
    const manager = await addManager(gym);

    const first = await runBatch();
    expect(first).toMatchObject({ outcome: 'drained', claimed: 2, deferred: 0, noticed: 2, archived: 0 });
    expect(await archivedAt(never.id)).toBeNull();
    expect(await archivedAt(covered.id)).toBeNull();

    const neverWork = await workRow(never.id);
    const coveredWork = await workRow(covered.id);
    expect(neverWork).toMatchObject({ notice_reason: 'never_subscribed', notice_anchor_on: '2025-01-10', kept_on: null });
    expect(coveredWork).toMatchObject({ notice_reason: 'coverage_ended', notice_anchor_on: '2025-07-10', kept_on: null });
    expect(neverWork?.notice_revision).toBe(neverWork?.revision);
    expect(coveredWork?.notice_revision).toBe(coveredWork?.revision);
    for (const memberId of [never.id, covered.id]) {
      const [gap] = await admin<{ ok: boolean }[]>`
        SELECT next_action_at >= notice_delivered_at + interval '168 hours' AS ok
        FROM private.member_auto_archive_work WHERE customer_id = ${memberId}`;
      expect(gap?.ok).toBe(true);
    }

    const noticeRows = await admin<{ event_key: string; message: string; link: string }[]>`
      SELECT event_key, message, link FROM app.staff_notifications
      WHERE organization_id = ${gym.org} ORDER BY event_key`;
    expect(noticeRows).toEqual([{
      event_key: `member_auto_archive.notice:${day}`,
      message: '2 membres seront bientôt archivés automatiquement. Vous pouvez les garder.',
      link: `/dashboard/members/auto-archive?organization=${gym.org}`,
    }]);

    const ownerApi = memberApi(app, gym.owner, gym.org);
    const offApi = memberApi(appOff, gym.owner, gym.org);
    expect((await ownerApi.get('/members?limit=25').expect(200)).body).toMatchObject({ autoArchive: true });
    expect((await offApi.get('/members?limit=25').expect(200)).body).not.toHaveProperty('autoArchive');
    await offApi.get('/members/auto-archive/upcoming').expect(404, notFoundBody);
    await offApi.get('/members/auto-archive/archived').expect(404, notFoundBody);
    await offApi.post(`/members/${never.id}/auto-archive/keep`).send({}).expect(404, notFoundBody);
    await memberApi(app, manager, gym.org).get('/members/auto-archive/upcoming').expect(403, forbiddenBody);
    for (const path of [
      '/members/auto-archive/upcoming?limit=0',
      '/members/auto-archive/upcoming?limit=51',
      '/members/auto-archive/upcoming?after=not-a-cursor',
      '/members/auto-archive/upcoming?extra=1',
      '/members/auto-archive/archived?date=2026-02-30',
    ]) {
      await ownerApi.get(path).expect(400);
    }

    const upcoming = await ownerApi.get('/members/auto-archive/upcoming').expect(200);
    expect(upcoming.body).toMatchObject({ total: 2, nextCursor: null });
    const upcomingItems = upcoming.body.items as Array<Record<string, string>>;
    expect(upcomingItems.map((item) => item.memberId).sort()).toEqual([never.id, covered.id].sort());
    expect(upcomingItems.find((item) => item.memberId === never.id)).toMatchObject({
      fullName: 'Auto Member', memberCode: never.code, siteId: gym.site,
      archiveOn: addCalendarDays(day, 8), since: '2025-01-10', reason: 'never_subscribed',
    });
    expect(upcomingItems.find((item) => item.memberId === covered.id)).toMatchObject({
      fullName: 'Auto Member', memberCode: covered.code, siteId: gym.site,
      archiveOn: addCalendarDays(day, 8), since: '2025-07-10', reason: 'coverage_ended',
    });

    const workBefore = await admin`SELECT to_jsonb(w) AS row FROM private.member_auto_archive_work w
      WHERE organization_id = ${gym.org} ORDER BY customer_id`;
    const notificationsBefore = await admin`SELECT to_jsonb(n) AS row FROM app.staff_notifications n
      WHERE organization_id = ${gym.org} ORDER BY event_key`;
    const second = await runBatch();
    expect(second).toMatchObject({ claimed: 0, noticed: 0, archived: 0 });
    expect(await admin`SELECT to_jsonb(w) AS row FROM private.member_auto_archive_work w
      WHERE organization_id = ${gym.org} ORDER BY customer_id`).toEqual(workBefore);
    expect(await admin`SELECT to_jsonb(n) AS row FROM app.staff_notifications n
      WHERE organization_id = ${gym.org} ORDER BY event_key`).toEqual(notificationsBefore);

    await admin`UPDATE private.member_auto_archive_lease
      SET epoch_started_at = now() - interval '30 days' WHERE singleton`;
    await admin`UPDATE private.member_auto_archive_work
      SET notice_delivered_at = now() - interval '8 days 1 hour',
          next_action_at = now() - interval '1 minute'
      WHERE organization_id = ${gym.org}`;
    const archivedRun = await runBatch();
    expect(archivedRun).toMatchObject({ archived: 2, noticed: 0, waiting: 0 });
    expect(await archivedAt(never.id)).not.toBeNull();
    expect(await archivedAt(covered.id)).not.toBeNull();
    expect(await admin`SELECT 1 FROM private.member_auto_archive_work WHERE organization_id = ${gym.org}`).toHaveLength(0);

    const events = await admin<{ customer_id: string; action: string; origin: string; actor_auth_user_id: string | null }[]>`
      SELECT customer_id, action, origin, actor_auth_user_id FROM app.member_archive_events
      WHERE organization_id = ${gym.org} ORDER BY id`;
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.customer_id).sort()).toEqual([never.id, covered.id].sort());
    for (const event of events) {
      expect(event).toMatchObject({ action: 'archived', origin: 'automatic', actor_auth_user_id: null });
    }

    const history = await admin<{
      event_type: string; actor_auth_user_id: string | null; resource_type: string;
      metadata: unknown; history_category: string; site_id: string; member_id: string;
    }[]>`
      SELECT event_type, actor_auth_user_id, resource_type, metadata, history_category, site_id, member_id
      FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'member.auto_archived'`;
    expect(history).toHaveLength(2);
    for (const row of history) {
      expect(row).toMatchObject({
        event_type: 'member.auto_archived', actor_auth_user_id: null, resource_type: 'member',
        metadata: {}, history_category: 'member', site_id: gym.site,
      });
    }
    expect(history.map((row) => row.member_id).sort()).toEqual([never.id, covered.id].sort());

    const finalNotifications = await admin<{ event_key: string; message: string; link: string }[]>`
      SELECT event_key, message, link FROM app.staff_notifications
      WHERE organization_id = ${gym.org} ORDER BY event_key`;
    expect(finalNotifications).toEqual([
      {
        event_key: `member_auto_archive.notice:${day}`,
        message: '2 membres seront bientôt archivés automatiquement. Vous pouvez les garder.',
        link: `/dashboard/members/auto-archive?organization=${gym.org}`,
      },
      {
        event_key: `member_auto_archive.summary:${day}`,
        message: '2 membres ont été archivés automatiquement.',
        link: `/dashboard/members/auto-archive?organization=${gym.org}&view=archived&date=${day}`,
      },
    ]);

    const pageOne = await ownerApi.get('/members/auto-archive/archived?limit=1').expect(200);
    expect(pageOne.body.items).toHaveLength(1);
    expect(pageOne.body.nextCursor).toEqual(expect.any(String));
    const [firstItem] = pageOne.body.items as Array<Record<string, unknown>>;
    expect(firstItem).toMatchObject({ fullName: 'Auto Member', siteId: gym.site, stillArchived: true });
    expect(firstItem?.archivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const pageTwo = await ownerApi
      .get(`/members/auto-archive/archived?limit=1&after=${encodeURIComponent(String(pageOne.body.nextCursor))}`)
      .expect(200);
    expect(pageTwo.body.items).toHaveLength(1);
    expect(pageTwo.body.nextCursor).toBeNull();
    expect([String(firstItem?.memberId), String((pageTwo.body.items as Array<Record<string, unknown>>)[0]?.memberId)].sort())
      .toEqual([never.id, covered.id].sort());
    const dated = await ownerApi.get(`/members/auto-archive/archived?date=${day}`).expect(200);
    expect(dated.body.items).toHaveLength(2);
    const emptyDay = await ownerApi.get('/members/auto-archive/archived?date=2000-01-01').expect(200);
    expect(emptyDay.body).toEqual({ nextCursor: null, items: [] });
  });

  it('archives without changing an unpaid period or its amount', async () => {
    await cleanArchiveQueue();
    const gym = await createAutoGym();
    const member = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    const membershipId = await addCoverage(gym, member.id, '2025-01-10', '2025-02-09');
    const periodId = await addPeriod(gym, member.id, membershipId);
    const periodsBefore = await admin`SELECT to_jsonb(p) AS row FROM app.membership_periods p
      WHERE organization_id = ${gym.org}`;
    await runBatch();
    await admin`UPDATE private.member_auto_archive_lease
      SET epoch_started_at = now() - interval '30 days' WHERE singleton`;
    await admin`UPDATE private.member_auto_archive_work
      SET notice_delivered_at = now() - interval '8 days 1 hour',
          next_action_at = now() - interval '1 minute'
      WHERE customer_id = ${member.id}`;
    const archived = await runBatch();
    expect(archived.archived).toBe(1);
    expect(await archivedAt(member.id)).not.toBeNull();
    expect(await admin`SELECT to_jsonb(p) AS row FROM app.membership_periods p
      WHERE organization_id = ${gym.org}`).toEqual(periodsBefore);
    const [period] = await admin<{ status: string; price_minor: string }[]>`
      SELECT status, price_minor::text FROM app.membership_periods WHERE id = ${periodId}`;
    expect(period).toEqual({ status: 'expected', price_minor: '25000' });
  });

  it('keeps renewed members, next-month coverage and payments recorded after a notice', async () => {
    await cleanArchiveQueue();
    const day = await casablancaToday();
    const gym = await createAutoGym();
    const renewing = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    const paying = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    await addCoverage(gym, renewing.id, '2025-01-10', '2025-07-10');
    const payingMembership = await addCoverage(gym, paying.id, '2025-01-10', '2025-02-09');
    const periodId = await addPeriod(gym, paying.id, payingMembership);
    const first = await runBatch();
    expect(first).toMatchObject({ noticed: 2, archived: 0 });

    await addCoverage(gym, renewing.id, day, addCalendarDays(day, 1));
    await admin`INSERT INTO app.payments(
        organization_id, membership_period_id, amount_minor, received_at, recorded_at,
        recorded_by_auth_user_id, collected_site_id
      ) VALUES (
        ${gym.org}, ${periodId}, 25000, now(), now(), ${gym.owner}, ${gym.site}
      )`;
    await admin`UPDATE private.member_auto_archive_lease
      SET epoch_started_at = now() - interval '30 days' WHERE singleton`;
    await admin`UPDATE private.member_auto_archive_work
      SET notice_delivered_at = now() - interval '8 days 1 hour',
          next_action_at = now() - interval '1 minute'
      WHERE organization_id = ${gym.org}`;
    const after = await runBatch();
    expect(after).toMatchObject({ claimed: 2, archived: 0, noticed: 0 });
    for (const memberId of [renewing.id, paying.id]) {
      expect(await archivedAt(memberId)).toBeNull();
      const work = await workRow(memberId);
      expect(work?.notice_revision).toBeNull();
      expect(work?.notice_reason).toBeNull();
      const [future] = await admin<{ future: boolean }[]>`
        SELECT next_action_at > now() AS future FROM private.member_auto_archive_work WHERE customer_id = ${memberId}`;
      expect(future?.future).toBe(true);
    }
    expect((await workRow(paying.id))?.kept_on).toBe(day);
    expect((await workRow(renewing.id))?.kept_on).toBeNull();
    expect(await admin`SELECT 1 FROM app.member_archive_events WHERE organization_id = ${gym.org}`).toHaveLength(0);
    const notificationKeys = await admin<{ event_key: string }[]>`
      SELECT event_key FROM app.staff_notifications WHERE organization_id = ${gym.org}`;
    expect(notificationKeys.map((row) => row.event_key)).toEqual([`member_auto_archive.notice:${day}`]);
  });

  it('defers a gym locked by a foreground write and a locked customer row', async () => {
    await cleanArchiveQueue();
    const gym = await createAutoGym();
    const first = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    const second = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    await addCoverage(gym, first.id, '2025-01-10', '2025-07-10');
    await addCoverage(gym, second.id, '2025-01-10', '2025-07-10');

    let gymSummary: ArchiveBatchSummary | null = null;
    await admin.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${gym.org}::text, 230026))`;
      gymSummary = await runBatch();
    });
    expect(gymSummary).toMatchObject({ claimed: 2, deferred: 2, noticed: 0, archived: 0 });
    expect(await admin`SELECT 1 FROM app.member_archive_events WHERE organization_id = ${gym.org}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM app.staff_notifications WHERE organization_id = ${gym.org}`).toHaveLength(0);
    for (const memberId of [first.id, second.id]) {
      const [row] = await admin<{ future: boolean; notice: string | null }[]>`
        SELECT next_action_at > now() + interval '9 minutes' AS future, notice_revision AS notice
        FROM private.member_auto_archive_work WHERE customer_id = ${memberId}`;
      expect(row).toEqual({ future: true, notice: null });
    }

    await cleanArchiveQueue();
    const customerGym = await createAutoGym();
    const locked = await addAutoMember(customerGym, '2025-01-10T12:00:00.000Z');
    await admin`INSERT INTO private.member_auto_archive_work(organization_id, customer_id, next_action_at)
      VALUES (${customerGym.org}, ${locked.id}, now())`;
    let customerSummary: ArchiveBatchSummary | null = null;
    await admin.begin(async (tx) => {
      await tx`SELECT 1 FROM app.customers WHERE id = ${locked.id} FOR UPDATE`;
      customerSummary = await runBatch();
    });
    expect(customerSummary).toMatchObject({ claimed: 1, deferred: 1, noticed: 0, archived: 0 });
    const [lockedRow] = await admin<{ future: boolean; notice: string | null }[]>`
      SELECT next_action_at > now() + interval '9 minutes' AS future, notice_revision AS notice
      FROM private.member_auto_archive_work WHERE customer_id = ${locked.id}`;
    expect(lockedRow).toEqual({ future: true, notice: null });
    expect(await archivedAt(locked.id)).toBeNull();
  });

  it('finds new members with the cursor and stops at the first young row', async () => {
    await cleanArchiveQueue();
    const gym = await createAutoGym();
    const oldFirst = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    const young = await addAutoMember(gym);
    const oldAfterYoung = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    const summary = await runBatch();
    expect(summary).toMatchObject({ claimed: 1, noticed: 1, archived: 0 });
    expect(await workRow(oldFirst.id)).toBeDefined();
    expect(await workRow(young.id)).toBeUndefined();
    expect(await workRow(oldAfterYoung.id)).toBeUndefined();
    const [lease] = await admin<{ scan_after: string }[]>`SELECT scan_after::text FROM private.member_auto_archive_lease WHERE singleton`;
    expect(lease?.scan_after).toBe(oldFirst.number);
    const next = await runBatch();
    expect(next).toMatchObject({ claimed: 0, noticed: 0, archived: 0 });
    expect(await workRow(oldAfterYoung.id)).toBeUndefined();
    expect(await archivedAt(oldAfterYoung.id)).toBeNull();
  });

  it('keeps a notice across a three-day gap but voids it after a six-day gap, and catches up overdue work', async () => {
    await cleanArchiveQueue();
    const gym = await createAutoGym();
    const member = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    await addCoverage(gym, member.id, '2025-01-10', '2025-07-10');
    await runBatch();
    const initial = await workRow(member.id);
    expect(initial?.notice_revision).toBe(initial?.revision);

    await admin`UPDATE private.member_auto_archive_lease
      SET epoch_started_at = now() - interval '10 days',
          last_batch_at = now() - interval '3 days'
      WHERE singleton`;
    await admin`UPDATE private.member_auto_archive_work
      SET notice_delivered_at = now() - interval '4 days',
          next_action_at = now() + interval '4 days'
      WHERE customer_id = ${member.id}`;
    const beforeThree = await workRow(member.id);
    const kept = await runBatch(1);
    expect(kept).toMatchObject({ claimed: 0, noticed: 0, archived: 0 });
    expect(await workRow(member.id)).toEqual(beforeThree);
    const [current] = await admin<{ current: boolean }[]>`
      SELECT w.notice_delivered_at >= l.epoch_started_at AS current
      FROM private.member_auto_archive_work w
      JOIN private.member_auto_archive_lease l ON l.singleton
      WHERE w.customer_id = ${member.id}`;
    expect(current?.current).toBe(true);

    await admin`UPDATE private.member_auto_archive_lease
      SET last_batch_at = now() - interval '6 days' WHERE singleton`;
    await admin`UPDATE private.member_auto_archive_work
      SET notice_delivered_at = now() - interval '8 days 1 hour',
          next_action_at = now() - interval '1 minute'
      WHERE customer_id = ${member.id}`;
    const voided = await runBatch(1);
    expect(voided).toMatchObject({ claimed: 1, noticed: 1, archived: 0 });
    const afterSix = await workRow(member.id);
    expect(afterSix?.revision).not.toBe(initial?.revision);
    expect(afterSix?.notice_revision).toBe(afterSix?.revision);
    expect(afterSix?.notice_delivered_at?.getTime()).toBeGreaterThan(
      beforeThree?.notice_delivered_at?.getTime() ?? 0,
    );
    expect(await archivedAt(member.id)).toBeNull();

    await cleanArchiveQueue();
    const catchUpGym = await createAutoGym();
    const catchUp = await addAutoMember(catchUpGym, '2025-01-10T12:00:00.000Z');
    await addCoverage(catchUpGym, catchUp.id, '2025-01-10', '2025-07-10');
    await runBatch();
    await admin`UPDATE private.member_auto_archive_lease
      SET epoch_started_at = now() - interval '10 days',
          last_batch_at = now() - interval '3 days'
      WHERE singleton`;
    await admin`UPDATE private.member_auto_archive_work
      SET notice_delivered_at = now() - interval '8 days 1 hour',
          next_action_at = now() - interval '1 minute'
      WHERE customer_id = ${catchUp.id}`;
    const caughtUp = await runBatch(1);
    expect(caughtUp).toMatchObject({ claimed: 1, archived: 1 });
    expect(await archivedAt(catchUp.id)).not.toBeNull();
  });

  it('parks suspended gyms without notice and requires a fresh eight-day notice after reactivation', async () => {
    await cleanArchiveQueue();
    const day = await casablancaToday();
    const gym = await createAutoGym();
    const member = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    await addCoverage(gym, member.id, '2025-01-10', '2025-07-10');
    await runBatch();
    expect((await workRow(member.id))?.notice_revision).not.toBeNull();

    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    await admin`UPDATE private.member_auto_archive_work
      SET notice_delivered_at = now() - interval '8 days 1 hour',
          next_action_at = now() - interval '1 minute'
      WHERE customer_id = ${member.id}`;
    const parkedRun = await runBatch(1);
    expect(parkedRun).toMatchObject({ claimed: 1, noticed: 0, archived: 0 });
    const parked = await workRow(member.id);
    expect(parked).toMatchObject({ next_action_at: null, notice_revision: null, notice_reason: null });
    expect(await archivedAt(member.id)).toBeNull();

    const suspendedGym = await createAutoGym();
    const suspendedMember = await addAutoMember(suspendedGym, '2025-01-10T12:00:00.000Z');
    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${suspendedGym.org}`;
    await runBatch();
    expect(await workRow(suspendedMember.id)).toMatchObject({ next_action_at: null, notice_revision: null });
    expect(await admin`SELECT 1 FROM app.staff_notifications WHERE organization_id = ${suspendedGym.org}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM app.member_archive_events WHERE organization_id = ${suspendedGym.org}`).toHaveLength(0);
    const gymNotifications = await admin<{ event_key: string }[]>`
      SELECT event_key FROM app.staff_notifications WHERE organization_id = ${gym.org}`;
    expect(gymNotifications.map((row) => row.event_key)).toEqual([`member_auto_archive.notice:${day}`]);

    const beforeReactivation = await workRow(member.id);
    await admin`UPDATE app.organizations SET status = 'active' WHERE id = ${gym.org}`;
    const reactivated = await workRow(member.id);
    expect(reactivated?.revision).not.toBe(beforeReactivation?.revision);
    expect(reactivated?.next_action_at).not.toBeNull();
    expect(reactivated?.notice_revision).toBeNull();
    const freshRun = await runBatch(1);
    expect(freshRun).toMatchObject({ claimed: 1, noticed: 1, archived: 0 });
    const fresh = await workRow(member.id);
    expect(fresh).toMatchObject({ notice_reason: 'coverage_ended', notice_anchor_on: '2025-07-10' });
    expect(fresh?.notice_revision).toBe(fresh?.revision);
    const [freshGap] = await admin<{ ok: boolean }[]>`
      SELECT next_action_at >= notice_delivered_at + interval '168 hours' AS ok
      FROM private.member_auto_archive_work WHERE customer_id = ${member.id}`;
    expect(freshGap?.ok).toBe(true);
    expect(await archivedAt(member.id)).toBeNull();
    const duringNotice = await runBatch();
    expect(duringNotice).toMatchObject({ claimed: 0, archived: 0 });
    expect(await archivedAt(member.id)).toBeNull();

    await admin`UPDATE private.member_auto_archive_lease
      SET epoch_started_at = now() - interval '30 days' WHERE singleton`;
    await admin`UPDATE private.member_auto_archive_work
      SET notice_delivered_at = now() - interval '8 days 1 hour',
          next_action_at = now() - interval '1 minute'
      WHERE customer_id = ${member.id}`;
    const eventually = await runBatch(1);
    expect(eventually).toMatchObject({ claimed: 1, archived: 1 });
    expect(await archivedAt(member.id)).not.toBeNull();
  });

  it('defers a gym suspended at the same moment as the batch and archives nobody', async () => {
    await cleanArchiveQueue();
    const gym = await createAutoGym();
    const member = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    await addCoverage(gym, member.id, '2025-01-10', '2025-07-10');
    let summary: ArchiveBatchSummary | null = null;
    await admin.begin(async (tx) => {
      await tx`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
      summary = await runBatch();
    });
    expect(summary).toMatchObject({ claimed: 1, deferred: 1, noticed: 0, archived: 0 });
    expect(await archivedAt(member.id)).toBeNull();
    expect(await admin`SELECT 1 FROM app.member_archive_events WHERE organization_id = ${gym.org}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM app.staff_notifications WHERE organization_id = ${gym.org}`).toHaveLength(0);
  });

  it('lets the owner keep a noticed member idempotently and refuses stale, unauthorized or suspended requests', async () => {
    await cleanArchiveQueue();
    const day = await casablancaToday();
    const gym = await createAutoGym();
    const manager = await addManager(gym);
    const otherGym = await createAutoGym();
    const member = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    await addCoverage(gym, member.id, '2025-01-10', '2025-07-10');
    await runBatch();
    const beforeKeep = await workRow(member.id);
    expect(beforeKeep?.notice_revision).toBe(beforeKeep?.revision);
    const ownerApi = memberApi(app, gym.owner, gym.org);

    const upcoming = await ownerApi.get('/members/auto-archive/upcoming').expect(200);
    expect(upcoming.body).toMatchObject({ total: 1 });
    await memberApi(app, manager, gym.org).get('/members/auto-archive/upcoming').expect(403, forbiddenBody);
    await memberApi(app, manager, gym.org).post(`/members/${member.id}/auto-archive/keep`)
      .send({}).expect(403, forbiddenBody);
    await memberApi(app, otherGym.owner, otherGym.org).post(`/members/${member.id}/auto-archive/keep`)
      .send({}).expect(404, notFoundBody);
    await ownerApi.post(`/members/${randomUUID()}/auto-archive/keep`).send({}).expect(404, notFoundBody);
    await ownerApi.post(`/members/${member.id}/auto-archive/keep`).send({ extra: true }).expect(400);
    const staleMember = await addAutoMember(gym);
    const stale = await ownerApi.post(`/members/${staleMember.id}/auto-archive/keep`).send({}).expect(409);
    expect(stale.body.code).toBe('BUSINESS_CONFLICT');

    const keptUntil = calendarAnniversary(day, 6);
    const kept = await ownerApi.post(`/members/${member.id}/auto-archive/keep`).send({}).expect(200);
    expect(kept.body).toEqual({ memberId: member.id, keptUntil });
    const afterKeep = await workRow(member.id);
    expect(afterKeep).toMatchObject({ kept_on: day, notice_revision: null, notice_reason: null });
    expect(afterKeep?.revision).not.toBe(beforeKeep?.revision);
    expect((await admin`SELECT 1 FROM app.member_archive_events WHERE customer_id = ${member.id}`)).toHaveLength(0);
    const auditAfterKeep = await admin<{
      event_type: string; actor_auth_user_id: string; metadata: unknown; history_category: string;
    }[]>`
      SELECT event_type, actor_auth_user_id, metadata, history_category FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'member.auto_archive_kept'`;
    expect(auditAfterKeep).toEqual([{
      event_type: 'member.auto_archive_kept', actor_auth_user_id: gym.owner,
      metadata: { keptUntil }, history_category: 'member',
    }]);

    const workAfterKeep = await admin`SELECT to_jsonb(w) AS row FROM private.member_auto_archive_work w
      WHERE customer_id = ${member.id}`;
    const repeat = await ownerApi.post(`/members/${member.id}/auto-archive/keep`).send({}).expect(200);
    expect(repeat.body).toEqual({ memberId: member.id, keptUntil });
    expect(await admin`SELECT to_jsonb(w) AS row FROM private.member_auto_archive_work w
      WHERE customer_id = ${member.id}`).toEqual(workAfterKeep);
    expect(await admin`SELECT 1 FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'member.auto_archive_kept'`).toHaveLength(1);

    const waiting = await runBatch();
    expect(waiting).toMatchObject({ archived: 0, noticed: 0, waiting: 1 });
    const waitingWork = await workRow(member.id);
    expect(waitingWork).toMatchObject({ kept_on: day, notice_revision: null });
    const [waitingFuture] = await admin<{ future: boolean }[]>`
      SELECT next_action_at > now() AS future FROM private.member_auto_archive_work WHERE customer_id = ${member.id}`;
    expect(waitingFuture?.future).toBe(true);
    expect(await archivedAt(member.id)).toBeNull();
    expect((await ownerApi.get('/members/auto-archive/upcoming').expect(200)).body).toMatchObject({ total: 0 });

    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    await ownerApi.post(`/members/${member.id}/auto-archive/keep`).send({}).expect(409, inactiveBody);
    await ownerApi.get('/members/auto-archive/upcoming').expect(200);
  });

  it('restarts six months after Réactiver and shows the archive event as no longer archived', async () => {
    await cleanArchiveQueue();
    const day = await casablancaToday();
    const gym = await createAutoGym();
    const member = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    await addCoverage(gym, member.id, '2025-01-10', '2025-07-10');
    await runBatch();
    await admin`UPDATE private.member_auto_archive_lease
      SET epoch_started_at = now() - interval '30 days' WHERE singleton`;
    await admin`UPDATE private.member_auto_archive_work
      SET notice_delivered_at = now() - interval '8 days 1 hour',
          next_action_at = now() - interval '1 minute'
      WHERE customer_id = ${member.id}`;
    await runBatch(1);
    expect(await archivedAt(member.id)).not.toBeNull();
    const ownerApi = memberApi(app, gym.owner, gym.org);
    const archivedList = await ownerApi.get(`/members/auto-archive/archived?date=${day}`).expect(200);
    expect((archivedList.body.items as Array<Record<string, unknown>>)[0]).toMatchObject({
      memberId: member.id, stillArchived: true,
    });

    await ownerApi.post(`/members/${member.id}/return`)
      .set('Idempotency-Key', randomUUID()).send({}).expect(200);
    expect(await archivedAt(member.id)).toBeNull();
    const returnedWork = await workRow(member.id);
    expect(returnedWork).toMatchObject({ notice_revision: null, notice_reason: null });
    expect(returnedWork?.next_action_at).not.toBeNull();
    expect((await ownerApi.get(`/members/auto-archive/archived?date=${day}`).expect(200)).body.items)
      .toContainEqual(expect.objectContaining({ memberId: member.id, stillArchived: false }));

    const restarted = await runBatch();
    expect(restarted).toMatchObject({ claimed: 1, archived: 0, noticed: 0 });
    expect(await archivedAt(member.id)).toBeNull();
    const waitingWork = await workRow(member.id);
    expect(waitingWork).toMatchObject({ notice_revision: null, notice_reason: null });
    const expectedNotifyOn = addCalendarDays(calendarAnniversary(day, 6), -8);
    const [nextDay] = await admin<{ day: string }[]>`
      SELECT (next_action_at AT TIME ZONE 'Africa/Casablanca')::date::text AS day
      FROM private.member_auto_archive_work WHERE customer_id = ${member.id}`;
    expect(nextDay?.day).toBe(expectedNotifyOn);
  });

  it('isolates two gyms, keeps archive role permissions narrow and uses two business statements per batch', async () => {
    await cleanArchiveQueue();
    const day = await casablancaToday();
    const gymA = await createAutoGym();
    const gymB = await createAutoGym();
    const memberA = await addAutoMember(gymA, '2025-01-10T12:00:00.000Z');
    const memberB = await addAutoMember(gymB, '2025-01-10T12:00:00.000Z');
    await addCoverage(gymA, memberA.id, '2025-01-10', '2025-07-10');
    await addCoverage(gymB, memberB.id, '2025-01-10', '2025-07-10');
    expect(await runBatch()).toMatchObject({ noticed: 2, archived: 0 });
    for (const [gym, member] of [[gymA, memberA], [gymB, memberB]] as const) {
      const notifications = await admin<{ event_key: string; message: string; link: string }[]>`
        SELECT event_key, message, link FROM app.staff_notifications
        WHERE organization_id = ${gym.org} ORDER BY event_key`;
      expect(notifications).toEqual([{
        event_key: `member_auto_archive.notice:${day}`,
        message: '1 membre sera bientôt archivé automatiquement. Vous pouvez le garder.',
        link: `/dashboard/members/auto-archive?organization=${gym.org}`,
      }]);
      expect((await workRow(member.id))?.notice_revision).not.toBeNull();
    }

    await admin`UPDATE private.member_auto_archive_lease
      SET epoch_started_at = now() - interval '30 days' WHERE singleton`;
    await admin`UPDATE private.member_auto_archive_work
      SET notice_delivered_at = now() - interval '8 days 1 hour',
          next_action_at = now() - interval '1 minute'
      WHERE organization_id IN (${gymA.org}, ${gymB.org})`;
    archiveStatements = 0;
    const archived = await runBatch();
    expect(archived).toMatchObject({ claimed: 2, archived: 2, noticed: 0 });
    expect(archiveStatements).toBe(2);

    const events = await admin<{ organization_id: string; customer_id: string }[]>`
      SELECT organization_id, customer_id FROM app.member_archive_events
      WHERE organization_id IN (${gymA.org}, ${gymB.org}) ORDER BY organization_id`;
    expect(events).toEqual(expect.arrayContaining([
      { organization_id: gymA.org, customer_id: memberA.id },
      { organization_id: gymB.org, customer_id: memberB.id },
    ]));
    expect(events).toHaveLength(2);
    expect((await memberApi(app, gymA.owner, gymA.org).get('/members/auto-archive/archived').expect(200)).body.items)
      .toEqual([expect.objectContaining({ memberId: memberA.id })]);
    expect((await memberApi(app, gymB.owner, gymB.org).get('/members/auto-archive/archived').expect(200)).body.items)
      .toEqual([expect.objectContaining({ memberId: memberB.id })]);

    for (const query of [
      'SELECT * FROM app.customers',
      'SELECT * FROM private.member_auto_archive_work',
      'SELECT * FROM private.member_auto_archive_digests',
      'SELECT * FROM private.trial_alerts',
      'SELECT * FROM private.approval_trials',
    ]) {
      await expect(archiveDb.unsafe(query)).rejects.toMatchObject({ code: '42501' });
    }
    expect(await archiveDb`SELECT count(*)::int AS count FROM private.member_auto_archive_lease`).toHaveLength(1);
    for (const query of [
      sql`SELECT private.deliver_trial_alerts()`,
      sql`SELECT private.claim_member_auto_archive_batch(1)`,
      sql`SELECT private.apply_member_auto_archive_batch('[]'::jsonb)`,
      sql`SELECT private.report_member_auto_archive_alert('failed')`,
    ]) {
      let failure: unknown;
      try {
        await harness.database.withIdentityWrite(atlasOwner, (tx) => tx.execute(query));
      } catch (error) {
        failure = error;
      }
      expectDatabaseCode(failure, '42501');
    }
  });

  it('rolls back a failed batch completely and reports a failed-run alert to platform admins', async () => {
    await cleanArchiveQueue();
    const day = await casablancaToday();
    const gym = await createAutoGym();
    const member = await addAutoMember(gym, '2025-01-10T12:00:00.000Z');
    await addCoverage(gym, member.id, '2025-01-10', '2025-07-10');
    const leaseBefore = await admin`SELECT to_jsonb(l) AS row FROM private.member_auto_archive_lease l WHERE singleton`;
    let failure: unknown;
    try {
      await archiveDb.begin(async (tx) => {
        await processArchiveBatchDetailed(tx, 25, () => {
          throw new Error('simulated batch failure');
        });
      });
    } catch (error) {
      failure = error;
    }
    expect(String(failure)).toContain('simulated batch failure');
    expect(await archivedAt(member.id)).toBeNull();
    expect(await admin`SELECT 1 FROM private.member_auto_archive_work WHERE organization_id = ${gym.org}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM app.member_archive_events WHERE organization_id = ${gym.org}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM app.staff_notifications WHERE organization_id = ${gym.org}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM private.member_auto_archive_digests WHERE organization_id = ${gym.org}`).toHaveLength(0);
    expect(await admin`SELECT to_jsonb(l) AS row FROM private.member_auto_archive_lease l WHERE singleton`).toEqual(leaseBefore);

    const [alert] = await archiveDb<{ added: number }[]>`
      SELECT private.report_member_auto_archive_alert('failed') AS added`;
    expect(alert?.added).toBeGreaterThanOrEqual(1);
    const notifications = await admin<{ message: string; link: string }[]>`
      SELECT message, link FROM private.platform_notifications
      WHERE auth_user_id = ${customerFixture.platformOnly}
        AND event_key = ${`member_auto_archive.failed:${day}`}`;
    expect(notifications).toEqual([{
      message: 'Le traitement automatique des archives a échoué. Une intervention est nécessaire.',
      link: '/admin/organizations',
    }]);
  });
});
