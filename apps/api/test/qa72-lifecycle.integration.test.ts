import { ConflictException } from '@nestjs/common';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { sql } from 'drizzle-orm';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { AdminProvisioningService } from '../src/admin-provisioning/admin-provisioning.service.js';
import { AdminLifecycleService } from '../src/admin-lifecycle/admin-lifecycle.service.js';
import {
  customerFixture,
  expectDatabaseCode,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

// No shared Auth/database: this is the existing disposable real-PG harness.
let harness: CustomerPostgresHarness;
let provisioning: AdminProvisioningService;
let lifecycle: AdminLifecycleService;
let sequence = 0;
const actor = { id: customerFixture.platformOnly };
const owner = customerFixture.atlasOwner;

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  const audit = new AdminAuditService();
  const platformAdmins = new PlatformAdminService();
  provisioning = new AdminProvisioningService(harness.database, audit, platformAdmins);
  lifecycle = new AdminLifecycleService(harness.database, audit, platformAdmins);
}, 180000);

afterAll(async () => {
  if (harness) await harness.close();
});

async function organization(withOwner = true) {
  const created = await provisioning.createOrganization(actor, {
    name: 'QA lifecycle fixture',
    slug: `qa72-lifecycle-${++sequence}`,
  });
  if (withOwner) {
    await harness.admin`INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
      VALUES (${created.id}, ${owner}, 'owner')`;
  }
  return created;
}

// Privileged isolated setup represents sites that existed before the cutover.
async function historicalSite(organizationId: string) {
  const [site] = await harness.admin`INSERT INTO app.sites (organization_id, name)
    VALUES (${organizationId}, 'Historical site') RETURNING id`;
  return site;
}

it('ORG-04 zero-site provisioning Owner cannot activate; readiness is truthful', async () => {
  const org = await organization();
  await expect(lifecycle.getReadiness(actor, org.id)).resolves.toEqual({
    siteCount: 0,
    activeOwnerCount: 1,
    ready: false,
    missing: ['site_required'],
  });
  await expect(lifecycle.activate(actor, org.id)).rejects.toBeInstanceOf(
    ConflictException,
  );
  const [stored] =
    await harness.admin`SELECT status FROM app.organizations WHERE id = ${org.id}`;
  expect(stored.status).toBe('provisioning');
});

it('ORG-04 a site without an active Owner is insufficient for activation', async () => {
  const org = await organization(false);
  await historicalSite(org.id);
  await expect(lifecycle.getReadiness(actor, org.id)).resolves.toMatchObject({
    siteCount: 1,
    activeOwnerCount: 0,
    ready: false,
    missing: ['active_owner_required'],
  });
  await expect(lifecycle.activate(actor, org.id)).rejects.toBeInstanceOf(
    ConflictException,
  );
});

it('ORG-05/SEC-08 database rejects a second unrevoked Owner', async () => {
  const org = await organization();
  const failure =
    await harness.admin`INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
    VALUES (${org.id}, ${customerFixture.dualUser}, 'owner')`.catch(
      (error: unknown) => error,
    );
  expectDatabaseCode(failure, '23505');
  const [count] =
    await harness.admin`SELECT count(*)::int AS count FROM app.staff_memberships
    WHERE organization_id = ${org.id} AND role = 'owner' AND revoked_at IS NULL`;
  expect(count.count).toBe(1);
});

it('ORG-09 concurrent activation commits one transition and one audit event', async () => {
  const org = await organization();
  await historicalSite(org.id);
  // Two independent clients are needed; the usual runtime max:1 serializes locally.
  const { DatabaseService } =
    await import('../src/database/database.service.js');
  const { ConfigService } = await import('@nestjs/config');

  const second = new DatabaseService(
    new ConfigService({
      DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${harness.port}/${harness.databaseName}`,
    }),
  );
  try {
    const other = new AdminLifecycleService(second, new AdminAuditService(), new PlatformAdminService());
    const outcomes = await Promise.allSettled([
      lifecycle.activate(actor, org.id),
      other.activate(actor, org.id),
    ]);
    expect(
      outcomes.filter((entry) => entry.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejected = outcomes.find((entry) => entry.status === 'rejected');
    expect(
      rejected?.status === 'rejected' &&
        rejected.reason instanceof ConflictException,
    ).toBe(true);
    const [count] =
      await harness.admin`SELECT count(*)::int AS count FROM private.audit_events
      WHERE organization_id = ${org.id} AND event_type = 'organization.activated'`;
    expect(count.count).toBe(1);
    const [stored] = await harness.admin`SELECT status FROM app.organizations WHERE id = ${org.id}`;
    expect(stored.status).toBe('active');
  } finally {
    await second.onModuleDestroy();
  }
});

it('SITE-03/04 existing site creation is denied to runtime Owner and foreign tenant', async () => {
  const org = await organization();
  for (const identity of [owner, customerFixture.provisioningOwner]) {
    const failure = await harness.database
      .withIdentityWrite(identity, (tx) =>
        tx.execute(sql`
      INSERT INTO app.sites (organization_id, name) VALUES (${org.id}, 'Unauthorized site')
    `),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(failure, '42501');
  }
  const [count] =
    await harness.admin`SELECT count(*)::int AS count FROM app.sites WHERE organization_id = ${org.id}`;
  expect(count.count).toBe(0);
});

it('ORG-06 suspended Owner cannot directly reactivate through runtime SQL', async () => {
  const org = await organization();
  await historicalSite(org.id);
  await lifecycle.activate(actor, org.id);
  await lifecycle.suspend(actor, org.id, { reason: 'QA suspension' });
  await expect(
    harness.database.withIdentity(owner, (tx) =>
      tx.execute(sql`
    SELECT status FROM app.organizations WHERE id = ${org.id}
  `),
    ),
  ).resolves.toMatchObject([{ status: 'suspended' }]);
  const failure = await harness.database
    .withIdentityWrite(owner, (tx) =>
      tx.execute(sql`
    UPDATE app.organizations SET status = 'active' WHERE id = ${org.id} RETURNING id
  `),
    )
    .catch((error: unknown) => error);
  // Under RLS the unauthorized UPDATE can either deny the command or see no row.
  if (Array.isArray(failure)) expect(failure).toHaveLength(0);
  else expectDatabaseCode(failure, '42501');
  const [stored] =
    await harness.admin`SELECT status FROM app.organizations WHERE id = ${org.id}`;
  expect(stored.status).toBe('suspended');
});
