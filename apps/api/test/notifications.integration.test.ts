import { sql } from 'drizzle-orm';
import { AnnouncementsController } from '../src/announcements/announcements.module.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import type { DatabaseService } from '../src/database/database.service.js';
import { MeService } from '../src/me/me.service.js';
import { loadSelectedWorkspace } from '../src/me/selected-workspace.js';
import { AdminNotificationsController } from '../src/notifications/admin-notifications.controller.js';
import {
  addPlatformNotification, addStaffNotification, type StaffNotificationEvent,
} from '../src/notifications/notification-items.js';
import { NotificationsController } from '../src/notifications/notifications.controller.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { customerFixture, expectDatabaseCode, id, startCustomerPostgres } from './support/customer-postgres-harness.js';

const {
  atlas, rif, suspendedOrg, atlasOwner, atlasManager, dualUser, zeroSiteManager, platformOnly, revokedManager,
  suspendedOwner, atlasOne, atlasTwo, rifOnly,
} = customerFixture;
const owner = { id: atlasOwner };
const manager = { id: atlasManager };
const dual = { id: dualUser };
const platformAdmin = { id: platformOnly };
const until = () => new Date(Date.now() + 60_000).toISOString();

async function start() {
  const { admin, database, close } = await startCustomerPostgres();
  onTestFinished(close);
  const gate = new CredentialGateService(database);
  return {
    admin,
    database,
    feed: new AnnouncementsController(gate),
    items: new NotificationsController(gate),
    platform: new AdminNotificationsController(gate, new PlatformAdminService()),
    context: new MeService(gate),
  };
}

function add(database: DatabaseService, actor: string, event: Partial<StaffNotificationEvent> = {}) {
  return database.withIdentityWrite(actor, (tx) => addStaffNotification(tx, {
    organizationId: atlas, recipients: 'owners', eventKey: 'import.ready:1',
    message: 'Votre import est prêt à vérifier', link: '/dashboard/members', ...event,
  }));
}

const failure = (work: Promise<unknown>) => work.then(() => undefined, (error: unknown) => error);

it('counts and lists a new item for the owner beside the announcements, with an unchanged announcement state', async () => {
  const { admin, database, feed, items } = await start();
  await admin`INSERT INTO app.announcements(organization_id, created_by, title, body, published_at, reads_tracked)
    VALUES (${atlas},${id(32)},'Old','A',now() - interval '2 days',false),
      (${atlas},${id(32)},'New','B',now() - interval '1 day',true)`;
  expect(await feed.count(owner, atlas)).toEqual({ total: 2, unread: 1, unreadNotifications: 0, importantAnnouncement: null });
  expect(await add(database, atlasManager)).toBe(1);
  expect(await feed.count(owner, atlas)).toEqual({ total: 2, unread: 1, unreadNotifications: 1, importantAnnouncement: null });
  const workspace = await database.withIdentity(atlasOwner, (tx) =>
    loadSelectedWorkspace(tx, owner, atlas, RbacRolloutState.disabled()));
  expect(workspace?.announcementSummary).toEqual({ total: 2, unread: 1, unreadNotifications: 1, importantAnnouncement: null });
  const list = await feed.list(owner, atlas);
  expect(list).toMatchObject({ total: 2, unread: 1, unreadNotifications: 1, notifications: { hasMore: false } });
  expect(list.items.map((item) => [item.title, item.read])).toEqual([['New', false], ['Old', null]]);
  expect(list.notifications.items).toEqual([{
    id: expect.any(String), message: 'Votre import est prêt à vérifier', link: '/dashboard/members',
    createdAt: expect.stringMatching(/Z$/), read: false,
  }]);
  const [item] = list.notifications.items;
  if (!item) throw new Error('Missing item');
  expect(await items.markRead(owner, atlas, item.id, { read: true })).toEqual({ id: item.id });
  const [first] = await admin`SELECT read_at FROM app.staff_notifications`;
  await items.markRead(owner, atlas, item.id, { read: true });
  expect((await admin`SELECT read_at FROM app.staff_notifications`)[0]).toEqual(first);
  expect(await feed.count(owner, atlas)).toMatchObject({ unread: 1, unreadNotifications: 0 });
  expect((await feed.list(owner, atlas)).notifications.items).toMatchObject([{ read: true }]);
});

