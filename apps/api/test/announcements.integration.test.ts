import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { AnnouncementManagementController } from '../src/announcements/announcement-management.controller.js';
import { announcementSummaryProjection } from '../src/announcements/announcement-summary.js';
import { AnnouncementsController } from '../src/announcements/announcements.module.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { loadSelectedWorkspace } from '../src/me/selected-workspace.js';
import { sql } from 'drizzle-orm';
import { customerFixture, expectDatabaseCode, id, startCustomerPostgres } from './support/customer-postgres-harness.js';
import { applyCustomerMigrations } from './support/isolated-customer-db.js';

const ownerResponse = { on: () => ownerResponse, off: () => ownerResponse, destroyed: false, writableEnded: false } as unknown as Response;
const ownerRequest = (path: string) => ({ originalUrl: `/announcements/${path}` }) as Request;

it('isolates active announcements through the restricted login and live customer scope', async () => {
  const { atlas, rif, atlasOwner: owner, atlasManager: manager, revokedManager: revoked,
    platformOnly: platformAdmin, suspendedOwner, suspendedOrg } = customerFixture;
  const { admin, database, close } = await startCustomerPostgres();
  onTestFinished(close);
  await admin`INSERT INTO app.announcements(organization_id, created_by, title, body, published_at, withdrawn_at)
    VALUES (${atlas},${id(32)},'First','A',now() - interval '1 hour',NULL),
      (${atlas},${id(32)},'Second','B',now(),NULL),
      (${atlas},${id(32)},'Removed','C',now(),now()),
      (${atlas},${id(32)},'Later','D',now() + interval '1 day',NULL),
      (${rif},${id(31)},'Private','E',now(),NULL)`;
  const controller = new AnnouncementsController(new CredentialGateService(database));
  for (const identity of [owner, manager]) {
    const feed = await controller.list({ id: identity }, atlas);
    expect(feed.total).toBe(2);
    expect(feed.items.map(item => item.title)).toEqual(['Second', 'First']);
    expect(await controller.count({ id: identity }, atlas)).toEqual({ total: 2, unread: 2, unreadNotifications: 0, importantAnnouncement: null });
  }
  await expect(controller.list({ id: manager }, rif)).rejects.toThrow();
  await expect(controller.count({ id: manager }, rif)).rejects.toThrow();
  expect(await controller.list({ id: suspendedOwner }, suspendedOrg)).toMatchObject({
    total: 0, unread: 0, importantAnnouncement: null, items: [],
  });
  expect(await controller.count({ id: suspendedOwner }, suspendedOrg)).toEqual({
    total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null,
  });
  for (const identity of [revoked, platformAdmin]) {
    const rows = await database.withIdentity(identity, tx => tx.execute(sql`SELECT id FROM app.announcements`));
    expect(rows).toHaveLength(0);
  }
  const rows = await database.withIdentity(manager, tx => tx.execute(sql`SELECT title FROM app.announcements`));
  expect(rows).toHaveLength(2);
});

