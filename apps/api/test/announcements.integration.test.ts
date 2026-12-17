import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { AnnouncementManagementController } from '../src/announcements/announcement-management.controller.js';
import { AnnouncementsController } from '../src/announcements/announcements.module.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { sql } from 'drizzle-orm';
import { customerFixture, expectDatabaseCode, id, startCustomerPostgres } from './support/customer-postgres-harness.js';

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
    expect(await controller.count({ id: identity }, atlas)).toEqual({ total: 2 });
  }
  await expect(controller.list({ id: manager }, rif)).rejects.toThrow();
  await expect(controller.count({ id: manager }, rif)).rejects.toThrow();
  await expect(controller.list({ id: suspendedOwner }, suspendedOrg)).rejects.toThrow();
  await expect(controller.count({ id: suspendedOwner }, suspendedOrg)).rejects.toThrow();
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
  const input = { title: 'Test', body: 'Message' };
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
  const [result, replay] = await Promise.all([publish(), concurrent.publish(owner, atlas, input, id(90))]);
  expect(replay).toEqual(result);
  expect((await feed.list(manager, atlas)).total).toBe(1);
  expect(await feed.count(manager, atlas)).toEqual({ total: 1 });
  expect((await feed.list({ id: customerFixture.dualUser }, atlas)).items).toMatchObject([{ id: result.id }]);
  expect(await database.withIdentityWrite(atlasManager, tx =>
    tx.execute(sql`UPDATE app.announcements SET withdrawn_at = now() WHERE id = ${result.id} RETURNING id`)))
    .toHaveLength(0);
  await expect(management.withdraw(owner, atlas, result.id, { confirm: false })).rejects.toMatchObject({ status: 400 });
  expect(await publish()).toEqual(result);
  await expect(management.publish(owner, atlas, { ...input, body: 'Other' }, id(90))).rejects.toMatchObject({ status: 409 });
  expect((await feed.list(manager, atlas)).items).toMatchObject([{ ...input, id: result.id }]);
  await expect(management.withdraw(manager, atlas, result.id, { confirm: true })).rejects.toMatchObject({ status: 403 });
  await expect(management.withdraw(owner, rif, result.id, { confirm: true })).rejects.toMatchObject({ status: 403 });
  await management.withdraw(owner, atlas, result.id, { confirm: true });
  await management.withdraw(owner, atlas, result.id, { confirm: true });
  expect((await feed.list(manager, atlas)).total).toBe(0);
  expect(await feed.count(manager, atlas)).toEqual({ total: 0 });
  expect(await publish()).toEqual(result);
  expect(await database.withIdentity(atlasManager, tx =>
    tx.execute(sql`SELECT id FROM app.announcements WHERE id = ${result.id}`))).toHaveLength(0);
  expect(await admin`SELECT withdrawn_at FROM app.announcements WHERE id = ${result.id}`)
    .toMatchObject([{ withdrawn_at: expect.any(Date) }]);
  expect(await admin`SELECT event_type FROM private.audit_events WHERE resource_id = ${result.id} ORDER BY event_type`)
    .toMatchObject([{ event_type: 'announcement.published' }, { event_type: 'announcement.withdrawn' }]);
});