it('keeps one item per person when the same event is recorded twice, also at the same time', async () => {
  const { admin, database } = await start();
  const recipients = [id(32), id(33), id(33)];
  const added = await Promise.all([
    add(database, atlasOwner, { recipients }), add(database, atlasManager, { recipients }),
  ]);
  expect(added.reduce((sum, count) => sum + count, 0)).toBe(2);
  expect(await add(database, atlasOwner, { recipients, message: 'Autre phrase' })).toBe(0);
  expect(await add(database, atlasOwner, { recipients: [] })).toBe(0);
  expect(await admin`SELECT staff_membership_id AS person, message FROM app.staff_notifications ORDER BY 1`).toEqual([
    { person: id(32), message: 'Votre import est prêt à vérifier' }, { person: id(33), message: 'Votre import est prêt à vérifier' },
  ]);
});

it('writes the item with the event and drops both when the event fails', async () => {
  const { admin, database } = await start();
  const rejected = await failure(database.withIdentityWrite(atlasOwner, async (tx) => {
    await addStaffNotification(tx, {
      organizationId: atlas, recipients: 'owners', eventKey: 'import.ready:2', message: 'Prêt', link: '/dashboard',
    });
    throw new Error('Event failed');
  }));
  expect(rejected).toMatchObject({ message: 'Event failed' });
  expect(await admin`SELECT 1 FROM app.staff_notifications`).toHaveLength(0);
});

it('shows a person only their own items, in the gym where the event happened', async () => {
  const { admin, database, feed, items } = await start();
  await add(database, atlasOwner, { recipients: [id(30)], message: 'Atlas' });
  await add(database, dualUser, { organizationId: rif, recipients: [id(31)], message: 'Rif' });
  expect((await feed.list(dual, atlas)).notifications.items.map((item) => item.message)).toEqual(['Atlas']);
  const [rifItem] = (await feed.list(dual, rif)).notifications.items;
  if (!rifItem) throw new Error('Missing item');
  expect(rifItem.message).toBe('Rif');
  for (const person of [owner, manager]) {
    expect((await feed.list(person, atlas)).notifications.items).toEqual([]);
    await expect(items.markRead(person, atlas, rifItem.id, { read: true })).rejects.toMatchObject({ status: 404 });
    await expect(items.markRead(person, rif, rifItem.id, { read: true })).rejects.toMatchObject({ status: 403 });
    await expect(items.markAllRead(person, rif, { until: until() })).rejects.toMatchObject({ status: 403 });
    expect(await database.withIdentity(person.id, (tx) => tx.execute(sql`SELECT id FROM app.staff_notifications`))).toHaveLength(0);
    expect(await database.withIdentityWrite(person.id, (tx) =>
      tx.execute(sql`UPDATE app.staff_notifications SET read_at = now() RETURNING id`))).toHaveLength(0);
  }
  await expect(items.markRead(dual, atlas, rifItem.id, { read: true })).rejects.toMatchObject({ status: 404 });
  await items.markAllRead(dual, atlas, { until: until() });
  expect(await feed.count(dual, atlas)).toMatchObject({ unreadNotifications: 0 });
  expect(await feed.count(dual, rif)).toMatchObject({ unreadNotifications: 1 });
  expect(await admin`SELECT message FROM app.staff_notifications WHERE read_at IS NOT NULL`).toEqual([{ message: 'Atlas' }]);
});

it('hides the item of a site from a person who lost that site', async () => {
  const { admin, database, feed, items } = await start();
  const recipients = [id(32), id(33), id(34)];
  expect(await add(database, atlasOwner, { recipients, siteId: atlasOne })).toBe(2);
  const [item] = (await feed.list(manager, atlas)).notifications.items;
  if (!item) throw new Error('Missing item');
  await admin`UPDATE app.site_assignments SET revoked_at = now() WHERE id = ${id(42)}`;
  expect(await feed.count(manager, atlas)).toMatchObject({ unreadNotifications: 0 });
  expect((await feed.list(manager, atlas)).notifications.items).toEqual([]);
  await expect(items.markRead(manager, atlas, item.id, { read: true })).rejects.toMatchObject({ status: 404 });
  expect(await database.withIdentity(atlasManager, (tx) => tx.execute(sql`SELECT id FROM app.staff_notifications`))).toHaveLength(0);
  expect(await feed.count(owner, atlas)).toMatchObject({ unreadNotifications: 1 });
  expect(await add(database, atlasOwner, { recipients: [id(34)], siteId: atlasTwo, eventKey: 'cash.difference:1' })).toBe(0);
  expectDatabaseCode(await failure(add(database, atlasOwner, { siteId: rifOnly, eventKey: 'cash.difference:2' })), '23503');
});