it('publishes and withdraws once under the owner identity with atomic audit', async () => {
  const { atlas, rif, atlasOwner, atlasManager } = customerFixture;
  const { admin, database, runtimeDatabases, close } = await startCustomerPostgres({ runtimeConnections: 2 });
  onTestFinished(close);
  const second = runtimeDatabases[1];
  if (!second) throw new Error('Missing second runtime connection');
  const concurrent = new AnnouncementManagementController(second, new CredentialGateService(second), new AdminAuditService());
  await admin`UPDATE app.site_assignments SET site_id = ${customerFixture.atlasTwo} WHERE id = ${id(42)}`;
  const owner = { id: atlasOwner };
  const manager = { id: atlasManager };
  const gate = new CredentialGateService(database);
  const audit = new AdminAuditService();
  const management = new AnnouncementManagementController(database, gate, audit);
  const feed = new AnnouncementsController(gate);
  const staffFeed = new AnnouncementsController(gate, new RbacRolloutState(['members.read']));
  const input = { title: 'Test', body: 'Message', priority: 'important' };
  const publish = () => management.publish(owner, atlas, input, id(90));
  await expect(management.publish(manager, atlas, input, id(91))).rejects.toMatchObject({ status: 403 });
  await expect(management.publish(owner, rif, input, id(92))).rejects.toMatchObject({ status: 403 });
  await expect(management.publish(owner, atlas, { ...input, title: ' ' }, id(93))).rejects.toMatchObject({ status: 400 });
  vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('Audit failed'));
  await expect(publish()).rejects.toThrow('Audit failed');
  expect((await feed.list(manager, atlas)).total).toBe(0);
  const denied = await database.withIdentityWrite(atlasManager, tx =>
    tx.execute(sql`INSERT INTO app.announcements(organization_id, created_by, title, body, publication_key)
      VALUES (${atlas}, ${id(33)}, 'Denied', 'Private', ${id(94)})`)).catch((error: unknown) => error);
  expectDatabaseCode(denied, '42501');
  const desk = { id: id(100) };
  await admin`INSERT INTO auth.users (id) VALUES (${desk.id})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name) VALUES (${id(101)}, ${atlas}, 'Desk')`;
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, custom_role_id)
    VALUES (${id(102)}, ${atlas}, ${desk.id}, ${id(101)})`;
  await expect(management.publish(desk, atlas, input, id(103))).rejects.toMatchObject({ status: 403 });
  expectDatabaseCode(await database.withIdentityWrite(desk.id, tx =>
    tx.execute(sql`INSERT INTO app.announcements(organization_id, created_by, title, body, publication_key)
      VALUES (${atlas}, ${id(102)}, 'Denied', 'Private', ${id(104)})`)).catch((error: unknown) => error), '42501');
  const [result, replay] = await Promise.all([publish(), concurrent.publish(owner, atlas, input, id(90))]);
  expect(replay).toEqual(result);
  expect((await feed.list(manager, atlas)).total).toBe(1);
  expect(await feed.count(manager, atlas)).toMatchObject({ total: 1, importantAnnouncement: { ...input, id: result.id } });
  await expect(management.publish(owner, atlas, { ...input, priority: 'normal' }, id(90))).rejects.toMatchObject({ status: 409 });
  await expect(management.publish(owner, atlas, { ...input, priority: 'urgent' }, id(97))).rejects.toMatchObject({ status: 400 });
  expect((await feed.list({ id: customerFixture.dualUser }, atlas)).items).toMatchObject([{ id: result.id }]);
  expect(await database.withIdentityWrite(atlasManager, tx =>
    tx.execute(sql`UPDATE app.announcements SET withdrawn_at = now() WHERE id = ${result.id} RETURNING id`)))
    .toHaveLength(0);
  expect((await staffFeed.list(desk, atlas)).items).toMatchObject([{ id: result.id }]);
  expect(await database.withIdentityWrite(desk.id, tx =>
    tx.execute(sql`UPDATE app.announcements SET withdrawn_at = now() WHERE id = ${result.id} RETURNING id`)))
    .toHaveLength(0);
  await expect(management.withdraw(desk, atlas, result.id, { confirm: true })).rejects.toMatchObject({ status: 403 });
  const request = { originalUrl: '/announcements/history' } as Request;
  const response = { on: () => response, off: () => response, destroyed: false, writableEnded: false } as unknown as Response;
  await expect(management.history(desk, atlas, request, response)).rejects.toMatchObject({ status: 403 });
  await expect(management.withdraw(owner, atlas, result.id, { confirm: false })).rejects.toMatchObject({ status: 400 });
  expect(await publish()).toEqual(result);
  await expect(management.publish(owner, atlas, { ...input, body: 'Other' }, id(90))).rejects.toMatchObject({ status: 409 });
  expect((await feed.list(manager, atlas)).items).toMatchObject([{ ...input, id: result.id }]);
  await expect(management.withdraw(manager, atlas, result.id, { confirm: true })).rejects.toMatchObject({ status: 403 });
  await expect(management.withdraw(owner, rif, result.id, { confirm: true })).rejects.toMatchObject({ status: 403 });
  await management.withdraw(owner, atlas, result.id, { confirm: true });
  await management.withdraw(owner, atlas, result.id, { confirm: true });
  expect((await feed.list(manager, atlas)).total).toBe(0);
  expect(await feed.count(manager, atlas)).toEqual({ total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null });
  expect(await database.withIdentity(desk.id, tx => tx.execute(sql`SELECT id FROM app.announcements`))).toHaveLength(0);
  expect(await publish()).toEqual(result);
  expect(await database.withIdentity(atlasManager, tx =>
    tx.execute(sql`SELECT id FROM app.announcements WHERE id = ${result.id}`))).toHaveLength(0);
  expect(await admin`SELECT withdrawn_at FROM app.announcements WHERE id = ${result.id}`)
    .toMatchObject([{ withdrawn_at: expect.any(Date) }]);
  expect(await admin`SELECT event_type FROM private.audit_events WHERE resource_id = ${result.id} ORDER BY event_type`)
    .toMatchObject([{ event_type: 'announcement.published' }, { event_type: 'announcement.withdrawn' }]);
});

it('limits targeted publications to current assignments and excludes expired rows from both reads', async () => {
  const { atlas, atlasOwner, atlasManager, atlasOne, atlasTwo, rifOnly, dualUser } = customerFixture;
  const { admin, database, close } = await startCustomerPostgres();
  onTestFinished(close);
  const owner = { id: atlasOwner };
  const manager = { id: atlasManager };
  const gate = new CredentialGateService(database);
  const management = new AnnouncementManagementController(database, gate, new AdminAuditService());
  const feed = new AnnouncementsController(gate);
  const publish = (siteIds: string[], expiresAt: string | null = null) =>
    management.publish(owner, atlas, { title: 'Sites', body: 'Private', priority: 'important', siteIds, expiresAt }, id(94));
  for (const ids of [[], [atlasOne, rifOnly], [atlasOne, atlasOne]]) {
    await expect(publish(ids)).rejects.toMatchObject({ status: 400 });
  }
  await expect(publish([atlasOne], '2000-01-01T00:00:00.000Z')).rejects.toMatchObject({ status: 400 });
  const expiry = '2099-01-01T00:00:00.000Z';
  const result = await publish([atlasTwo], expiry);
  expect(await publish([atlasTwo], expiry)).toEqual(result);
  await expect(publish([atlasOne], expiry)).rejects.toMatchObject({ status: 409 });
  await expect(publish([atlasTwo])).rejects.toMatchObject({ status: 409 });
  expect((await feed.list(owner, atlas)).total).toBe(1);
  expect((await feed.list(manager, atlas)).total).toBe(0);
  const direct = (identity: string) => database.withIdentity(identity, tx =>
    tx.execute(sql`SELECT id FROM app.announcements WHERE id = ${result.id}`));
  expect((await feed.count(manager, atlas)).importantAnnouncement).toBeNull();
  expect(await direct(dualUser)).toHaveLength(0);
  const otherOwner = id(96);
  await admin`INSERT INTO auth.users (id) VALUES (${otherOwner})`;
  await admin`INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
    VALUES (${customerFixture.rif}, ${otherOwner}, 'owner')`;
  expect(await direct(otherOwner)).toHaveLength(0);
  await expect(feed.list({ id: otherOwner }, atlas)).rejects.toMatchObject({ status: 403 });
  expect((await feed.list({ id: otherOwner }, customerFixture.rif)).total).toBe(0);
  await admin`INSERT INTO app.site_assignments(organization_id, staff_membership_id, site_id)
    VALUES (${atlas}, ${id(33)}, ${atlasTwo})`;
  expect((await feed.list(manager, atlas)).total).toBe(1);
  const multi = { priority: 'important', title: 'Both', body: 'Both', siteIds: [atlasTwo, atlasOne] };
  const both = await management.publish(owner, atlas, multi, id(95));
  expect(await management.publish(owner, atlas, { ...multi, siteIds: [atlasOne, atlasTwo] }, id(95))).toEqual(both);
  expect((await feed.list(manager, atlas)).total).toBe(2);
  expect((await feed.list(manager, atlas)).importantAnnouncement).toMatchObject({ id: both.id });
  await management.withdraw(owner, atlas, both.id, { confirm: true });
  expect((await feed.count(manager, atlas)).importantAnnouncement).toMatchObject({ id: result.id });
  await admin`UPDATE app.site_assignments SET revoked_at = now() WHERE site_id = ${atlasTwo}`;
  expect(await direct(atlasManager)).toHaveLength(0);
  expect(await feed.count(manager, atlas)).toEqual({ total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null });
  await admin`UPDATE app.announcements SET expires_at = now()
    WHERE id = ${result.id}`;
  expect(await feed.count(owner, atlas)).toEqual({ total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null });
  expect((await feed.list(owner, atlas)).items).toEqual([]);
  expect(await direct(atlasOwner)).toHaveLength(1);
  const older = await management.publish(owner, atlas, { title: 'Notice', body: 'Old', priority: 'important' }, id(98));
  await admin`INSERT INTO app.announcements(organization_id, created_by, title, body)
    SELECT ${atlas}, ${id(32)}, 'Normal', 'Recent' FROM generate_series(1, 21)`;
  const page = await feed.list(manager, atlas);
  expect(page.items).toHaveLength(20);
  expect(page.items.every(item => item.priority === 'normal')).toBe(true);
  expect(page.importantAnnouncement).toMatchObject({ id: older.id });
  expect(await feed.count(manager, atlas)).toMatchObject({ total: 22, unread: 22, importantAnnouncement: { id: older.id } });
});

it('projects the same bell summary in the selected workspace as the count route', async () => {
  const { atlas, rif, atlasOwner, atlasManager, atlasOne, atlasTwo, rifOnly, suspendedOwner, suspendedOrg } = customerFixture;
  const { admin, database, close } = await startCustomerPostgres();
  onTestFinished(close);
  const gate = new CredentialGateService(database);
  const management = new AnnouncementManagementController(database, gate, new AdminAuditService());
  const feed = new AnnouncementsController(gate);
  const staffFeed = new AnnouncementsController(gate, new RbacRolloutState(['members.read']));
  const owner = { id: atlasOwner };
  const manager = { id: atlasManager };
  await management.publish(owner, atlas, { title: 'All', body: 'Everyone', priority: 'normal' }, id(120));
  const targeted = await management.publish(owner, atlas,
    { title: 'Two', body: 'Site two', priority: 'important', siteIds: [atlasTwo], expiresAt: '2099-01-01T00:00:00.000Z' }, id(121));
  const workspace = (identity: string, organization: string, rollout = RbacRolloutState.disabled()) => database.withIdentity(identity, async (tx) => {
    const loaded = await loadSelectedWorkspace(tx, { id: identity }, organization, rollout);
    return loaded?.announcementSummary ?? null;
  });
  const ownerSummary = await workspace(atlasOwner, atlas);
  const ownerCount = await feed.count(owner, atlas);
  expect({ ...ownerSummary, refreshAfterMs: undefined }).toEqual({ ...ownerCount, refreshAfterMs: undefined });
  expect(Math.abs((ownerSummary?.refreshAfterMs ?? 0) - (ownerCount.refreshAfterMs ?? 0))).toBeLessThan(5_000);
  expect(ownerSummary).toMatchObject({ total: 2, importantAnnouncement: { id: targeted.id }, refreshAfterMs: expect.any(Number) });
  const managerSummary = await workspace(atlasManager, atlas);
  expect(managerSummary).toEqual(await feed.count(manager, atlas));
  expect(managerSummary).toEqual({ total: 1, unread: 1, unreadNotifications: 0, importantAnnouncement: null });
  await admin`INSERT INTO app.site_assignments(organization_id, staff_membership_id, site_id)
    VALUES (${atlas}, ${id(33)}, ${atlasTwo})`;
  const updatedManagerSummary = await workspace(atlasManager, atlas);
  const updatedManagerCount = await feed.count(manager, atlas);
  expect({ ...updatedManagerSummary, refreshAfterMs: undefined }).toEqual({ ...updatedManagerCount, refreshAfterMs: undefined });
  expect(Math.abs((updatedManagerSummary?.refreshAfterMs ?? 0) - (updatedManagerCount.refreshAfterMs ?? 0))).toBeLessThan(5_000);
  expect(updatedManagerSummary).toMatchObject({ total: 2, importantAnnouncement: { id: targeted.id } });
  const customUser = id(122);
  await admin`INSERT INTO auth.users (id) VALUES (${customUser})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name) VALUES (${id(123)}, ${atlas}, 'Desk')`;
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id)
    VALUES (${id(124)}, ${atlas}, ${customUser}, NULL, ${id(123)})`;
  await admin`INSERT INTO app.site_assignments(organization_id, staff_membership_id, site_id)
    VALUES (${atlas}, ${id(124)}, ${atlasOne})`;
  await expect(feed.count({ id: customUser }, atlas)).rejects.toMatchObject({ status: 403 });
  await expect(feed.list({ id: customUser }, atlas)).rejects.toMatchObject({ status: 403 });
  const customCount = await staffFeed.count({ id: customUser }, atlas);
  expect(customCount).toEqual({ total: 1, unread: 1, unreadNotifications: 0, importantAnnouncement: null });
  expect((await staffFeed.list({ id: customUser }, atlas)).items.map(item => item.title)).toEqual(['All']);
  expect(await workspace(customUser, atlas, new RbacRolloutState(['members.read']))).toEqual(customCount);
  const customRows = await database.withIdentity(customUser, (tx) => tx.execute(sql`
    SELECT ${announcementSummaryProjection(customUser, atlas)} AS summary`));
  expect(customRows[0]?.['summary']).toMatchObject({ total: 1, unread: 1, importantAnnouncement: null });
  const mine = await management.publish(owner, atlas,
    { title: 'One', body: 'Site one', priority: 'important', siteIds: [atlasOne] }, id(125));
  const ownSite = await staffFeed.count({ id: customUser }, atlas);
  expect(ownSite).toMatchObject({ total: 2, importantAnnouncement: { id: mine.id } });
  expect((await staffFeed.list({ id: customUser }, atlas)).items.map(item => item.title)).toEqual(['One', 'All']);
  expect(await workspace(customUser, atlas, new RbacRolloutState(['members.read']))).toEqual(ownSite);
  const readable = async (identity: string) => (await database.withIdentity(identity, (tx) =>
    tx.execute(sql`SELECT title FROM app.announcements ORDER BY title`))).map(row => row['title']);
  expect(await readable(customUser)).toEqual(['All', 'One']);
  await admin`UPDATE app.site_assignments SET revoked_at = now() WHERE staff_membership_id = ${id(124)}`;
  expect(await readable(customUser)).toEqual(['All']);
  expect(await staffFeed.count({ id: customUser }, atlas)).toEqual({ total: 1, unread: 1, unreadNotifications: 0, importantAnnouncement: null });
  expect((await staffFeed.list({ id: customUser }, atlas)).items.map(item => item.title)).toEqual(['All']);
  await expect(staffFeed.count({ id: customUser }, rif)).rejects.toMatchObject({ status: 403 });
  const otherGymUser = id(126);
  await admin`INSERT INTO auth.users (id) VALUES (${otherGymUser})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name) VALUES (${id(127)}, ${rif}, 'Desk')`;
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, custom_role_id)
    VALUES (${id(128)}, ${rif}, ${otherGymUser}, ${id(127)})`;
  await admin`INSERT INTO app.site_assignments(organization_id, staff_membership_id, site_id)
    VALUES (${rif}, ${id(128)}, ${rifOnly})`;
  expect(await readable(otherGymUser)).toEqual([]);
  await expect(staffFeed.count({ id: otherGymUser }, atlas)).rejects.toMatchObject({ status: 403 });
  await expect(staffFeed.list({ id: otherGymUser }, atlas)).rejects.toMatchObject({ status: 403 });
  await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${id(124)}`;
  expect(await readable(customUser)).toEqual([]);
  await expect(staffFeed.list({ id: customUser }, atlas)).rejects.toMatchObject({ status: 403 });
  expect(await feed.count({ id: suspendedOwner }, suspendedOrg)).toEqual({
    total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null,
  });
  expect(await workspace(suspendedOwner, suspendedOrg)).toEqual({
    total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null,
  });
  await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${id(33)}`;
  const revokedRows = await database.withIdentity(atlasManager, (tx) => tx.execute(sql`
    SELECT ${announcementSummaryProjection(atlasManager, atlas)} AS summary`));
  expect(revokedRows[0]?.['summary']).toBeNull();
});

it('delivers role and people announcements to the chosen staff only, with one rule for every reader', async () => {
  const { atlas, rif, atlasOwner, atlasManager, dualUser, zeroSiteManager, revokedManager, atlasOne, atlasTwo, rifOnly } = customerFixture;
  const { admin, database, close } = await startCustomerPostgres();
  onTestFinished(close);
  const gate = new CredentialGateService(database);
  const management = new AnnouncementManagementController(database, gate, new AdminAuditService());
  const feed = new AnnouncementsController(gate, new RbacRolloutState(['members.read']));
  const owner = { id: atlasOwner };
  const [desk, coach] = [id(200), id(201)];
  const [deskRole, coachRole, rifRole] = [id(210), id(211), id(212)];
  const [deskStaff, coachStaff, managerStaff, revokedStaff] = [id(220), id(221), id(33), id(35)];
  await admin`INSERT INTO auth.users (id) VALUES (${desk}), (${coach})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name) VALUES
    (${deskRole}, ${atlas}, 'Desk'), (${coachRole}, ${atlas}, 'Coach'), (${rifRole}, ${rif}, 'Desk')`;
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, custom_role_id, display_name, contact_email) VALUES
    (${deskStaff}, ${atlas}, ${desk}, ${deskRole}, 'Amina', 'amina.desk@example.test'),
    (${coachStaff}, ${atlas}, ${coach}, ${coachRole}, 'Amina', 'amina.coach@example.test')`;
  await admin`INSERT INTO app.site_assignments(organization_id, staff_membership_id, site_id)
    VALUES (${atlas}, ${coachStaff}, ${atlasOne})`;
  const response = { on: () => response, off: () => response, destroyed: false, writableEnded: false } as unknown as Response;
  const recipients = (query: string, user = atlasOwner, organization = atlas) =>
    management.recipients({ id: user }, organization, { originalUrl: `/announcements/recipients?${query}` } as Request, response);
  const publish = (audience: unknown, key: string, extra: Record<string, unknown> = {}) =>
    management.publish(owner, atlas, { title: 'Chosen', body: 'Private', audience, ...extra }, key);
  const readers = { owner: atlasOwner, manager: atlasManager, dualUser, zeroSiteManager, desk, coach };
  const reached = async (announcementId: string) => {
    const names: string[] = [];
    for (const [name, identity] of Object.entries(readers)) {
      const page = await feed.list({ id: identity }, atlas);
      const count = await feed.count({ id: identity }, atlas);
      const [projected] = await database.withIdentity(identity, (tx) => tx.execute<{ summary: { total: number } }>(sql`
        SELECT ${announcementSummaryProjection(identity, atlas)} AS summary`));
      expect(count.total).toBe(page.total);
      expect(projected?.summary.total).toBe(page.total);
      const direct = await database.withIdentity(identity, (tx) =>
        tx.execute(sql`SELECT id FROM app.announcements WHERE id = ${announcementId}`));
      const listed = page.items.some((item) => item.id === announcementId);
      expect(direct).toHaveLength(listed ? 1 : 0);
      if (listed) names.push(name);
    }
    return names;
  };

  for (const [query, total] of [
    ['kind=everyone', 5], [`kind=sites&ids=${atlasOne}`, 3], [`kind=sites&ids=${atlasTwo}`, 0],
    [`kind=roles&ids=${deskRole}`, 1], [`kind=roles&ids=${deskRole},${coachRole}`, 2],
    [`kind=people&ids=${managerStaff},${revokedStaff}`, 1], [`kind=people&ids=${revokedStaff}`, 0],
  ] as const) {
    expect(await recipients(query), query).toEqual({ recipients: total });
  }
  const tooMany = Array.from({ length: 101 }, (_, index) => id(3000 + index)).join(',');
  for (const query of ['', 'kind=all', 'kind=roles', 'kind=roles&ids=', `kind=everyone&ids=${deskRole}`,
    `kind=roles&ids=${deskRole},${deskRole}`, `kind=roles&ids=${rifRole}`, `kind=roles&ids=${deskRole},${rifRole}`,
    `kind=sites&ids=${rifOnly}`, `kind=people&ids=${id(31)}`, `kind=people&ids=${id(32)}`, `kind=people&ids=${deskRole}`,
    `kind=people&ids=${tooMany}`, `kind=roles&ids=${deskRole}&extra=1`]) {
    await expect(recipients(query), query).rejects.toMatchObject({ status: 400 });
  }
  for (const [user, organization] of [[atlasManager, atlas], [desk, atlas], [revokedManager, atlas], [atlasOwner, rif]] as const) {
    for (const query of [`kind=roles&ids=${deskRole}`, `kind=roles&ids=${rifRole}`]) {
      await expect(recipients(query, user, organization)).rejects.toMatchObject({ status: 403 });
    }
  }

  for (const audience of [{ kind: 'roles', ids: [] }, { kind: 'roles' }, { kind: 'everyone', ids: [deskRole] }, { kind: 'team' },
    { kind: 'roles', ids: [deskRole, rifRole] }, { kind: 'people', ids: [managerStaff, id(31)] }, { kind: 'people', ids: [id(32)] },
    { kind: 'people', ids: [revokedStaff] }, { kind: 'roles', ids: [deskRole], extra: true }, null]) {
    await expect(publish(audience, id(230)), JSON.stringify(audience)).rejects.toMatchObject({ status: 400 });
  }
  await expect(publish({ kind: 'roles', ids: [deskRole] }, id(230), { siteIds: null })).rejects.toMatchObject({ status: 400 });
  await expect(management.publish({ id: desk }, atlas,
    { title: 'Chosen', body: 'Private', audience: { kind: 'roles', ids: [deskRole] } }, id(230))).rejects.toMatchObject({ status: 403 });
  expect(await admin`SELECT id FROM app.announcements`).toHaveLength(0);

  const roles = await publish({ kind: 'roles', ids: [deskRole] }, id(231));
  expect(await publish({ kind: 'roles', ids: [deskRole] }, id(231))).toEqual(roles);
  for (const audience of [{ kind: 'roles', ids: [coachRole] }, { kind: 'roles', ids: [deskRole, coachRole] },
    { kind: 'people', ids: [deskStaff] }, { kind: 'everyone' }]) {
    await expect(publish(audience, id(231))).rejects.toMatchObject({ status: 409 });
  }
  expect(await reached(roles.id)).toEqual(['owner', 'desk']);
  await admin`UPDATE app.staff_memberships SET custom_role_id = ${deskRole} WHERE id = ${coachStaff}`;
  expect(await reached(roles.id)).toEqual(['owner', 'desk', 'coach']);
  await admin`UPDATE app.staff_memberships SET custom_role_id = ${coachRole} WHERE id IN (${coachStaff}, ${deskStaff})`;
  expect(await reached(roles.id)).toEqual(['owner']);
  await admin`UPDATE app.staff_memberships SET custom_role_id = ${deskRole} WHERE id = ${deskStaff}`;

  const people = await publish({ kind: 'people', ids: [managerStaff, deskStaff, coachStaff, revokedStaff] }, id(232));
  expect(await publish({ kind: 'people', ids: [revokedStaff, coachStaff, deskStaff, managerStaff] }, id(232))).toEqual(people);
  expect(await reached(people.id)).toEqual(['owner', 'manager', 'desk', 'coach']);
  const targets = (identity: string) => database.withIdentity(identity, (tx) => tx.execute(sql`
    SELECT role_id AS id FROM app.announcement_roles UNION ALL SELECT staff_membership_id FROM app.announcement_people`));
  expect((await targets(desk)).map((row) => row['id'])).toEqual([deskRole, deskStaff]);
  expect((await targets(coach)).map((row) => row['id'])).toEqual([coachStaff]);
  expect(await targets(zeroSiteManager)).toEqual([]);
  expect(await targets(revokedManager)).toEqual([]);

  const refused = async (identity: string, statement: ReturnType<typeof sql>, code: string) => expectDatabaseCode(
    await database.withIdentityWrite(identity, (tx) => tx.execute(statement)).catch((error: unknown) => error), code);
  await refused(desk, sql`INSERT INTO app.announcement_people(organization_id, announcement_id, staff_membership_id)
    VALUES (${atlas}, ${people.id}, ${id(34)})`, '42501');
  await refused(desk, sql`INSERT INTO app.announcement_roles(organization_id, announcement_id, role_id)
    VALUES (${atlas}, ${roles.id}, ${coachRole})`, '42501');
  await refused(atlasOwner, sql`INSERT INTO app.announcement_people(organization_id, announcement_id, staff_membership_id)
    VALUES (${atlas}, ${people.id}, ${id(34)})`, '23503');
  await refused(atlasOwner, sql`INSERT INTO app.announcement_roles(organization_id, announcement_id, role_id)
    VALUES (${atlas}, ${roles.id}, ${coachRole})`, '23503');

  const everyone = await publish({ kind: 'everyone' }, id(233));
  const site = await publish({ kind: 'sites', ids: [atlasOne] }, id(234));
  expect(await management.publish(owner, atlas, { title: 'Chosen', body: 'Private', siteIds: [atlasOne] }, id(234))).toEqual(site);
  expect(await management.publish(owner, atlas, { title: 'Chosen', body: 'Private' }, id(233))).toEqual(everyone);
  expect(await reached(site.id)).toEqual(['owner', 'manager', 'dualUser', 'coach']);
  expect(await reached(everyone.id)).toEqual(Object.keys(readers));

  await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${coachStaff}`;
  await expect(feed.list({ id: coach }, atlas)).rejects.toMatchObject({ status: 403 });
  expect(await database.withIdentity(coach, (tx) => tx.execute(sql`SELECT id FROM app.announcements`))).toHaveLength(0);
  const history = await management.history(owner, atlas, { originalUrl: '/announcements/history' } as Request, response);
  const audiences = Object.fromEntries(history.items.map(({ id: announcementId, siteIds, audience }) => [announcementId, { siteIds, audience }]));
  expect(audiences[everyone.id]).toEqual({ siteIds: null, audience: { kind: 'everyone', targets: [] } });
  expect(audiences[site.id]).toEqual({ siteIds: [atlasOne], audience: { kind: 'sites', targets: [{ id: atlasOne, name: 'Atlas One' }] } });
  expect(audiences[roles.id]).toEqual({ siteIds: null, audience: { kind: 'roles', targets: [{ id: deskRole, name: 'Desk' }] } });
  expect(audiences[people.id]?.siteIds).toBeNull();
  expect(audiences[people.id]?.audience.kind).toBe('people');
  expect(audiences[people.id]?.audience.targets).toHaveLength(4);
  expect(audiences[people.id]?.audience.targets).toEqual(expect.arrayContaining([
    { id: deskStaff, name: 'Amina', email: 'amina.desk@example.test' },
    { id: coachStaff, name: 'Amina', email: 'amina.coach@example.test' },
    { id: managerStaff, name: null, email: null }, { id: revokedStaff, name: null, email: null },
  ]));

  await management.withdraw(owner, atlas, people.id, { confirm: true });
  expect((await feed.list({ id: desk }, atlas)).items.map((item) => item.id).sort()).toEqual([roles.id, everyone.id].sort());
});

it('records one first reading per person and shows the owner who has not read', async () => {
  const { atlas, rif, atlasOwner, atlasManager, dualUser, zeroSiteManager, revokedManager, atlasOne } = customerFixture;
  const { admin, database, runtimeDatabases, close } = await startCustomerPostgres({ runtimeConnections: 2 });
  onTestFinished(close);
  const second = runtimeDatabases[1];
  if (!second) throw new Error('Missing second runtime connection');
  const gate = new CredentialGateService(database);
  const rollout = new RbacRolloutState(['members.read']);
  const management = new AnnouncementManagementController(database, gate, new AdminAuditService());
  const feed = new AnnouncementsController(gate, rollout);
  const otherDevice = new AnnouncementsController(new CredentialGateService(second), rollout);
  const owner = { id: atlasOwner };
  const manager = { id: atlasManager };
  const publish = (audience: unknown, key: string, extra: Record<string, unknown> = {}) =>
    management.publish(owner, atlas, { title: 'Fermeture', body: 'À 20 h', audience, ...extra }, key);
  const markRead = (user: string, announcementId: string, organization = atlas) =>
    feed.markRead({ id: user }, organization, announcementId, { read: true });
  const readings = async () => Object.fromEntries((await management.history(owner, atlas, ownerRequest('history'), ownerResponse))
    .items.map((item) => [item.id, item.readings]));
  const readers = (announcementId: string, query = '', user = atlasOwner, organization = atlas) =>
    management.readers({ id: user }, organization, announcementId, ownerRequest(`${announcementId}/readers${query}`), ownerResponse);
  const unread = async (user: string, organization = atlas) => (await feed.count({ id: user }, organization)).unread;
  const stored = async () => [...await admin<{ staff: string; read_at: Date }[]>`
    SELECT staff_membership_id AS staff, read_at FROM app.announcement_reads ORDER BY read_at`];
  await admin`UPDATE app.staff_memberships SET display_name = 'Karim', contact_email = 'karim@example.test' WHERE id = ${id(34)}`;

  const everyone = await publish({ kind: 'everyone' }, id(300), { priority: 'important' });
  expect(await readings()).toEqual({ [everyone.id]: { recipients: 3, read: 0 } });
  for (let opening = 0; opening < 2; opening += 1) {
    const page = await feed.list(manager, atlas);
    expect(page).toMatchObject({ total: 1, unread: 1, importantAnnouncement: { id: everyone.id, read: false } });
    expect(page.items.map((item) => item.read)).toEqual([false]);
  }
  expect(await stored(), 'opening the bell records nothing').toHaveLength(0);

  for (const body of [undefined, null, {}, { read: false }, { read: true, staffMembershipId: id(34) }]) {
    await expect(feed.markRead(manager, atlas, everyone.id, body)).rejects.toMatchObject({ status: 400 });
  }
  await expect(markRead(atlasManager, 'not-a-uuid')).rejects.toMatchObject({ status: 400 });
  await expect(markRead(atlasManager, id(999))).rejects.toMatchObject({ status: 404 });
  await expect(markRead(atlasManager, everyone.id, rif)).rejects.toMatchObject({ status: 403 });
  await expect(markRead(revokedManager, everyone.id)).rejects.toMatchObject({ status: 403 });
  await expect(markRead(dualUser, everyone.id, rif)).rejects.toMatchObject({ status: 404 });
  expect(await stored()).toHaveLength(0);

  expect(await Promise.all([
    markRead(atlasManager, everyone.id), otherDevice.markRead(manager, atlas, everyone.id, { read: true }),
  ])).toEqual([{ id: everyone.id }, { id: everyone.id }]);
  const [first] = await stored();
  expect(await markRead(atlasManager, everyone.id)).toEqual({ id: everyone.id });
  expect(await stored(), 'the first time is kept').toEqual([first]);
  expect(await otherDevice.count(manager, atlas)).toMatchObject({ total: 1, unread: 0, importantAnnouncement: { read: true } });
  expect((await otherDevice.list(manager, atlas)).items.map((item) => item.read)).toEqual([true]);
  const workspace = await database.withIdentity(atlasManager, (tx) => loadSelectedWorkspace(tx, manager, atlas, rollout));
  expect(workspace?.announcementSummary).toEqual(await feed.count(manager, atlas));
  expect([await unread(zeroSiteManager), await unread(dualUser)], 'another person keeps their own state').toEqual([1, 1]);

  const [elsewhere] = await admin<{ id: string }[]>`INSERT INTO app.announcements(organization_id, created_by, title, body)
    VALUES (${rif}, ${id(31)}, 'Rif', 'Autre salle') RETURNING id`;
  if (!elsewhere) throw new Error('Missing announcement of the other gym');
  await markRead(dualUser, everyone.id);
  expect([await unread(dualUser), await unread(dualUser, rif)], 'two gyms keep separate states').toEqual([0, 1]);
  await expect(markRead(dualUser, elsewhere.id)).rejects.toMatchObject({ status: 404 });

  await markRead(atlasOwner, everyone.id);
  expect(await unread(atlasOwner)).toBe(0);
  expect((await readings())[everyone.id], 'the owner is not counted').toEqual({ recipients: 3, read: 2 });
  const page = await readers(everyone.id);
  expect(page).toMatchObject({ limit: 25, offset: 0, hasMore: false });
  expect(page.items).toEqual([
    { id: id(34), name: 'Karim', email: 'karim@example.test', readAt: null },
    { id: id(33), name: null, email: null, readAt: first?.read_at.toISOString() },
    { id: id(30), name: null, email: null, readAt: expect.any(String) },
  ]);
  expect(await readers(everyone.id, '?limit=1')).toMatchObject({ items: [{ id: id(34) }], hasMore: true });
  expect((await readers(everyone.id, '?limit=2&offset=1')).items.map((item) => item.id)).toEqual([id(33), id(30)]);
  await expect(readers(everyone.id, '?staff=1')).rejects.toMatchObject({ status: 400 });
  await expect(readers(id(999))).rejects.toMatchObject({ status: 404 });
  await expect(readers(elsewhere.id)).rejects.toMatchObject({ status: 404 });
  for (const [user, organization] of [[atlasManager, atlas], [dualUser, atlas], [dualUser, rif], [revokedManager, atlas], [atlasOwner, rif]] as const) {
    await expect(readers(everyone.id, '', user, organization)).rejects.toMatchObject({ status: 403 });
  }

  const site = await publish({ kind: 'sites', ids: [atlasOne] }, id(301));
  const person = await publish({ kind: 'people', ids: [id(30)] }, id(302));
  await expect(markRead(atlasManager, person.id)).rejects.toMatchObject({ status: 404 });
  await markRead(atlasManager, site.id);
  expect(await readings()).toMatchObject({ [site.id]: { recipients: 2, read: 1 }, [person.id]: { recipients: 1, read: 0 } });

  const visible = async (user: string) => (await database.withIdentity(user, (tx) =>
    tx.execute<{ staff: string }>(sql`SELECT staff_membership_id AS staff FROM app.announcement_reads`))).map((row) => row.staff);
  expect(new Set(await visible(atlasManager)), 'staff see only their own readings').toEqual(new Set([id(33)]));
  expect(new Set(await visible(atlasOwner))).toEqual(new Set([id(30), id(32), id(33)]));
  expect(await visible(zeroSiteManager)).toEqual([]);
  expect(await visible(revokedManager)).toEqual([]);
  const refused = async (user: string, statement: ReturnType<typeof sql>, code: string) => expectDatabaseCode(
    await database.withIdentityWrite(user, (tx) => tx.execute(statement)).catch((error: unknown) => error), code);
  const insert = (organization: string, announcementId: string, staff: string) => sql`
    INSERT INTO app.announcement_reads(organization_id, announcement_id, staff_membership_id)
    VALUES (${organization}, ${announcementId}, ${staff})`;
  await refused(atlasManager, insert(atlas, everyone.id, id(34)), '42501');
  await refused(atlasOwner, insert(atlas, everyone.id, id(34)), '42501');
  await refused(atlasManager, insert(atlas, person.id, id(33)), '42501');
  await refused(dualUser, insert(atlas, site.id, id(31)), '23503');
  await refused(atlasManager, insert(rif, elsewhere.id, id(33)), '42501');
  await refused(zeroSiteManager, sql`INSERT INTO app.announcement_reads(organization_id, announcement_id, staff_membership_id, read_at)
    VALUES (${atlas}, ${everyone.id}, ${id(34)}, '2020-01-01T00:00:00Z')`, '42501');
  await refused(atlasManager, sql`UPDATE app.announcement_reads SET read_at = now()`, '42501');
  await refused(atlasOwner, sql`DELETE FROM app.announcement_reads`, '42501');

  await admin`UPDATE app.site_assignments SET revoked_at = now() WHERE staff_membership_id = ${id(33)}`;
  await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${id(30)}`;
  expect(await readings()).toEqual({
    [everyone.id]: { recipients: 2, read: 1 }, [site.id]: { recipients: 0, read: 0 }, [person.id]: { recipients: 0, read: 0 },
  });
  expect((await readers(everyone.id)).items.map((item) => item.id)).toEqual([id(34), id(33)]);
  expect((await readers(site.id)).items).toEqual([]);

  await management.withdraw(owner, atlas, everyone.id, { confirm: true });
  await expect(markRead(zeroSiteManager, everyone.id)).rejects.toMatchObject({ status: 404 });
  expect(await markRead(atlasManager, everyone.id), 'a repeated reading stays confirmed after the withdrawal').toEqual({ id: everyone.id });
  await refused(zeroSiteManager, insert(atlas, everyone.id, id(34)), '42501');
  expect((await readings())[everyone.id], 'a withdrawn announcement keeps its readings').toEqual({ recipients: 2, read: 1 });
});

