import { AnnouncementsController } from '../src/announcements/announcements.module.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { sql } from 'drizzle-orm';
import { customerFixture, id, startCustomerPostgres } from './support/customer-postgres-harness.js';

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
  }
  await expect(controller.list({ id: manager }, rif)).rejects.toThrow();
  await expect(controller.list({ id: suspendedOwner }, suspendedOrg)).rejects.toThrow();
  for (const identity of [revoked, platformAdmin]) {
    const rows = await database.withIdentity(identity, tx => tx.execute(sql`SELECT id FROM app.announcements`));
    expect(rows).toHaveLength(0);
  }
  const rows = await database.withIdentity(manager, tx => tx.execute(sql`SELECT title FROM app.announcements`));
  expect(rows).toHaveLength(2);
});
