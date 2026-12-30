import { ConflictException, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { AdminLifecycleModule } from '../src/admin-lifecycle/admin-lifecycle.module.js';
import { AdminLifecycleService } from '../src/admin-lifecycle/admin-lifecycle.service.js';
import { AdminProvisioningModule } from '../src/admin-provisioning/admin-provisioning.module.js';
import { AnnouncementsModule } from '../src/announcements/announcements.module.js';
import { AuthModule } from '../src/auth/auth.module.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { AuthorizationModule } from '../src/authorization/authorization.module.js';
import { ClosuresModule } from '../src/closures/closures.module.js';
import { DashboardOverviewModule } from '../src/dashboard-overview/dashboard-overview.module.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { GymDetailsModule } from '../src/gym-details/gym-details.module.js';
import { GymExportModule } from '../src/gym-export/gym-export.module.js';
import { GymHistoryModule } from '../src/gym-history/gym-history.module.js';
import { GymSubscriptionsModule } from '../src/gym-subscriptions/gym-subscriptions.module.js';
import { MeModule } from '../src/me/me.module.js';
import { MemberAutoArchiveModule } from '../src/member-auto-archive/member-auto-archive.module.js';
import { MemberImportsModule } from '../src/member-imports/member-imports.module.js';
import { MembersModule } from '../src/members/members.module.js';
import { MembershipDeadlinesModule } from '../src/membership-deadlines/membership-deadlines.module.js';
import { MembershipPlansModule } from '../src/membership-plans/membership-plans.module.js';
import { MembershipsModule } from '../src/memberships/memberships.module.js';
import { MessageTextsModule } from '../src/message-texts/message-texts.module.js';
import { OffersModule } from '../src/offers/offers.module.js';
import { NotificationsModule } from '../src/notifications/notifications.module.js';
import { PaymentsModule } from '../src/payments/payments.module.js';
import { PlatformAdminModule } from '../src/platform-admin/platform-admin.module.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { ProfilePhotosModule } from '../src/profile-photos/profile-photos.module.js';
import { SetupChecklistModule } from '../src/setup-checklist/setup-checklist.module.js';
import { SitesModule } from '../src/sites/sites.module.js';
import { StaffRolesModule } from '../src/staff-roles/staff-roles.module.js';
import { StaffModule } from '../src/staff/staff.module.js';
import { startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { csvRecords, zipEntries } from './support/zip-entries.js';

type Admin = CustomerPostgresHarness['admin'];

const PASSWORD = 'une bonne phrase de passe';
const adminUser = randomUUID();
const CASHIER_PERMISSIONS = [
  'closures.manage',
  'members.archive',
  'members.create',
  'members.move',
  'members.read',
  'members.update',
  'memberships.create',
  'memberships.read',
  'memberships.update',
  'payments.collect',
  'payments.read',
  'payments.summary.read',
  'periods.generate',
  'periods.read',
  'plans.read',
] as const;

type Gym = {
  org: string;
  owner: string;
  manager: string;
  cashier: string;
  limited: string;
  site: string;
  member: string;
  plan: string;
  membership: string;
  announcementIds: {
    untargeted: string;
    site: string;
    role: string;
    people: string;
  };
  ownerNotifications: readonly string[];
  managerNotifications: readonly string[];
};

type CreateGymOptions = {
  status?: 'active' | 'provisioning';
  owner?: string;
};

const passwordChecks = vi.fn<typeof fetch>(async (_url, init) => {
  const { email, password } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
    email: string;
    password: string;
  };
  return password === PASSWORD
    ? Response.json({ user: { id: email.replace('@example.test', '') } })
    : Response.json({ error_code: 'invalid_credentials' }, { status: 400 });
});

async function createGym(admin: Admin, name: string, options: CreateGymOptions = {}): Promise<Gym> {
  const status = options.status ?? 'active';
  const owner = options.owner ?? randomUUID();
  const manager = randomUUID();
  const cashier = randomUUID();
  const limited = randomUUID();
  const org = randomUUID();
  const site = randomUUID();
  const cashierRole = randomUUID();
  const limitedRole = randomUUID();
  const ownerMembership = randomUUID();
  const managerMembership = randomUUID();
  const cashierMembership = randomUUID();
  const limitedMembership = randomUUID();
  const member = randomUUID();
  const secondMember = randomUUID();
  const plan = randomUUID();
  const membership = randomUUID();
  const period = randomUUID();
  const payment = randomUUID();
  const subscription = randomUUID();
  const historyEvent = randomUUID();
  const announcementIds = {
    untargeted: randomUUID(),
    site: randomUUID(),
    role: randomUUID(),
    people: randomUUID(),
  };
  const ownerNotifications = [randomUUID(), randomUUID()] as const;
  const managerNotifications = [randomUUID(), randomUUID()] as const;
  const published = '2026-12-20T10:00:00.000Z';

  await admin`INSERT INTO auth.users(id) VALUES (${owner}), (${manager}), (${cashier}), (${limited})
    ON CONFLICT (id) DO NOTHING`;
  await admin`INSERT INTO app.organizations(id, name, slug, status)
    VALUES (${org}, ${name}, ${`suspension-${org}`}, ${status})`;
  await admin`INSERT INTO app.sites(id, organization_id, name) VALUES (${site}, ${org}, 'Centre')`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
    (${cashierRole}, ${org}, 'Caisse complète', 1),
    (${limitedRole}, ${org}, 'Lecture membres', 1)`;
  for (const permission of CASHIER_PERMISSIONS) {
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES (${cashierRole}, ${permission})`;
  }
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
    VALUES (${limitedRole}, 'members.read')`;
  await admin`INSERT INTO app.staff_memberships(
      id, organization_id, auth_user_id, role, custom_role_id, display_name, contact_email
    ) VALUES
    (${ownerMembership}, ${org}, ${owner}, 'owner', NULL, 'Propriétaire Test', 'owner@example.test'),
    (${managerMembership}, ${org}, ${manager}, 'manager', NULL, 'Gérant Test', 'manager@example.test'),
    (${cashierMembership}, ${org}, ${cashier}, NULL, ${cashierRole}, 'Caisse Test', 'cashier@example.test'),
    (${limitedMembership}, ${org}, ${limited}, NULL, ${limitedRole}, 'Limité Test', 'limited@example.test')`;
  await admin`INSERT INTO app.site_assignments(organization_id, staff_membership_id, site_id) VALUES
    (${org}, ${managerMembership}, ${site}),
    (${org}, ${cashierMembership}, ${site}),
    (${org}, ${limitedMembership}, ${site})`;
  await admin`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, phone, status) VALUES
    (${member}, ${org}, ${site}, 'Membre', 'Un', '+212600000101', 'active'),
    (${secondMember}, ${org}, ${site}, 'Membre', 'Deux', '+212600000102', 'active')`;
  await admin`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
    VALUES (${plan}, ${org}, 'Mensuel', 1, 250)`;
  const offer = randomUUID();
  await admin`INSERT INTO app.offers(id, organization_id, name, audience, reduction, percent_off)
    VALUES (${offer}, ${org}, 'Rentrée', 'all', 'percent', 20)`;
  await admin`INSERT INTO app.offer_plans(organization_id, offer_id, membership_plan_id) VALUES (${org}, ${offer}, ${plan})`;
  await admin`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date)
    VALUES (${membership}, ${org}, ${site}, ${member}, ${plan}, '2026-10-01', '2026-11-01')`;
  await admin`INSERT INTO app.membership_periods(
      id, organization_id, site_id, customer_id, membership_id,
      starts_on, ends_on_exclusive, due_date, price_minor, status
    ) VALUES (
      ${period}, ${org}, ${site}, ${member}, ${membership},
      '2026-10-01', '2026-11-01', '2026-10-01', 25000, 'expected'
    )`;
  await admin`INSERT INTO app.payments(
      id, organization_id, membership_period_id, amount_minor, received_at, recorded_by_auth_user_id, collected_site_id
    ) VALUES (${payment}, ${org}, ${period}, 25000, '2026-10-02T10:00:00.000Z', ${owner}, ${site})`;
  await admin`INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
    VALUES (${org}, ${period}, ${payment})`;
  await admin`INSERT INTO app.organization_cash_settings(organization_id, cash_pin_required)
    VALUES (${org}, false)`;
  await admin`INSERT INTO app.organization_message_texts(organization_id, message, language, body)
    VALUES (${org}, 'welcome', 'fr', 'Bienvenue')`;
  await admin`INSERT INTO app.organization_setup_checklists(organization_id, hidden)
    VALUES (${org}, true)`;
  await admin`INSERT INTO app.gym_subscriptions(id, organization_id, plan_name, starts_at, ends_at)
    VALUES (${subscription}, ${org}, 'Formule test', '2026-10-01T00:00:00.000Z', '2027-10-01T00:00:00.000Z')`;
  await admin`INSERT INTO private.audit_events(
      id, event_type, actor_auth_user_id, organization_id, resource_type, resource_id, metadata, history_category
    ) VALUES (
      ${historyEvent}, 'settings.cash_pin_policy_updated', ${owner}, ${org}, 'cash_settings', ${org}, '{}'::jsonb, 'settings'
    )`;
  await admin`INSERT INTO app.announcements(
      id, organization_id, created_by, title, body, published_at, targeted, audience_kind
    ) VALUES
    (${announcementIds.untargeted}, ${org}, ${ownerMembership}, 'Annonce publique', 'Texte public', ${published}, false, NULL),
    (${announcementIds.site}, ${org}, ${ownerMembership}, 'Annonce site', 'Texte site', ${published}, true, NULL),
    (${announcementIds.role}, ${org}, ${ownerMembership}, 'Annonce rôle', 'Texte rôle', ${published}, true, 'roles'),
    (${announcementIds.people}, ${org}, ${ownerMembership}, 'Annonce équipe', 'Texte équipe', ${published}, true, 'people')`;
  await admin`INSERT INTO app.announcement_sites(organization_id, announcement_id, site_id, published_at, targeted)
    VALUES (${org}, ${announcementIds.site}, ${site}, ${published}, true)`;
  await admin`INSERT INTO app.announcement_roles(organization_id, announcement_id, role_id, published_at, audience_kind)
    VALUES (${org}, ${announcementIds.role}, ${cashierRole}, ${published}, 'roles')`;
  await admin`INSERT INTO app.announcement_people(organization_id, announcement_id, staff_membership_id, published_at, audience_kind)
    VALUES (${org}, ${announcementIds.people}, ${managerMembership}, ${published}, 'people')`;
  await admin`INSERT INTO app.staff_notifications(
      id, organization_id, staff_membership_id, event_key, message, link
    ) VALUES
    (${ownerNotifications[0]}, ${org}, ${ownerMembership}, 'suspension.test.owner1', 'Notification propriétaire 1', '/dashboard/announcements'),
    (${ownerNotifications[1]}, ${org}, ${ownerMembership}, 'suspension.test.owner2', 'Notification propriétaire 2', '/dashboard/announcements'),
    (${managerNotifications[0]}, ${org}, ${managerMembership}, 'suspension.test.manager1', 'Notification gérant 1', '/dashboard/announcements'),
    (${managerNotifications[1]}, ${org}, ${managerMembership}, 'suspension.test.manager2', 'Notification gérant 2', '/dashboard/announcements')`;

  return {
    org,
    owner,
    manager,
    cashier,
    limited,
    site,
    member,
    plan,
    membership,
    announcementIds,
    ownerNotifications,
    managerNotifications,
  };
}

async function snapshotGym(admin: Admin, organizationId: string) {
  const tableRows = async (table: string) => (await admin<{ row: unknown }[]>`
    SELECT to_jsonb(entry) AS row
    FROM ${admin(`app.${table}`)} AS entry
    WHERE organization_id = ${organizationId}
    ORDER BY to_jsonb(entry)::text`).map(({ row }) => row);
  const [organization] = await admin<{ row: unknown }[]>`
    SELECT jsonb_build_object(
      'id', id, 'name', name, 'slug', slug, 'phone', phone, 'email', email,
      'address', address, 'currency', currency, 'timezone', timezone, 'status', status
    ) AS row
    FROM app.organizations WHERE id = ${organizationId}`;
  const rolePermissions = (await admin<{ row: unknown }[]>`
    SELECT to_jsonb(permission) AS row
    FROM app.staff_role_permissions AS permission
    JOIN app.staff_roles AS role ON role.id = permission.staff_role_id
    WHERE role.organization_id = ${organizationId}
    ORDER BY to_jsonb(permission)::text`).map(({ row }) => row);
  return {
    organization: organization?.row ?? null,
    roles: await tableRows('staff_roles'),
    rolePermissions,
    staff: await tableRows('staff_memberships'),
    assignments: await tableRows('site_assignments'),
    sites: await tableRows('sites'),
    customers: await tableRows('customers'),
    plans: await tableRows('membership_plans'),
    offers: await tableRows('offers'),
    offerPlans: await tableRows('offer_plans'),
    memberships: await tableRows('memberships'),
    periods: await tableRows('membership_periods'),
    payments: await tableRows('payments'),
    settlements: await tableRows('period_settlements'),
    paymentLines: await tableRows('payment_lines'),
    replacements: await tableRows('payment_replacements'),
    reversals: await tableRows('payment_reversals'),
    cashMovements: await tableRows('cash_movements'),
    cashSettings: await tableRows('organization_cash_settings'),
    messageTexts: await tableRows('organization_message_texts'),
    setupChecklists: await tableRows('organization_setup_checklists'),
    subscriptions: await tableRows('gym_subscriptions'),
    announcements: await tableRows('announcements'),
    announcementSites: await tableRows('announcement_sites'),
    announcementRoles: await tableRows('announcement_roles'),
    announcementPeople: await tableRows('announcement_people'),
    announcementReads: await tableRows('announcement_reads'),
    notifications: await tableRows('staff_notifications'),
  };
}

function records(files: Map<string, string>, name: string) {
  return csvRecords(files.get(name) ?? '');
}

describe('gym suspension integration', () => {
  let harness: CustomerPostgresHarness;
  let app: INestApplication;
  let admin: Admin;

  beforeAll(async () => {
    vi.stubGlobal('fetch', passwordChecks);
    harness = await startCustomerPostgres({ runtimeConnections: 2, isolation: 'template' });
    admin = harness.admin;
    await admin`INSERT INTO auth.users(id) VALUES (${adminUser})`;
    await admin`INSERT INTO private.platform_admins(auth_user_id) VALUES (${adminUser})`;
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ({
            SUPABASE_URL: 'https://auth.example.test',
            SUPABASE_PUBLISHABLE_KEY: 'synthetic',
            SUPABASE_SECRET_KEY: 'sb_secret_synthetic',
            RBAC_CUSTOM_ROLE_ACTIONS: '*',
            AUTO_ARCHIVE_ENABLED: 'true',
            CRON_SECRET: 'synthetic-cron-secret-1234',
          })],
        }),
        DatabaseModule,
        AuthModule,
        AuthorizationModule,
        AdminProvisioningModule,
        AdminLifecycleModule,
        PlatformAdminModule,
        MeModule,
        AnnouncementsModule,
        ClosuresModule,
        DashboardOverviewModule,
        GymDetailsModule,
        GymExportModule,
        GymHistoryModule,
        GymSubscriptionsModule,
        MemberImportsModule,
        MembersModule,
        MembershipDeadlinesModule,
        MembershipPlansModule,
        MembershipsModule,
        MessageTextsModule,
        NotificationsModule,
        OffersModule,
        PaymentsModule,
        ProfilePhotosModule,
        SetupChecklistModule,
        SitesModule,
        StaffModule,
        StaffRolesModule,
        MemberAutoArchiveModule,
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue(harness.database)
      .overrideProvider(SupabaseJwtService)
      .useValue({
        verify: async (token: string) => ({ id: token, email: `${token}@example.test` }),
      })
      .compile();
    app = module.createNestApplication();
    await app.init();
  }, 180_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    try {
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  function adminCall(method: 'get' | 'post', path: string) {
    const server = request(app.getHttpServer());
    return method === 'get'
      ? server.get(path).set('Authorization', `Bearer ${adminUser}`)
      : server.post(path).set('Authorization', `Bearer ${adminUser}`);
  }

  function customerCall(method: 'get' | 'post', user: string, organizationId: string, path: string) {
    const server = request(app.getHttpServer());
    const call = method === 'get'
      ? server.get(path)
      : server.post(path).set('Idempotency-Key', randomUUID());
    return call
      .set('Authorization', `Bearer ${user}`)
      .set('X-Organization-Id', organizationId);
  }

  async function suspendGym(organizationId: string, reason: string) {
    const response = await adminCall('post', `/v1/admin/organizations/${organizationId}/suspend`)
      .send({ reason })
      .expect(201);
    expect(response.body).toMatchObject({ id: organizationId, status: 'suspended' });
    expect(response.body).not.toHaveProperty('reason');
    return response;
  }

  async function activateGym(organizationId: string) {
    return adminCall('post', `/v1/admin/organizations/${organizationId}/activate`).expect(201);
  }

  async function downloadExport(user: string, organizationId: string) {
    const response = await request(app.getHttpServer())
      .post('/gym-export')
      .set('Authorization', `Bearer ${user}`)
      .set('X-Organization-Id', organizationId)
      .send({ password: PASSWORD })
      .buffer(true)
      .parse((source, done) => {
        const parts: Buffer[] = [];
        source.on('data', (part: Buffer) => parts.push(part));
        source.on('end', () => done(null, Buffer.concat(parts)));
      })
      .expect(200);
    if (!Buffer.isBuffer(response.body)) throw new Error('Expected ZIP export body');
    const files = zipEntries(response.body);
    return { files, text: [...files.values()].join('\n') };
  }

  it('AC1 refuses suspension without a valid reason and leaves the gym active', async () => {
    const gym = await createGym(admin, 'Raison');
    const attempts: Array<{ body?: Record<string, unknown>; message: string }> = [
      { message: 'A suspension reason is required' },
      { body: {}, message: 'A suspension reason is required' },
      { body: { reason: '   ' }, message: 'A suspension reason is required' },
      { body: { reason: 'x'.repeat(501) }, message: 'Suspension reason must be 500 characters or fewer' },
      { body: { reason: 'Motif', extra: true }, message: 'Suspension request accepts only a reason' },
    ];
    for (const attempt of attempts) {
      const call = adminCall('post', `/v1/admin/organizations/${gym.org}/suspend`);
      const response = await (attempt.body === undefined ? call : call.send(attempt.body));
      expect(response.status, attempt.message).toBe(400);
      expect(response.body, attempt.message).toMatchObject({ statusCode: 400, message: attempt.message });
    }
    const [organization] = await admin<{ status: string }[]>`
      SELECT status FROM app.organizations WHERE id = ${gym.org}`;
    expect(organization?.status).toBe('active');
    const auditRows = await admin`
      SELECT 1 FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'organization.suspended'`;
    expect(auditRows).toHaveLength(0);
  });

  it('allows only one concurrent suspension and writes one audit line', async () => {
    const gym = await createGym(admin, 'Double suspension');
    const second = harness.runtimeDatabases[1];
    if (!second) throw new Error('Missing second runtime connection');
    const firstLifecycle = new AdminLifecycleService(harness.database, new AdminAuditService(), new PlatformAdminService());
    const secondLifecycle = new AdminLifecycleService(second, new AdminAuditService(), new PlatformAdminService());
    const outcomes = await Promise.allSettled([
      firstLifecycle.suspend({ id: adminUser }, gym.org, { reason: 'Suspension concurrente' }),
      secondLifecycle.suspend({ id: adminUser }, gym.org, { reason: 'Suspension concurrente' }),
    ]);
    expect(outcomes.filter((entry) => entry.status === 'fulfilled')).toHaveLength(1);
    const fulfilled = outcomes.find((entry) => entry.status === 'fulfilled');
    if (fulfilled?.status === 'fulfilled') {
      expect(fulfilled.value).toMatchObject({ id: gym.org, status: 'suspended' });
    }
    const rejected = outcomes.find((entry) => entry.status === 'rejected');
    expect(rejected?.status === 'rejected' && rejected.reason instanceof ConflictException).toBe(true);
    const [organization] = await admin<{ status: string }[]>`
      SELECT status FROM app.organizations WHERE id = ${gym.org}`;
    expect(organization?.status).toBe('suspended');
    const auditRows = await admin<{ metadata: unknown }[]>`
      SELECT metadata FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'organization.suspended'`;
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]?.metadata).toEqual({
      previousStatus: 'active',
      status: 'suspended',
      reason: 'Suspension concurrente',
    });
  });

  it('AC5 restores roles, assignments, members, payments and settings after reactivation', async () => {
    const gym = await createGym(admin, 'Instantané');
    const before = await snapshotGym(admin, gym.org);
    expect(before.roles).toHaveLength(2);
    expect(before.rolePermissions).toHaveLength(16);
    expect(before.staff).toHaveLength(4);
    expect(before.customers).toHaveLength(2);
    expect(before.payments).toHaveLength(1);
    await suspendGym(gym.org, 'Suspension temporaire');
    await activateGym(gym.org);
    const after = await snapshotGym(admin, gym.org);
    expect(after).toEqual(before);
  });

  it('AC6 refuses a suspended owner trying to activate the gym', async () => {
    const gym = await createGym(admin, 'Propriétaire');
    await suspendGym(gym.org, 'Contrôle');
    const activation = await request(app.getHttpServer())
      .post(`/v1/admin/organizations/${gym.org}/activate`)
      .set('Authorization', `Bearer ${gym.owner}`);
    expect(activation.status).toBe(403);
    expect(activation.body).toMatchObject({
      statusCode: 403,
      message: 'Platform Admin access required',
      error: 'Forbidden',
    });
    const workspace = await request(app.getHttpServer())
      .get(`/v1/admin/organizations/${gym.org}/workspace`)
      .set('Authorization', `Bearer ${gym.owner}`);
    expect(workspace.status).toBe(403);
    expect(workspace.body).toMatchObject({ statusCode: 403, message: 'Platform Admin access required' });
    const [organization] = await admin<{ status: string }[]>`
      SELECT status FROM app.organizations WHERE id = ${gym.org}`;
    expect(organization?.status).toBe('suspended');
  });

  it('AC9 keeps the active gym accessible for a person who also belongs to a suspended gym', async () => {
    const sharedOwner = randomUUID();
    const suspendedGym = await createGym(admin, 'Salle suspendue', { owner: sharedOwner });
    const activeGym = await createGym(admin, 'Salle active', { owner: sharedOwner });
    await suspendGym(suspendedGym.org, 'Suspension partagée');

    const beforeSuspended = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.customers WHERE organization_id = ${suspendedGym.org}`;
    const beforeActive = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.customers WHERE organization_id = ${activeGym.org}`;

    const suspendedRead = await customerCall('get', sharedOwner, suspendedGym.org, '/members').expect(200);
    expect(suspendedRead.body.items).toHaveLength(2);
    const activeRead = await customerCall('get', sharedOwner, activeGym.org, '/members').expect(200);
    expect(activeRead.body.items).toHaveLength(2);

    const refused = await customerCall('post', sharedOwner, suspendedGym.org, '/members')
      .send({ siteId: suspendedGym.site, firstName: 'Interdit', lastName: 'Suspendu' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ statusCode: 409, code: 'ORGANIZATION_NOT_ACTIVE' });

    const created = await customerCall('post', sharedOwner, activeGym.org, '/members')
      .send({ siteId: activeGym.site, firstName: 'Permis', lastName: 'Actif' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ firstName: 'Permis', lastName: 'Actif', siteId: activeGym.site });

    const afterSuspended = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.customers WHERE organization_id = ${suspendedGym.org}`;
    const afterActive = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.customers WHERE organization_id = ${activeGym.org}`;
    expect(afterSuspended[0]?.count).toBe(beforeSuspended[0]?.count);
    expect(afterActive[0]?.count).toBe((beforeActive[0]?.count ?? 0) + 1);
  });

  it('AC11 activates without a body and records an optional trimmed note', async () => {
    const gym = await createGym(admin, 'Réactivation');
    const latestActivatedMetadata = async () => {
      const rows = await admin<{ metadata: unknown }[]>`
        SELECT metadata FROM private.audit_events
        WHERE organization_id = ${gym.org} AND event_type = 'organization.activated'
        ORDER BY created_at DESC, id DESC LIMIT 1`;
      return rows[0]?.metadata;
    };

    await suspendGym(gym.org, 'Première raison');
    const withoutBody = await activateGym(gym.org);
    expect(withoutBody.body).toMatchObject({ id: gym.org, status: 'active' });
    expect(withoutBody.body).not.toHaveProperty('reason');
    expect(await latestActivatedMetadata()).toEqual({ previousStatus: 'suspended', status: 'active' });
    const workspace = await adminCall('get', `/v1/admin/organizations/${gym.org}/workspace`).expect(200);
    expect(workspace.body.suspension).toBeNull();

    await suspendGym(gym.org, 'Deuxième raison');
    const emptyBody = await adminCall('post', `/v1/admin/organizations/${gym.org}/activate`).send({}).expect(201);
    expect(emptyBody.body).toMatchObject({ id: gym.org, status: 'active' });
    expect(await latestActivatedMetadata()).toEqual({ previousStatus: 'suspended', status: 'active' });

    await suspendGym(gym.org, 'Troisième raison');
    const blankNote = await adminCall('post', `/v1/admin/organizations/${gym.org}/activate`)
      .send({ note: '   ' })
      .expect(201);
    expect(blankNote.body).toMatchObject({ id: gym.org, status: 'active' });
    expect(await latestActivatedMetadata()).toEqual({ previousStatus: 'suspended', status: 'active' });

    await suspendGym(gym.org, 'Quatrième raison');
    const noted = await adminCall('post', `/v1/admin/organizations/${gym.org}/activate`)
      .send({ note: '  Retour progressif  ' })
      .expect(201);
    expect(noted.body).toMatchObject({ id: gym.org, status: 'active' });
    expect(await latestActivatedMetadata()).toEqual({
      previousStatus: 'suspended',
      status: 'active',
      note: 'Retour progressif',
    });
  });

  it('keeps reads for owner, manager, cashier and limited roles equal before and after suspension', async () => {
    const gym = await createGym(admin, 'Lectures');
    const readPaths = ['/members', '/payments', '/membership-periods', '/history', '/subscription'] as const;
    const roles = [
      {
        name: 'owner',
        user: gym.owner,
        statuses: {
          '/members': 200,
          '/payments': 200,
          '/membership-periods': 200,
          '/history': 200,
          '/subscription': 200,
        },
      },
      {
        name: 'manager',
        user: gym.manager,
        statuses: {
          '/members': 200,
          '/payments': 200,
          '/membership-periods': 200,
          '/history': 403,
          '/subscription': 403,
        },
      },
      {
        name: 'cashier',
        user: gym.cashier,
        statuses: {
          '/members': 200,
          '/payments': 200,
          '/membership-periods': 200,
          '/history': 403,
          '/subscription': 403,
        },
      },
      {
        name: 'limited',
        user: gym.limited,
        statuses: {
          '/members': 200,
          '/payments': 403,
          '/membership-periods': 403,
          '/history': 403,
          '/subscription': 403,
        },
      },
    ] as const;
    const before = new Map<string, { status: number; body: unknown }>();
    for (const role of roles) {
      for (const path of readPaths) {
        const response = await customerCall('get', role.user, gym.org, path);
        expect(response.status, `${role.name} ${path}`).toBe(role.statuses[path]);
        before.set(`${role.name} ${path}`, { status: response.status, body: response.body });
      }
    }
    await suspendGym(gym.org, 'Suspension lecture');
    for (const role of roles) {
      for (const path of readPaths) {
        const response = await customerCall('get', role.user, gym.org, path);
        expect(response.status, `${role.name} ${path}`).toBe(role.statuses[path]);
        expect(
          { status: response.status, body: response.body },
          `${role.name} ${path} after suspension`,
        ).toEqual(before.get(`${role.name} ${path}`));
      }
    }
  });

  it('keeps notifications readable and markable during suspension while announcements stay hidden', async () => {
    const gym = await createGym(admin, 'Notifications');
    await suspendGym(gym.org, 'Suspension notifications');
    const summaryZeros = { total: 0, unread: 0, importantAnnouncement: null };
    for (const [label, user, notificationIds] of [
      ['owner', gym.owner, gym.ownerNotifications],
      ['manager', gym.manager, gym.managerNotifications],
    ] as const) {
      const list = await customerCall('get', user, gym.org, '/announcements').expect(200);
      expect(list.body, label).toMatchObject({
        ...summaryZeros,
        unreadNotifications: 2,
        items: [],
        notifications: { hasMore: false },
      });
      expect(list.body.notifications.asOf, label).toEqual(expect.any(String));
      expect(list.body.notifications.items, label).toHaveLength(2);
      expect(
        list.body.notifications.items.map((item: { id: string }) => item.id).sort(),
        label,
      ).toEqual([...notificationIds].sort());
      const count = await customerCall('get', user, gym.org, '/announcements/count').expect(200);
      expect(count.body, label).toEqual({ ...summaryZeros, unreadNotifications: 2 });

      const firstId: string = list.body.notifications.items[0].id;
      const marked = await customerCall('post', user, gym.org, `/notifications/${firstId}/read`)
        .send({ read: true })
        .expect(200);
      expect(marked.body, label).toEqual({ id: firstId });
      const until: string = list.body.notifications.asOf;
      const readAll = await customerCall('post', user, gym.org, '/notifications/read-all')
        .send({ until })
        .expect(200);
      expect(readAll.body, label).toEqual({ until });
      const countAfter = await customerCall('get', user, gym.org, '/announcements/count').expect(200);
      expect(countAfter.body, label).toEqual({ ...summaryZeros, unreadNotifications: 0 });
      for (const id of notificationIds) {
        const [row] = await admin<{ read_at: Date | null }[]>`
          SELECT read_at FROM app.staff_notifications WHERE id = ${id}`;
        expect(row?.read_at, label).not.toBeNull();
      }
    }

    const ownerAnnouncements = await harness.database.withIdentity(gym.owner, (tx) =>
      tx.execute(sql`SELECT id FROM app.announcements WHERE organization_id = ${gym.org}`));
    expect(ownerAnnouncements).toHaveLength(4);
    const ownerTargets = await harness.database.withIdentity(gym.owner, async (tx) => ({
      sites: await tx.execute(sql`SELECT announcement_id FROM app.announcement_sites`),
      roles: await tx.execute(sql`SELECT announcement_id FROM app.announcement_roles`),
      people: await tx.execute(sql`SELECT announcement_id FROM app.announcement_people`),
    }));
    expect(ownerTargets.sites).toHaveLength(1);
    expect(ownerTargets.roles).toHaveLength(1);
    expect(ownerTargets.people).toHaveLength(1);
    const managerAnnouncements = await harness.database.withIdentity(gym.manager, (tx) =>
      tx.execute(sql`SELECT id FROM app.announcements`));
    expect(managerAnnouncements).toHaveLength(0);
    const managerTargets = await harness.database.withIdentity(gym.manager, async (tx) => ({
      sites: await tx.execute(sql`SELECT announcement_id FROM app.announcement_sites`),
      roles: await tx.execute(sql`SELECT announcement_id FROM app.announcement_roles`),
      people: await tx.execute(sql`SELECT announcement_id FROM app.announcement_people`),
    }));
    expect(managerTargets.sites).toHaveLength(0);
    expect(managerTargets.roles).toHaveLength(0);
    expect(managerTargets.people).toHaveLength(0);

    const announcementRead = await customerCall(
      'post',
      gym.owner,
      gym.org,
      `/announcements/${gym.announcementIds.untargeted}/read`,
    ).send({ read: true });
    expect(announcementRead.status).toBe(409);
    expect(announcementRead.body).toMatchObject({ statusCode: 409, code: 'ORGANIZATION_NOT_ACTIVE' });
    const publish = await customerCall('post', gym.owner, gym.org, '/announcements')
      .send({ title: 'Interdit', body: 'Message', priority: 'normal', audience: { kind: 'everyone' } });
    expect(publish.status).toBe(409);
    expect(publish.body).toMatchObject({ statusCode: 409, code: 'ORGANIZATION_NOT_ACTIVE' });
    const [reads] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.announcement_reads WHERE organization_id = ${gym.org}`;
    expect(reads?.count).toBe(0);
  });

  it('refuses announcement and notification routes for a provisioning gym', async () => {
    const gym = await createGym(admin, 'Préparation', { status: 'provisioning' });
    for (const path of ['/announcements', '/announcements/count']) {
      const response = await customerCall('get', gym.owner, gym.org, path);
      expect(response.status, path).toBe(409);
      expect(response.body, path).toMatchObject({ statusCode: 409, code: 'ORGANIZATION_NOT_ACTIVE' });
    }
    const markOne = await customerCall(
      'post',
      gym.owner,
      gym.org,
      `/notifications/${randomUUID()}/read`,
    ).send({ read: true });
    expect(markOne.status).toBe(409);
    expect(markOne.body).toMatchObject({ statusCode: 409, code: 'ORGANIZATION_NOT_ACTIVE' });
    const markAll = await customerCall('post', gym.owner, gym.org, '/notifications/read-all')
      .send({ until: '2030-01-01T00:00:00.000Z' });
    expect(markAll.status).toBe(409);
    expect(markAll.body).toMatchObject({ statusCode: 409, code: 'ORGANIZATION_NOT_ACTIVE' });
  });

  it('AC7 exports a suspended gym with the same announcement rows and without the reason', async () => {
    const gym = await createGym(admin, 'Export suspendu');
    const before = await downloadExport(gym.owner, gym.org);
    const beforeAnnouncements = records(before.files, 'annonces.csv');
    expect(beforeAnnouncements).toHaveLength(4);
    await suspendGym(gym.org, 'Motif export secret');
    const after = await downloadExport(gym.owner, gym.org);
    expect(records(after.files, 'salle.csv')).toMatchObject([{ Nom: 'Export suspendu', État: 'Suspendue' }]);
    const afterAnnouncements = records(after.files, 'annonces.csv');
    expect(afterAnnouncements).toEqual(beforeAnnouncements);
    expect(
      afterAnnouncements.map((row) => [row['Titre'], row['Destinataires']]).sort(),
    ).toEqual([
      ['Annonce équipe', 'Gérant Test'],
      ['Annonce publique', 'Toute l’équipe'],
      ['Annonce rôle', 'Caisse complète'],
      ['Annonce site', 'Centre'],
    ].sort());
    expect(after.files.has('membres.csv')).toBe(true);
    expect(after.files.has('paiements.csv')).toBe(true);
    expect(after.text).not.toContain('Motif export secret');
    const history = await customerCall('get', gym.owner, gym.org, '/history').expect(200);
    expect(history.body.items.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(history.body)).not.toContain('Motif export secret');
  });

  it('AC12 keeps the reason private and refuses foreign or non-admin access', async () => {
    const gym = await createGym(admin, 'Privée');
    const other = await createGym(admin, 'Voisine');
    await suspendGym(gym.org, 'Motif strictement privé');

    const workspace = await adminCall('get', `/v1/admin/organizations/${gym.org}/workspace`).expect(200);
    expect(workspace.body.suspension).toEqual({
      reason: 'Motif strictement privé',
      suspendedAt: expect.any(String),
      suspendedBy: adminUser,
    });

    for (const identity of [gym.owner, gym.manager, gym.cashier, gym.limited, other.owner, other.manager]) {
      const rows = await harness.database.withIdentity(identity, (tx) => tx.execute(sql`
        SELECT reason, suspended_at, suspended_by FROM private.admin_gym_suspension(${gym.org}::uuid)`));
      expect(rows, identity).toHaveLength(0);
    }
    const adminRows = await harness.database.withIdentity(adminUser, (tx) => tx.execute(sql`
      SELECT reason, suspended_by, suspended_at IS NOT NULL AS has_time
      FROM private.admin_gym_suspension(${gym.org}::uuid)`));
    expect(adminRows).toEqual([{
      reason: 'Motif strictement privé',
      suspended_by: adminUser,
      has_time: true,
    }]);
    const ownerAudit = await harness.database.withIdentity(gym.owner, (tx) => tx.execute(sql`
      SELECT metadata FROM private.audit_events
      WHERE organization_id = ${gym.org}::uuid AND event_type = 'organization.suspended'`));
    expect(ownerAudit).toHaveLength(0);

    const beforeForeign = await snapshotGym(admin, gym.org);
    for (const [user, path] of [
      [other.owner, '/members'],
      [other.manager, '/members'],
      [other.owner, '/payments'],
      [gym.limited, '/payments'],
    ] as const) {
      const response = await customerCall('get', user, gym.org, path);
      expect(response.status, `${user} ${path}`).toBe(403);
      expect(response.body, `${user} ${path}`).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    }
    for (const user of [other.owner, other.manager, gym.limited]) {
      const response = await customerCall('post', user, gym.org, '/members')
        .send({ siteId: gym.site, firstName: 'Autre', lastName: 'Salle' });
      expect(response.status, user).toBe(403);
      expect(response.body, user).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    }
    const foreignActivation = await request(app.getHttpServer())
      .post(`/v1/admin/organizations/${gym.org}/activate`)
      .set('Authorization', `Bearer ${other.owner}`);
    expect(foreignActivation.status).toBe(403);
    expect(await snapshotGym(admin, gym.org)).toEqual(beforeForeign);

    const exported = await downloadExport(gym.owner, gym.org);
    expect(exported.text).not.toContain('Motif strictement privé');
    const history = await customerCall('get', gym.owner, gym.org, '/history').expect(200);
    expect(history.body.items.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(history.body)).not.toContain('Motif strictement privé');
    const [organization] = await admin<{ status: string }[]>`
      SELECT status FROM app.organizations WHERE id = ${gym.org}`;
    expect(organization?.status).toBe('suspended');
  });
});