it('gives a new role holder their own unread announcements and counts beyond the listed page', async () => {
  const { atlas, atlasOwner } = customerFixture;
  const { admin, database, close } = await startCustomerPostgres();
  onTestFinished(close);
  const gate = new CredentialGateService(database);
  const management = new AnnouncementManagementController(database, gate, new AdminAuditService());
  const feed = new AnnouncementsController(gate, new RbacRolloutState(['members.read']));
  const desk = { id: id(310) };
  await admin`INSERT INTO auth.users (id) VALUES (${desk.id})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name) VALUES (${id(311)}, ${atlas}, 'Coach'), (${id(312)}, ${atlas}, 'Desk')`;
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, custom_role_id)
    VALUES (${id(313)}, ${atlas}, ${desk.id}, ${id(311)})`;
  const toDesk = await management.publish({ id: atlasOwner }, atlas,
    { title: 'Desk', body: 'Caisse', audience: { kind: 'roles', ids: [id(312)] } }, id(314));
  expect(await feed.count(desk, atlas)).toMatchObject({ total: 0, unread: 0 });
  await expect(feed.markRead(desk, atlas, toDesk.id, { read: true })).rejects.toMatchObject({ status: 404 });
  await admin`UPDATE app.staff_memberships SET custom_role_id = ${id(312)} WHERE id = ${id(313)}`;
  expect(await feed.count(desk, atlas)).toMatchObject({ total: 1, unread: 1 });
  await expect(new AnnouncementsController(gate).markRead(desk, atlas, toDesk.id, { read: true })).rejects.toMatchObject({ status: 403 });
  expect(await feed.markRead(desk, atlas, toDesk.id, { read: true })).toEqual({ id: toDesk.id });

  await admin`INSERT INTO app.announcements(organization_id, created_by, title, body, published_at)
    SELECT ${atlas}, ${id(32)}, 'Note ' || step, 'Texte', now() - step * interval '1 minute' FROM generate_series(1, 22) AS step`;
  const page = await feed.list(desk, atlas);
  expect(page).toMatchObject({ total: 23, unread: 22 });
  expect(page.items).toHaveLength(20);
  expect(page.items.map((item) => item.read)).toEqual([true, ...Array.from({ length: 19 }, () => false)]);
});

it('leaves announcements published before the reading records untracked', async () => {
  const { atlas, atlasOwner, atlasManager } = customerFixture;
  const previousVersion = '20261223235800';
  const { admin, database, close } = await startCustomerPostgres({ isolation: 'cluster', throughVersion: previousVersion });
  onTestFinished(close);
  await admin`INSERT INTO app.announcements(id, organization_id, created_by, title, body, priority)
    VALUES (${id(320)}, ${atlas}, ${id(32)}, 'Avant', 'Déjà publiée', 'important')`;
  await applyCustomerMigrations(admin, { afterVersion: previousVersion });
  const gate = new CredentialGateService(database);
  const management = new AnnouncementManagementController(database, gate, new AdminAuditService());
  const feed = new AnnouncementsController(gate);
  const owner = { id: atlasOwner };
  const manager = { id: atlasManager };
  const history = async () => (await management.history(owner, atlas, ownerRequest('history'), ownerResponse))
    .items.map(({ title, readings }) => ({ title, readings }));
  expect(await feed.count(manager, atlas)).toMatchObject({ total: 1, unread: 0, importantAnnouncement: { read: null } });
  expect((await feed.list(manager, atlas)).items).toMatchObject([{ id: id(320), read: null }]);
  await expect(feed.markRead(manager, atlas, id(320), { read: true })).rejects.toMatchObject({ status: 404 });
  expectDatabaseCode(await admin`INSERT INTO app.announcement_reads(organization_id, announcement_id, staff_membership_id)
    VALUES (${atlas}, ${id(320)}, ${id(33)})`.catch((error: unknown) => error), '23503');
  await expect(management.readers(owner, atlas, id(320), ownerRequest(`${id(320)}/readers`), ownerResponse)).rejects.toMatchObject({ status: 404 });
  expect(await history()).toEqual([{ title: 'Avant', readings: null }]);

  const after = await management.publish(owner, atlas, { title: 'Après', body: 'Suivie' }, id(321));
  expect(await feed.count(manager, atlas)).toMatchObject({ total: 2, unread: 1 });
  await feed.markRead(manager, atlas, after.id, { read: true });
  expect(await feed.count(manager, atlas)).toMatchObject({ total: 2, unread: 0 });
  expect(await history()).toEqual([{ title: 'Après', readings: { recipients: 3, read: 1 } }, { title: 'Avant', readings: null }]);
});

it('counts unread announcements through an index of the reading records', async () => {
  const { atlas, atlasManager } = customerFixture;
  const { admin, database, close } = await startCustomerPostgres();
  onTestFinished(close);
  await admin`INSERT INTO auth.users (id) SELECT ('00000000-0000-4000-9000-' || lpad(step::text, 12, '0'))::uuid FROM generate_series(1, 200) AS step`;
  await admin`INSERT INTO app.staff_memberships(organization_id, auth_user_id, role)
    SELECT ${atlas}, ('00000000-0000-4000-9000-' || lpad(step::text, 12, '0'))::uuid, 'manager' FROM generate_series(1, 200) AS step`;
  await admin`INSERT INTO app.announcements(organization_id, created_by, title, body)
    SELECT ${atlas}, ${id(32)}, 'Note ' || step, 'Texte' FROM generate_series(1, 100) AS step`;
  await admin`INSERT INTO app.announcement_reads(organization_id, announcement_id, staff_membership_id)
    SELECT a.organization_id, a.id, m.id FROM app.announcements AS a
    JOIN app.staff_memberships AS m ON m.organization_id = a.organization_id AND m.revoked_at IS NULL`;
  await admin`ANALYZE app.announcements`;
  await admin`ANALYZE app.staff_memberships`;
  await admin`ANALYZE app.announcement_reads`;
  const plan = await database.withIdentity(atlasManager, (tx) => tx.execute<{ 'QUERY PLAN': string }>(sql`
    EXPLAIN SELECT ${announcementSummaryProjection(atlasManager, atlas)} AS summary`));
  const lines = plan.map((row) => row['QUERY PLAN']).filter((line) => line.includes('announcement_reads'));
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.filter((line) => line.includes('Seq Scan')), 'the summary never scans every reading').toEqual([]);
  expect(lines.some((line) => /announcement_reads_(pkey|org_member_idx)/.test(line))).toBe(true);
});

it('authorizes realtime announcement channels and realtime.messages without SECURITY DEFINER SELECT helpers, enforces credential generation/cutoff, and invalidates on access changes', async () => {
  const {
    atlas, rif, atlasOwner, atlasManager, atlasOne, atlasTwo,
    revokedManager, platformOnly, suspendedOwner,
  } = customerFixture;
  const { admin, database, close } = await startCustomerPostgres();
  onTestFinished(close);

  await admin.unsafe(`
    CREATE TABLE realtime.sent_hints (payload jsonb NOT NULL, event text NOT NULL, topic text NOT NULL, is_private boolean NOT NULL);
    CREATE FUNCTION realtime.send(payload jsonb, event text, topic text, is_private boolean)
    RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
      INSERT INTO realtime.sent_hints (payload, event, topic, is_private) VALUES ($1, $2, $3, $4);
    $$;
  `);

  const migrationSql = readFileSync(
    new URL('../../../supabase/migrations/20261218193644_announcement_realtime_hints.sql', import.meta.url),
    'utf8',
  );
  const policyInstallerMatch = migrationSql.match(/DO \$\$[\s\S]*?\$\$;/);
  if (!policyInstallerMatch) throw new Error('Missing realtime.messages policy block in migration');
  await admin.unsafe(policyInstallerMatch[0]);

  const ownerTopic = `announcements:${atlas}:${atlasOwner}`;
  const managerTopic = `announcements:${atlas}:${atlasManager}`;
  const foreignOrgTopic = `announcements:${rif}:${atlasOwner}`;
  const desk = id(130);
  const deskTopic = `announcements:${atlas}:${desk}`;

  await admin`INSERT INTO realtime.messages (topic, extension)
    VALUES (${ownerTopic}, 'broadcast'),
           (${ownerTopic}, 'presence'),
           (${managerTopic}, 'broadcast'),
           (${foreignOrgTopic}, 'broadcast'),
           (${deskTopic}, 'broadcast')`;

  const sessions = new Map<string, string>();
  const sessionFor = async (authUserId: string) => {
    const known = sessions.get(authUserId);
    if (known) return known;
    const sessionId = randomUUID();
    await admin`INSERT INTO auth.sessions (id, user_id, created_at) VALUES (${sessionId}, ${authUserId}, now())`;
    await admin`INSERT INTO realtime_auth.session_activity (session_id, auth_user_id, session_created_at, last_activity_at)
      SELECT id, user_id, created_at, created_at FROM auth.sessions WHERE id = ${sessionId}`;
    sessions.set(authUserId, sessionId);
    return sessionId;
  };
  const canReceive = async (
    authUserId: string,
    topic: string,
    claims: { iat?: unknown; generation?: unknown } = {},
  ) => {
    const sessionId = await sessionFor(authUserId);
    return admin.begin(async tx => {
    const jwtClaims: Record<string, unknown> = { sub: authUserId, session_id: sessionId };
    if (claims.iat !== undefined) jwtClaims.iat = claims.iat;
    if (claims.generation !== undefined) jwtClaims.app_metadata = { gymtrack_credential_generation: claims.generation };
    await tx`SET LOCAL ROLE authenticated`;
    await tx`SELECT set_config('request.jwt.claim.sub', ${authUserId}, true)`;
    await tx`SELECT set_config('request.jwt.claims', ${JSON.stringify(jwtClaims)}, true)`;
    await tx`SELECT set_config('realtime.topic', ${topic}, true)`;
    return tx<{ topic: string; extension: string }[]>`
      SELECT topic, extension FROM realtime.messages ORDER BY topic, extension`;
    });
  };

  expect(await canReceive(atlasOwner, ownerTopic)).toEqual([{ topic: ownerTopic, extension: 'broadcast' }]);
  expect(await canReceive(atlasManager, managerTopic)).toEqual([{ topic: managerTopic, extension: 'broadcast' }]);
  expect(await canReceive(atlasOwner, managerTopic)).toEqual([]);
  expect(await canReceive(atlasOwner, foreignOrgTopic)).toEqual([]);
  expect(await canReceive(revokedManager, `announcements:${atlas}:${revokedManager}`)).toEqual([]);
  expect(await canReceive(platformOnly, ownerTopic)).toEqual([]);
  expect(await canReceive(suspendedOwner, ownerTopic)).toEqual([]);

  const anonDenied = await admin.begin(async tx => {
    await tx`SET LOCAL ROLE anon`;
    await tx`SELECT topic FROM realtime_auth.announcement_channels`;
  }).catch((error: unknown) => error);
  expectDatabaseCode(anonDenied, '42501');

  const writeDenied = await admin.begin(async tx => {
    await tx`SET LOCAL ROLE authenticated`;
    await tx`SELECT set_config('request.jwt.claim.sub', ${atlasOwner}, true)`;
    await tx`INSERT INTO realtime_auth.announcement_channels (organization_id, auth_user_id) VALUES (${rif}, ${atlasOwner})`;
  }).catch((error: unknown) => error);
  expectDatabaseCode(writeDenied, '42501');

  const runtimeDenied = await database.withIdentity(atlasOwner, tx =>
    tx.execute(sql`SELECT topic FROM realtime_auth.announcement_channels`)).catch((error: unknown) => error);
  expectDatabaseCode(runtimeDenied, '42501');

  const mutationId = id(96);
  const [gateRow] = await admin<{ cutoff_epoch: string }[]>`INSERT INTO private.credential_gates
    (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before,
     mutation_id, mutation_kind, mutation_status, mutation_generation)
    VALUES (${atlasManager}, 1, 'change_required', ${atlas}, now(), now() + interval '72 hours', now(),
            ${mutationId}, 'password_change', 'auth_updated', 1)
    RETURNING floor(extract(epoch from invalid_before))::bigint::text AS cutoff_epoch`;
  const cutoffEpoch = Number(gateRow?.cutoff_epoch);
  expect(Number.isSafeInteger(cutoffEpoch)).toBe(true);
  expect(await canReceive(atlasManager, managerTopic, { iat: cutoffEpoch + 10, generation: 1 })).toEqual([]);

  await admin.begin(async tx => {
    await tx`SELECT set_config('gymtrack.auth_user_id', ${atlasManager}, true)`;
    await tx`SELECT set_config('gymtrack.credential_change_self', ${atlasManager}, true)`;
    await tx`SELECT set_config('gymtrack.credential_mutation_id', ${mutationId}, true)`;
    await tx`UPDATE private.credential_gates
      SET state = 'completed', completed_at = now(),
          mutation_id = NULL, mutation_kind = NULL, mutation_status = NULL, mutation_generation = NULL
      WHERE auth_user_id = ${atlasManager} AND organization_id = ${atlas}`;
  });
  expect(await canReceive(atlasManager, managerTopic, { iat: cutoffEpoch + 10 })).toEqual([]);
  expect(await canReceive(atlasManager, managerTopic, { iat: cutoffEpoch + 10, generation: 2 })).toEqual([]);
  expect(await canReceive(atlasManager, managerTopic, { iat: cutoffEpoch + 10, generation: '1' })).toEqual([]);
  expect(await canReceive(atlasManager, managerTopic, { iat: cutoffEpoch + 10, generation: 1.5 })).toEqual([]);
  expect(await canReceive(atlasManager, managerTopic, { iat: cutoffEpoch + 10, generation: 2147483648 })).toEqual([]);
  expect(await canReceive(atlasManager, managerTopic, { iat: cutoffEpoch + 10, generation: 999999999999999 })).toEqual([]);
  expect(await canReceive(atlasManager, managerTopic, { iat: String(cutoffEpoch + 10), generation: 1 })).toEqual([]);
  expect(await canReceive(atlasManager, managerTopic, { iat: 1e20, generation: 1 })).toEqual([]);
  expect(await canReceive(atlasManager, managerTopic, { iat: cutoffEpoch, generation: 1 })).toEqual([]);
  expect(await canReceive(atlasManager, managerTopic, { iat: cutoffEpoch + 1, generation: 1 })).toEqual([
    { topic: managerTopic, extension: 'broadcast' },
  ]);

  const gate = new CredentialGateService(database);
  const management = new AnnouncementManagementController(database, gate, new AdminAuditService());
  const owner = { id: atlasOwner };

  const channels = async (authUserId: string) => (await admin`
    SELECT topic FROM realtime_auth.announcement_channels WHERE auth_user_id = ${authUserId}`).length;
  const sentTopics = async () => (await admin<{ topic: string }[]>`SELECT topic FROM realtime.sent_hints`)
    .map(row => row.topic).sort();
  await admin`INSERT INTO auth.users (id) VALUES (${desk})`;
  await admin`INSERT INTO app.staff_roles (id, organization_id, name) VALUES (${id(95)}, ${atlas}, 'Desk')`;
  await admin`INSERT INTO app.staff_memberships (id, organization_id, auth_user_id, custom_role_id)
    VALUES (${id(131)}, ${atlas}, ${desk}, ${id(95)})`;
  expect(await canReceive(desk, deskTopic)).toEqual([{ topic: deskTopic, extension: 'broadcast' }]);
  await admin`TRUNCATE realtime.sent_hints`;
  await admin`INSERT INTO app.site_assignments (organization_id, staff_membership_id, site_id)
    VALUES (${atlas}, ${id(131)}, ${atlasOne})`;
  expect(await sentTopics()).toEqual([deskTopic]);

  await admin`TRUNCATE realtime.sent_hints`;
  await management.publish(owner, atlas, { title: 'Org wide', body: 'All staff' }, id(97));
  const orgWideHints = await admin<{ payload: Record<string, never>; event: string; topic: string; is_private: boolean }[]>`
    SELECT payload, event, topic, is_private FROM realtime.sent_hints ORDER BY topic`;
  expect(orgWideHints.map(row => row.topic)).toContain(ownerTopic);
  expect(orgWideHints.map(row => row.topic)).toContain(managerTopic);
  expect(orgWideHints.map(row => row.topic)).toContain(deskTopic);
  expect(orgWideHints.map(row => row.topic)).not.toContain(`announcements:${atlas}:${revokedManager}`);
  expect(orgWideHints.every(row => row.event === 'announcements.changed' && row.is_private === true && Object.keys(row.payload).length === 0)).toBe(true);

  await admin`TRUNCATE realtime.sent_hints`;
  const siteTwoOnly = await management.publish(owner, atlas, { title: 'Site 2', body: 'Only site 2', siteIds: [atlasTwo] }, id(98));
  const siteTwoHints = await admin<{ topic: string }[]>`SELECT topic FROM realtime.sent_hints ORDER BY topic`;
  expect(siteTwoHints.map(row => row.topic)).toContain(ownerTopic);
  expect(siteTwoHints.map(row => row.topic)).not.toContain(managerTopic);
  expect(siteTwoHints.map(row => row.topic)).not.toContain(deskTopic);

  await admin`TRUNCATE realtime.sent_hints`;
  const bothSites = await management.publish(owner, atlas, { title: 'Site 1', body: 'Site 1 and 2', siteIds: [atlasOne, atlasTwo] }, id(99));
  const siteOneHints = await admin<{ topic: string }[]>`SELECT topic FROM realtime.sent_hints ORDER BY topic`;
  expect(siteOneHints.map(row => row.topic)).toContain(ownerTopic);
  expect(siteOneHints.map(row => row.topic).filter(topic => topic === managerTopic)).toHaveLength(1);
  expect(siteOneHints.map(row => row.topic).filter(topic => topic === deskTopic)).toHaveLength(1);

  await admin`TRUNCATE realtime.sent_hints`;
  await management.withdraw(owner, atlas, siteTwoOnly.id, { confirm: true });
  const withdrawSiteTwoHints = await admin<{ topic: string }[]>`SELECT topic FROM realtime.sent_hints ORDER BY topic`;
  expect(withdrawSiteTwoHints.map(row => row.topic)).toContain(ownerTopic);
  expect(withdrawSiteTwoHints.map(row => row.topic)).not.toContain(managerTopic);
  expect(withdrawSiteTwoHints.map(row => row.topic)).not.toContain(deskTopic);

  await admin`TRUNCATE realtime.sent_hints`;
  await management.withdraw(owner, atlas, bothSites.id, { confirm: true });
  expect(await sentTopics()).toEqual(
    [deskTopic, managerTopic, ownerTopic, `announcements:${atlas}:${customerFixture.dualUser}`].sort(),
  );

  await admin`TRUNCATE realtime.sent_hints`;
  const toRole = await management.publish(owner, atlas,
    { title: 'Desk', body: 'Desk only', audience: { kind: 'roles', ids: [id(95)] } }, id(100));
  expect(await sentTopics()).toEqual([deskTopic, ownerTopic].sort());
  await admin`TRUNCATE realtime.sent_hints`;
  const toPeople = await management.publish(owner, atlas,
    { title: 'Manager', body: 'One person', audience: { kind: 'people', ids: [id(33)] } }, id(101));
  expect(await sentTopics()).toEqual([managerTopic, ownerTopic].sort());
  await admin`TRUNCATE realtime.sent_hints`;
  await management.withdraw(owner, atlas, toRole.id, { confirm: true });
  expect(await sentTopics()).toEqual([deskTopic, ownerTopic].sort());
  await admin`TRUNCATE realtime.sent_hints`;
  await management.withdraw(owner, atlas, toPeople.id, { confirm: true });
  expect(await sentTopics()).toEqual([managerTopic, ownerTopic].sort());

  await admin`TRUNCATE realtime.sent_hints`;
  await admin`UPDATE app.site_assignments SET revoked_at = now()
    WHERE organization_id = ${atlas} AND staff_membership_id = ${id(33)} AND site_id = ${atlasOne}`;
  const siteRevokeHints = await admin<{ topic: string }[]>`SELECT topic FROM realtime.sent_hints`;
  expect(siteRevokeHints.map(row => row.topic)).toEqual([managerTopic]);

  await admin`TRUNCATE realtime.sent_hints`;
  await admin`INSERT INTO app.site_assignments (organization_id, staff_membership_id, site_id)
    VALUES (${atlas}, ${id(33)}, ${atlasTwo})`;
  const siteGrantHints = await admin<{ topic: string }[]>`SELECT topic FROM realtime.sent_hints`;
  expect(siteGrantHints.map(row => row.topic)).toEqual([managerTopic]);

  await admin`TRUNCATE realtime.sent_hints`;
  await admin`UPDATE app.staff_memberships SET role = NULL, custom_role_id = ${id(95)} WHERE id = ${id(33)}`;
  expect(await sentTopics()).toEqual([managerTopic]);
  expect(await channels(atlasManager)).toBe(1);
  expect(await canReceive(atlasManager, managerTopic, { iat: cutoffEpoch + 1, generation: 1 })).toEqual([
    { topic: managerTopic, extension: 'broadcast' },
  ]);
  await admin`UPDATE app.staff_memberships SET role = 'manager', custom_role_id = NULL WHERE id = ${id(33)}`;
  expect(await channels(atlasManager)).toBe(1);

  const issuedAt = new Date();
  await admin`INSERT INTO private.credential_gates
    (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before)
    VALUES (${desk}, 1, 'change_required', ${atlas}, ${issuedAt},
      ${new Date(issuedAt.getTime() + 72 * 60 * 60 * 1000)}, ${issuedAt})`;
  expect(await channels(desk)).toBe(0);
  expect(await database.withIdentity(desk, tx => tx.execute(sql`SELECT id FROM app.announcements`))).toHaveLength(0);
  await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${desk}`;
  expect(await channels(desk)).toBe(1);

  await admin`TRUNCATE realtime.sent_hints`;
  await admin`UPDATE app.site_assignments SET revoked_at = now() WHERE staff_membership_id = ${id(131)}`;
  expect(await sentTopics()).toEqual([deskTopic]);
  await admin`TRUNCATE realtime.sent_hints`;
  await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${id(131)}`;
  expect(await sentTopics()).toEqual([deskTopic]);
  expect(await channels(desk)).toBe(0);
  expect(await canReceive(desk, deskTopic)).toEqual([]);

  await admin`TRUNCATE realtime.sent_hints`;
  await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${id(33)}`;
  const membershipRevokeHints = await admin<{ topic: string }[]>`SELECT topic FROM realtime.sent_hints`;
  expect(membershipRevokeHints.map(row => row.topic)).toEqual([managerTopic]);
  expect(await canReceive(atlasManager, managerTopic, { iat: cutoffEpoch + 1, generation: 1 })).toEqual([]);

  await admin`TRUNCATE realtime.sent_hints`;
  await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${atlas}`;
  const orgSuspendHints = await admin<{ topic: string }[]>`SELECT topic FROM realtime.sent_hints`;
  expect(orgSuspendHints.map(row => row.topic)).toContain(ownerTopic);
  expect(await canReceive(atlasOwner, ownerTopic)).toEqual([]);
});