it('marks everything shown as read, keeps later items unread and keeps the first reading time', async () => {
  const { admin, database, feed, items } = await start();
  await admin`INSERT INTO app.announcements(organization_id, created_by, title, body, published_at)
    VALUES (${atlas},${id(32)},'First','A',now() - interval '1 hour'), (${atlas},${id(32)},'Removed','B',now() - interval '1 hour')`;
  await admin`UPDATE app.announcements SET withdrawn_at = now() WHERE title = 'Removed'`;
  for (let index = 0; index < 22; index += 1) {
    await add(database, atlasOwner, { recipients: [id(32), id(33)], eventKey: `import.ready:${index}`, message: `Import ${index}` });
  }
  const list = await feed.list(manager, atlas);
  expect(list).toMatchObject({ unread: 1, unreadNotifications: 22, notifications: { hasMore: true } });
  expect(list.notifications.items).toHaveLength(20);
  expect(list.notifications.items[0]?.message).toBe('Import 21');
  await admin`UPDATE app.staff_notifications SET created_at = now() + interval '1 hour'
    WHERE staff_membership_id = ${id(33)} AND message = 'Import 21'`;
  await admin`UPDATE app.staff_notifications SET created_at = created_at - interval '1 minute'
    WHERE staff_membership_id = ${id(33)} AND message <> 'Import 21'`;
  expect(await items.markAllRead(manager, atlas, { until: list.notifications.asOf })).toEqual({ until: list.notifications.asOf });
  expect(await feed.count(manager, atlas)).toMatchObject({ unread: 0, unreadNotifications: 1 });
  expect(await feed.count(owner, atlas)).toMatchObject({ unread: 1, unreadNotifications: 22 });
  expect(await admin`SELECT a.title FROM app.announcement_reads r JOIN app.announcements a ON a.id = r.announcement_id`)
    .toEqual([{ title: 'First' }]);
  for (const body of [{}, { until: 'now' }, { until: '2026-13-40T00:00:00.000Z' }, { until: until(), read: true }]) {
    await expect(items.markAllRead(manager, atlas, body)).rejects.toMatchObject({ status: 400 });
  }
});

it('refuses to add an item outside the actor gym, and refuses direct changes', async () => {
  const { database, feed, items } = await start();
  const [own] = await database.withIdentityWrite(atlasOwner, async (tx) => {
    await addStaffNotification(tx, {
      organizationId: atlas, recipients: 'owners', eventKey: 'import.ready:1', message: 'Prêt', link: '/dashboard',
    });
    return tx.execute<{ id: string }>(sql`SELECT id FROM app.staff_notifications`);
  });
  if (!own) throw new Error('Missing item');
  for (const [actor, organizationId] of [[atlasOwner, rif], [revokedManager, atlas], [id(99), atlas]] as const) {
    expectDatabaseCode(await failure(add(database, actor, { organizationId, eventKey: 'import.ready:3' })), '42501');
  }
  expect(await add(database, atlasOwner, { recipients: [id(31), id(35)], eventKey: 'import.ready:4' })).toBe(0);
  expect(await add(database, platformOnly, { eventKey: 'plan.ending:1', message: 'Votre abonnement se termine' })).toBe(1);
  const direct = [
    sql`INSERT INTO app.staff_notifications (organization_id, staff_membership_id, event_key, message, link)
      VALUES (${atlas}, ${id(32)}, 'import.ready:5', 'Faux', '/dashboard')`,
    sql`UPDATE app.staff_notifications SET message = 'Faux'`,
    sql`UPDATE app.staff_notifications SET read_at = NULL`,
    sql`DELETE FROM app.staff_notifications`,
    sql`SELECT event_key FROM app.staff_notifications`,
  ];
  for (const statement of direct) {
    expectDatabaseCode(await failure(database.withIdentityWrite(atlasOwner, (tx) => tx.execute(statement))), '42501');
  }
  for (const link of ['https://example.com', '//example.com', '/admin', '/dashboard/../login', '/dashboard?next=https://example.com']) {
    expectDatabaseCode(await failure(add(database, atlasOwner, { link, eventKey: 'import.ready:6' })), '23514');
  }
  await expect(items.markRead(owner, atlas, own.id, { read: false })).rejects.toMatchObject({ status: 400 });
  await expect(items.markRead(owner, atlas, 'x', { read: true })).rejects.toMatchObject({ status: 400 });
  const suspendedUntil = until();
  expect(await items.markAllRead({ id: suspendedOwner }, suspendedOrg, { until: suspendedUntil })).toEqual({ until: suspendedUntil });
  await expect(feed.list({ id: revokedManager }, atlas)).rejects.toMatchObject({ status: 403 });
  expect(await feed.count({ id: zeroSiteManager }, atlas)).toMatchObject({ unreadNotifications: 0 });
});

it('gives platform admins their own items, invisible to every gym person', async () => {
  const { admin, database, feed, platform, context } = await start();
  await admin`INSERT INTO private.platform_admins(auth_user_id, revoked_at) VALUES (${dualUser}, now())`;
  const event = { eventKey: 'trial.ended:1', message: 'The trial of Atlas ended', link: '/admin/organizations' };
  expect(await database.withIdentityWrite(atlasOwner, (tx) => addPlatformNotification(tx, event))).toBe(1);
  expect(await database.withIdentityWrite(platformOnly, (tx) => addPlatformNotification(tx, event))).toBe(0);
  expectDatabaseCode(await failure(database.withIdentityWrite(platformOnly, (tx) =>
    addPlatformNotification(tx, { ...event, eventKey: 'trial.ended:2', link: '/dashboard' }))), '23514');
  expect(await context.getContext(platformAdmin)).toMatchObject({ platformAdmin: true, unreadPlatformNotifications: 1 });
  expect(await context.getContext(owner)).not.toHaveProperty('unreadPlatformNotifications');
  const page = await platform.list(platformAdmin);
  expect(page).toMatchObject({ unread: 1, hasMore: false, items: [{ message: event.message, link: event.link, read: false }] });
  const [item] = page.items;
  if (!item) throw new Error('Missing item');
  for (const person of [owner, manager, dual]) {
    await expect(platform.list(person)).rejects.toMatchObject({ status: 403 });
    await expect(platform.markRead(person, item.id)).rejects.toMatchObject({ status: 403 });
    await expect(platform.markAllRead(person, { until: until() })).rejects.toMatchObject({ status: 403 });
    expect((await feed.list(person, atlas)).notifications.items).toEqual([]);
    expect(await database.withIdentity(person.id, (tx) =>
      tx.execute(sql`SELECT id FROM private.platform_notifications`))).toHaveLength(0);
  }
  await expect(platform.markRead(platformAdmin, id(98))).rejects.toMatchObject({ status: 404 });
  await expect(platform.markRead(platformAdmin, 'x')).rejects.toMatchObject({ status: 400 });
  await expect(platform.markAllRead(platformAdmin, {})).rejects.toMatchObject({ status: 400 });
  expect(await platform.markRead(platformAdmin, item.id)).toEqual({ id: item.id });
  expect(await context.getContext(platformAdmin)).toMatchObject({ unreadPlatformNotifications: 0 });
  await database.withIdentityWrite(atlasOwner, (tx) => addPlatformNotification(tx, { ...event, eventKey: 'trial.ended:3' }));
  await platform.markAllRead(platformAdmin, { until: until() });
  expect(await platform.list(platformAdmin)).toMatchObject({ unread: 0 });
});

it('sends the existing refresh hint only to the people who received an item', async () => {
  const { admin, database } = await start();
  await admin.unsafe(`
    CREATE SCHEMA IF NOT EXISTS realtime;
    CREATE TABLE realtime.sent_hints (payload jsonb NOT NULL, event text NOT NULL, topic text NOT NULL);
    CREATE FUNCTION realtime.send(payload jsonb, event text, topic text, is_private boolean) RETURNS void
      LANGUAGE sql SECURITY DEFINER AS $$ INSERT INTO realtime.sent_hints VALUES ($1, $2, $3) $$;
  `);
  await add(database, atlasOwner, { recipients: [id(33)] });
  await add(database, atlasOwner, { recipients: [id(33)] });
  expect(await admin`SELECT payload, event, topic FROM realtime.sent_hints`).toEqual([
    { payload: {}, event: 'announcements.changed', topic: `announcements:${atlas}:${atlasManager}` },
  ]);
});
