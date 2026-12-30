import { type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdminLifecycleModule } from '../src/admin-lifecycle/admin-lifecycle.module.js';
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
import { NotificationsModule } from '../src/notifications/notifications.module.js';
import { PaymentsModule } from '../src/payments/payments.module.js';
import { addCalendarDays, calendarAnniversary } from '../src/payments/calendar.js';
import { PlatformAdminModule } from '../src/platform-admin/platform-admin.module.js';
import { ProfilePhotosModule } from '../src/profile-photos/profile-photos.module.js';
import { SetupChecklistModule } from '../src/setup-checklist/setup-checklist.module.js';
import { SitesModule } from '../src/sites/sites.module.js';
import { StaffRolesModule } from '../src/staff-roles/staff-roles.module.js';
import { StaffModule } from '../src/staff/staff.module.js';
import { startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { forbiddenBody, memberApi, notFoundBody } from './support/member-rbac-support.js';
import { overviewSections } from './support/overview-sections.js';
import { csvRecords, zipEntries } from './support/zip-entries.js';

type Admin = CustomerPostgresHarness['admin'];
type SiteName = 'casa' | 'rabat';

const PASSWORD = 'une bonne phrase de passe test';
const passwordChecks = vi.fn<typeof fetch>(async (_url, init) => {
  const payload: { email: string; password: string } = JSON.parse(
    typeof init?.body === 'string' ? init.body : '{}',
  );
  return payload.password === PASSWORD
    ? Response.json({ user: { id: payload.email.replace('@example.test', '') } })
    : Response.json({ error_code: 'invalid_credentials' }, { status: 400 });
});

const LATER_PERMISSIONS = [
  'members.read',
  'members.create',
  'plans.read',
  'memberships.read',
  'memberships.create',
  'periods.read',
  'periods.generate',
] as const;

type StaffConfig = {
  role: 'manager' | 'owner' | 'custom';
  permissions: readonly string[];
  site: SiteName;
  revoked: boolean;
};

const STAFF_NAMES = ['manager', 'cashier', 'desk', 'memberDesk', 'rabatDesk', 'revokedOwner'] as const;
type StaffName = (typeof STAFF_NAMES)[number];
const STAFF: Record<StaffName, StaffConfig> = {
  manager: { role: 'manager', permissions: [], site: 'casa', revoked: false },
  cashier: {
    role: 'custom',
    permissions: [...LATER_PERMISSIONS, 'payments.read', 'payments.collect', 'payments.summary.read'],
    site: 'casa',
    revoked: false,
  },
  desk: { role: 'custom', permissions: LATER_PERMISSIONS, site: 'casa', revoked: false },
  memberDesk: {
    role: 'custom',
    permissions: ['members.read', 'members.create', 'plans.read'],
    site: 'casa',
    revoked: false,
  },
  rabatDesk: { role: 'custom', permissions: LATER_PERMISSIONS, site: 'rabat', revoked: false },
  revokedOwner: { role: 'owner', permissions: [], site: 'casa', revoked: true },
};

let phoneSequence = 0;
const nextPhone = () => {
  phoneSequence += 1;
  return `+2126${String(10000000 + phoneSequence).padStart(8, '0')}`;
};

async function createGym(admin: Admin, name = 'Coverage gym') {
  const org = randomUUID();
  const owner = randomUUID();
  const sites: Record<SiteName, string> = { casa: randomUUID(), rabat: randomUUID() };
  const plans = {
    paid: randomUUID(),
    free: randomUUID(),
    archived: randomUUID(),
    other: randomUUID(),
  };
  await admin`INSERT INTO auth.users(id) VALUES (${owner})`;
  await admin`INSERT INTO app.organizations(id, name, slug, status)
    VALUES (${org}, ${name}, ${`coverage-${org}`}, 'active')`;
  await admin`INSERT INTO app.sites(id, organization_id, name)
    VALUES (${sites.casa}, ${org}, 'Casa'), (${sites.rabat}, ${org}, 'Rabat')`;
  await admin`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price, is_active)
    VALUES
      (${plans.paid}, ${org}, 'Mensuel', 1, 200, true),
      (${plans.free}, ${org}, 'Offert', 1, 0, true),
      (${plans.archived}, ${org}, 'Ancien', 1, 200, false),
      (${plans.other}, ${org}, 'Boxe', 1, 300, true)`;
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, display_name, contact_email)
    VALUES (${randomUUID()}, ${org}, ${owner}, 'owner', 'Karim Alaoui', ${`${owner}@example.test`})`;
  const staff: Record<StaffName, string> = {
    manager: '',
    cashier: '',
    desk: '',
    memberDesk: '',
    rabatDesk: '',
    revokedOwner: '',
  };
  for (const staffName of STAFF_NAMES) {
    const spec = STAFF[staffName];
    const person = randomUUID();
    const membership = randomUUID();
    staff[staffName] = person;
    await admin`INSERT INTO auth.users(id) VALUES (${person})`;
    if (spec.role === 'custom') {
      const role = randomUUID();
      await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
        VALUES (${role}, ${org}, ${staffName}, 1)`;
      await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
        SELECT ${role}, unnest(string_to_array(${spec.permissions.join(',')}, ','))`;
      await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, custom_role_id)
        VALUES (${membership}, ${org}, ${person}, ${role})`;
    } else {
      await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, revoked_at)
        VALUES (${membership}, ${org}, ${person}, ${spec.role}, ${spec.revoked ? new Date() : null})`;
    }
    await admin`INSERT INTO app.site_assignments(organization_id, staff_membership_id, site_id)
      VALUES (${org}, ${membership}, ${sites[spec.site]})`;
  }
  return { org, owner, sites, plans, staff };
}
type Gym = Awaited<ReturnType<typeof createGym>>;

type CustomerSpec = {
  site?: SiteName;
  status?: 'active' | 'inactive';
  archived?: boolean;
  firstName?: string;
  lastName?: string;
  fullName?: string;
};

type FixtureMember = {
  id: string;
  memberCode: number;
  fullName: string;
  siteId: string;
};

const addMembers = async (admin: Admin, gym: Gym, specs: readonly CustomerSpec[]): Promise<FixtureMember[]> => {
  const records = specs.map((spec, index) => {
    const firstName = spec.firstName ?? 'Membre';
    const lastName = spec.lastName ?? `${index + 1}`;
    return {
      id: randomUUID(),
      site_id: gym.sites[spec.site ?? 'casa'],
      full_name: spec.fullName ?? `${firstName} ${lastName}`,
      first_name: firstName,
      last_name: lastName,
      phone: nextPhone(),
      status: spec.status ?? 'active',
      archived: spec.archived ?? false,
    };
  });
  const inserted = await admin<FixtureMember[]>`
    INSERT INTO app.customers(
      id, organization_id, site_id, full_name, first_name, last_name, phone, status, archived_at
    )
    SELECT
      item.id::uuid, ${gym.org}::uuid, item.site_id::uuid, item.full_name, item.first_name, item.last_name,
      item.phone, item.status, CASE WHEN item.archived THEN now() ELSE NULL END
    FROM jsonb_to_recordset(${admin.json(records)})
      AS item(
        id text, site_id text, full_name text, first_name text, last_name text,
        phone text, status text, archived boolean
      )
    RETURNING id, member_code AS "memberCode", full_name AS "fullName", site_id AS "siteId"`;
  return inserted.sort((left, right) => left.memberCode - right.memberCode || left.id.localeCompare(right.id));
};

const addMember = async (admin: Admin, gym: Gym, spec: CustomerSpec = {}) => {
  const [member] = await addMembers(admin, gym, [spec]);
  if (!member) throw new Error('Member fixture was not inserted');
  return member;
};

type MembershipSeed = {
  startDate: string;
  endDate: string;
  status?: 'active' | 'expired' | 'cancelled' | 'suspended';
  planId?: string;
  site?: SiteName;
  imported?: boolean;
};

const seedMembership = async (
  admin: Admin,
  gym: Gym,
  customerId: string,
  options: MembershipSeed,
): Promise<string> => {
  const membershipId = randomUUID();
  await admin`INSERT INTO app.memberships(
      id, organization_id, site_id, customer_id, membership_plan_id,
      start_date, end_date, status, imported_from_file
    ) VALUES (
      ${membershipId}, ${gym.org}, ${gym.sites[options.site ?? 'casa']}, ${customerId},
      ${options.planId ?? gym.plans.paid}, ${options.startDate}::date, ${options.endDate}::date,
      ${options.status ?? 'active'}, ${options.imported ?? false}
    )`;
  return membershipId;
};

type PeriodSeed = {
  startsOn: string;
  endsOnExclusive: string;
  dueDate?: string;
  priceMinor?: number;
  status?: 'expected' | 'exempt' | 'cancelled';
  site?: SiteName;
};

const seedPeriod = async (
  admin: Admin,
  gym: Gym,
  memberId: string,
  membershipId: string,
  options: PeriodSeed,
): Promise<string> => {
  const periodId = randomUUID();
  await admin`INSERT INTO app.membership_periods(
      id, organization_id, site_id, customer_id, membership_id,
      starts_on, ends_on_exclusive, due_date, price_minor, status
    ) VALUES (
      ${periodId}, ${gym.org}, ${gym.sites[options.site ?? 'casa']}, ${memberId}, ${membershipId},
      ${options.startsOn}::date, ${options.endsOnExclusive}::date,
      ${options.dueDate ?? options.startsOn}::date, ${options.priceMinor ?? 20000},
      ${options.status ?? 'expected'}
    )`;
  return periodId;
};

type MembershipRow = {
  id: string;
  customerId: string;
  siteId: string;
  planId: string;
  startDate: string;
  endDate: string;
  status: string;
  imported: boolean;
};

const membershipRows = (admin: Admin, gym: Gym) => admin<MembershipRow[]>`
  SELECT id, customer_id AS "customerId", site_id AS "siteId", membership_plan_id AS "planId",
    start_date::text AS "startDate", end_date::text AS "endDate", status,
    imported_from_file AS "imported"
  FROM app.memberships
  WHERE organization_id = ${gym.org}
  ORDER BY customer_id, created_at, id`;

type PeriodRow = {
  id: string;
  membershipId: string;
  customerId: string;
  startsOn: string;
  endsOnExclusive: string;
  dueDate: string;
  priceMinor: string;
  status: string;
  origin: string;
};

const periodRows = (admin: Admin, gym: Gym) => admin<PeriodRow[]>`
  SELECT id, membership_id AS "membershipId", customer_id AS "customerId",
    starts_on::text AS "startsOn", ends_on_exclusive::text AS "endsOnExclusive",
    due_date::text AS "dueDate", price_minor::text AS "priceMinor", status, origin
  FROM app.membership_periods
  WHERE organization_id = ${gym.org}
  ORDER BY customer_id, starts_on, id`;

type ProtectedMember = {
  id: string;
  memberCode: string;
  fullName: string;
  siteId: string;
  reason: 'archived' | 'inactive' | 'covered';
  coveredUntil: string | null;
};

type CoveragePreview = {
  selected: number;
  change: string[];
  protected: ProtectedMember[];
  missing: number;
  plan: { id: string; name: string };
  endDate: string;
};

type CoverageChanged = {
  state: 'changed';
  change: string[];
  protected: ProtectedMember[];
  missing: number;
};

type CoverageAssigned = {
  state: 'assigned';
  count: number;
};

type CoverageHistoryItem = {
  action: string;
  category: string;
  siteId: string | null;
  actor: { authUserId: string; name: string | null } | null;
  member: unknown;
  target: { type: string; id: string; name: string | null };
  coverageBatch: { planName: string; endDate: string; count: number } | null;
};

const today = async (admin: Admin) => {
  const [row] = await admin<{ day: string }[]>`
    SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date::text AS day`;
  if (!row) throw new Error('Today fixture query returned no row');
  return row.day;
};

const counts = async (admin: Admin, gym: Gym) => {
  const [row] = await admin<{
    members: number;
    memberships: number;
    periods: number;
    payments: number;
    events: number;
    requests: number;
  }[]>`
    SELECT
      (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS members,
      (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${gym.org}) AS memberships,
      (SELECT count(*)::int FROM app.membership_periods WHERE organization_id = ${gym.org}) AS periods,
      (SELECT count(*)::int FROM app.payments WHERE organization_id = ${gym.org}) AS payments,
      (SELECT count(*)::int FROM private.audit_events WHERE organization_id = ${gym.org}) AS events,
      (SELECT count(*)::int FROM private.idempotency_requests WHERE organization_id = ${gym.org}) AS requests`;
  if (!row) throw new Error('Counts fixture query returned no row');
  return row;
};

const coverageHistory = async (app: INestApplication, gym: Gym): Promise<CoverageHistoryItem[]> => {
  const response = await memberApi(app, gym.owner, gym.org)
    .get('/history?category=membership&limit=25')
    .expect(200);
  const items: CoverageHistoryItem[] = response.body.items;
  return items.filter(({ action }) => action === 'membership.coverage_assigned');
};

const exportArchive = async (app: INestApplication, gym: Gym) => {
  const response = await memberApi(app, gym.owner, gym.org)
    .post('/gym-export')
    .send({ password: PASSWORD })
    .buffer(true)
    .parse((source, done) => {
      const parts: Buffer[] = [];
      source.on('data', (part: Buffer) => parts.push(part));
      source.on('end', () => done(null, Buffer.concat(parts)));
    })
    .expect(200);
  const archive: Buffer = response.body;
  return zipEntries(archive);
};

const exportHistoryRows = async (app: INestApplication, gym: Gym) => {
  const files = await exportArchive(app, gym);
  return csvRecords(files.get('historique.csv') ?? '');
};

type CallOptions = {
  user?: string;
  key?: string | null;
  target?: INestApplication;
  org?: string;
};

const preview = (
  app: INestApplication,
  gym: Gym,
  body: object,
  options: Omit<CallOptions, 'key'> = {},
) => {
  const { user = gym.owner, target = app, org = gym.org } = options;
  return memberApi(target, user, org).post('/memberships/coverage-batch/preview').send(body);
};

const assign = (
  app: INestApplication,
  gym: Gym,
  body: object,
  options: CallOptions = {},
) => {
  const { user = gym.owner, key = randomUUID(), target = app, org = gym.org } = options;
  const call = memberApi(target, user, org).post('/memberships/coverage-batch');
  return (key === null ? call : call.set('Idempotency-Key', key)).send(body);
};

describe('bulk coverage on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: Admin;
  let app: INestApplication;
  let secondApp: INestApplication;
  let database: DatabaseService;

  beforeAll(async () => {
    vi.stubGlobal('fetch', passwordChecks);
    harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 2 });
    admin = harness.admin;
    database = harness.runtimeDatabases[0];
    const verifyJwt = async (token: string) => ({ id: token, email: `${token}@example.test` });
    const buildApp = async (targetDatabase: DatabaseService) => {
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
        .useValue(targetDatabase)
        .overrideProvider(SupabaseJwtService)
        .useValue({ verify: verifyJwt })
        .compile();
      const target = module.createNestApplication();
      await target.init();
      return target;
    };
    app = await buildApp(database);
    secondApp = await buildApp(harness.runtimeDatabases[1]);
  }, 180_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    try {
      await app?.close();
      await secondApp?.close();
    } finally {
      await harness?.close();
    }
  });

  it('AC1 previews 40 selected members into 37 changes and 3 protected, then saves, records history and exports', async () => {
    const gym = await createGym(admin);
    const day = await today(admin);
    const endDate = addCalendarDays(day, 120);
    const created = await addMembers(admin, gym, [
      ...Array.from({ length: 37 }, (_, index) => ({
        firstName: 'Change',
        lastName: `Membre ${index + 1}`,
      })),
      { firstName: 'Couvert', lastName: 'Membre' },
      { firstName: 'Archive', lastName: 'Membre', archived: true },
      { firstName: 'Inactif', lastName: 'Membre', status: 'inactive' },
    ]);
    const byName = new Map(created.map((member) => [member.fullName, member]));
    const covered = byName.get('Couvert Membre');
    const archived = byName.get('Archive Membre');
    const inactive = byName.get('Inactif Membre');
    if (!covered || !archived || !inactive) throw new Error('Missing AC1 protected member fixture');
    const protectedUntil = addCalendarDays(day, 30);
    await seedMembership(admin, gym, covered.id, { startDate: day, endDate: protectedUntil });
    const changeMembers = created.filter((member) => member.fullName.startsWith('Change '));
    const expectedChange = changeMembers.map((member) => member.id);
    const expectedProtected: ProtectedMember[] = [
      {
        id: covered.id,
        memberCode: String(covered.memberCode),
        fullName: 'Couvert Membre',
        siteId: gym.sites.casa,
        reason: 'covered',
        coveredUntil: protectedUntil,
      },
      {
        id: archived.id,
        memberCode: String(archived.memberCode),
        fullName: 'Archive Membre',
        siteId: gym.sites.casa,
        reason: 'archived',
        coveredUntil: null,
      },
      {
        id: inactive.id,
        memberCode: String(inactive.memberCode),
        fullName: 'Inactif Membre',
        siteId: gym.sites.casa,
        reason: 'inactive',
        coveredUntil: null,
      },
    ].sort((left, right) => Number(left.memberCode) - Number(right.memberCode));

    const selectedIds = created.map((member) => member.id);
    const previewResponse = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate,
      selection: { memberIds: selectedIds },
    }).expect(200);
    expect(previewResponse.headers['cache-control']).toContain('no-store');
    const previewResult: CoveragePreview = previewResponse.body;
    expect(previewResult).toEqual({
      selected: 40,
      change: expectedChange,
      protected: expectedProtected,
      missing: 0,
      plan: { id: gym.plans.paid, name: 'Mensuel' },
      endDate,
    });

    const missingPreviewResponse = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate,
      selection: { memberIds: [changeMembers[0]!.id, randomUUID()] },
    }).expect(200);
    const missingPreview: CoveragePreview = missingPreviewResponse.body;
    expect(missingPreview).toMatchObject({
      selected: 2,
      change: [changeMembers[0]!.id],
      protected: [],
      missing: 1,
    });

    const saveResponse = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate,
      memberIds: expectedChange,
    }).expect(200);
    expect(saveResponse.headers['cache-control']).toContain('no-store');
    const saved: CoverageAssigned = saveResponse.body;
    expect(saved).toEqual({ state: 'assigned', count: 37 });

    const rows = await membershipRows(admin, gym);
    expect(rows).toHaveLength(38);
    const assignedRows = rows.filter((row) => expectedChange.includes(row.customerId));
    expect(assignedRows).toHaveLength(37);
    for (const row of assignedRows) {
      expect(row).toMatchObject({
        siteId: gym.sites.casa,
        planId: gym.plans.paid,
        startDate: day,
        endDate,
        status: 'active',
        imported: true,
      });
    }
    expect(rows.filter((row) => row.customerId === covered.id)).toEqual([
      expect.objectContaining({
        customerId: covered.id,
        siteId: gym.sites.casa,
        planId: gym.plans.paid,
        startDate: day,
        endDate: protectedUntil,
        status: 'active',
        imported: false,
      }),
    ]);
    expect(rows.some((row) => row.customerId === archived.id || row.customerId === inactive.id)).toBe(false);
    expect(await counts(admin, gym)).toMatchObject({
      members: 40,
      memberships: 38,
      periods: 0,
      payments: 0,
      events: 1,
      requests: 1,
    });

    const history = await coverageHistory(app, gym);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      action: 'membership.coverage_assigned',
      category: 'membership',
      siteId: gym.sites.casa,
      actor: { authUserId: gym.owner, name: 'Karim Alaoui' },
      member: null,
      target: { type: 'membership_plan', id: gym.plans.paid, name: 'Mensuel' },
      coverageBatch: { planName: 'Mensuel', endDate, count: 37 },
    });

    const exported = (await exportHistoryRows(app, gym))
      .filter((row) => row.Action === 'Formule donnée à plusieurs membres');
    expect(exported).toEqual([
      expect.objectContaining({
        'Catégorie': 'Abonnements',
        'Action': 'Formule donnée à plusieurs membres',
        'Fait par': 'Karim Alaoui',
        'Site': 'Casa',
        'Élément': 'Mensuel',
        'Détails': `Formule : Mensuel ; Fin : ${endDate} ; Membres : 37`,
      }),
    ]);
  });

  it('AC2 protects a member paid between preview and save, writes nothing, then saves the new list with the same key', async () => {
    const gym = await createGym(admin, 'AC2 payment');
    const day = await today(admin);
    const endDate = addCalendarDays(day, 60);
    const members = await addMembers(admin, gym, [
      { firstName: 'Paye', lastName: 'Membre' },
      { firstName: 'Reste', lastName: 'Membre' },
    ]);
    const paid = members[0]!;
    const remaining = members[1]!;
    const previewResponse = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate,
      selection: { memberIds: [paid.id, remaining.id] },
    }).expect(200);
    const firstPreview: CoveragePreview = previewResponse.body;
    expect(firstPreview.change).toEqual([paid.id, remaining.id]);

    const recordEnd = addCalendarDays(calendarAnniversary(day, 1), -1);
    const recorded = await memberApi(app, gym.owner, gym.org)
      .post('/memberships/record')
      .set('Idempotency-Key', randomUUID())
      .send({
        memberId: paid.id,
        siteId: gym.sites.casa,
        planId: gym.plans.paid,
        startDate: day,
        endDate: recordEnd,
        price: '200.00',
        payment: 'cash',
      })
      .expect(201);
    expect(recorded.body.receipt).not.toBeNull();

    const before = await counts(admin, gym);
    const key = randomUUID();
    const changedResponse = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate,
      memberIds: firstPreview.change,
    }, { key }).expect(200);
    const changed: CoverageChanged = changedResponse.body;
    expect(changed).toEqual({
      state: 'changed',
      change: [remaining.id],
      protected: [
        expect.objectContaining({
          id: paid.id,
          memberCode: String(paid.memberCode),
          fullName: 'Paye Membre',
          siteId: gym.sites.casa,
          reason: 'covered',
          coveredUntil: recordEnd,
        }),
      ],
      missing: 0,
    });
    expect(await counts(admin, gym)).toEqual(before);

    const savedResponse = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate,
      memberIds: [remaining.id],
    }, { key }).expect(200);
    const saved: CoverageAssigned = savedResponse.body;
    expect(saved).toEqual({ state: 'assigned', count: 1 });
    const rows = await membershipRows(admin, gym);
    expect(rows.filter((row) => row.customerId === paid.id)).toHaveLength(1);
    expect(rows.filter((row) => row.customerId === remaining.id)).toEqual([
      expect.objectContaining({
        siteId: gym.sites.casa,
        planId: gym.plans.paid,
        startDate: day,
        endDate,
        status: 'active',
        imported: true,
      }),
    ]);
    expect(rows.some((row) => row.customerId === paid.id && row.imported)).toBe(false);
    const history = await coverageHistory(app, gym);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      siteId: gym.sites.casa,
      coverageBatch: { planName: 'Mensuel', endDate, count: 1 },
    });
  });

  it('AC2 protects a member renewed between preview and save, writes nothing, then saves the new list with the same key', async () => {
    const gym = await createGym(admin, 'AC2 renewal');
    const day = await today(admin);
    const endDate = addCalendarDays(day, 60);
    const members = await addMembers(admin, gym, [
      { firstName: 'Renouvele', lastName: 'Membre' },
      { firstName: 'Reste', lastName: 'Membre' },
    ]);
    const renewedMember = members[0]!;
    const remaining = members[1]!;
    const oldStart = addCalendarDays(day, -30);
    const oldEnd = addCalendarDays(day, -1);
    const oldMembership = await seedMembership(admin, gym, renewedMember.id, {
      startDate: oldStart,
      endDate: oldEnd,
    });
    const previewResponse = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate,
      selection: { memberIds: [renewedMember.id, remaining.id] },
    }).expect(200);
    const firstPreview: CoveragePreview = previewResponse.body;
    expect(firstPreview.change).toEqual([renewedMember.id, remaining.id]);

    const renewalEnd = addCalendarDays(calendarAnniversary(day, 1), -1);
    const renewed = await memberApi(app, gym.owner, gym.org)
      .post(`/membership-deadlines/${oldMembership}/renewal`)
      .set('Idempotency-Key', randomUUID())
      .send({
        planId: gym.plans.paid,
        startDate: day,
        endDate: renewalEnd,
        price: '200.00',
        payment: 'later',
      })
      .expect(201);
    expect(renewed.body.receipt).toBeNull();

    const before = await counts(admin, gym);
    const key = randomUUID();
    const changedResponse = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate,
      memberIds: firstPreview.change,
    }, { key }).expect(200);
    const changed: CoverageChanged = changedResponse.body;
    expect(changed).toEqual({
      state: 'changed',
      change: [remaining.id],
      protected: [
        expect.objectContaining({
          id: renewedMember.id,
          memberCode: String(renewedMember.memberCode),
          fullName: 'Renouvele Membre',
          siteId: gym.sites.casa,
          reason: 'covered',
          coveredUntil: renewalEnd,
        }),
      ],
      missing: 0,
    });
    expect(await counts(admin, gym)).toEqual(before);

    const savedResponse = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate,
      memberIds: [remaining.id],
    }, { key }).expect(200);
    const saved: CoverageAssigned = savedResponse.body;
    expect(saved).toEqual({ state: 'assigned', count: 1 });
    const rows = await membershipRows(admin, gym);
    const renewedRows = rows.filter((row) => row.customerId === renewedMember.id);
    expect(renewedRows).toHaveLength(2);
    expect(renewedRows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: oldMembership,
        startDate: oldStart,
        endDate: oldEnd,
        imported: false,
      }),
      expect.objectContaining({
        startDate: day,
        endDate: renewalEnd,
        imported: false,
      }),
    ]));
    expect(renewedRows.some((row) => row.imported)).toBe(false);
    expect(rows.filter((row) => row.customerId === remaining.id)).toEqual([
      expect.objectContaining({
        startDate: day,
        endDate,
        status: 'active',
        imported: true,
      }),
    ]);
    const history = await coverageHistory(app, gym);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      siteId: gym.sites.casa,
      coverageBatch: { planName: 'Mensuel', endDate, count: 1 },
    });
  });

  it('AC2 protects an imported member corrected between preview and save, writes nothing, then saves the new list with the same key', async () => {
    const gym = await createGym(admin, 'AC2 import');
    const day = await today(admin);
    const endDate = addCalendarDays(day, 60);
    const members = await addMembers(admin, gym, [
      { firstName: 'Importe', lastName: 'Membre' },
      { firstName: 'Reste', lastName: 'Membre' },
    ]);
    const importedMember = members[0]!;
    const remaining = members[1]!;
    const oldEnd = addCalendarDays(day, -1);
    const importedMembership = await seedMembership(admin, gym, importedMember.id, {
      startDate: addCalendarDays(day, -30),
      endDate: oldEnd,
      imported: true,
    });
    const previewResponse = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate,
      selection: { memberIds: [importedMember.id, remaining.id] },
    }).expect(200);
    const firstPreview: CoveragePreview = previewResponse.body;
    expect(firstPreview.change).toEqual([importedMember.id, remaining.id]);

    const correctedEnd = addCalendarDays(day, 20);
    const corrected = await memberApi(app, gym.owner, gym.org)
      .post(`/memberships/${importedMembership}/correct-import`)
      .set('Idempotency-Key', randomUUID())
      .send({ expectedEndDate: oldEnd, endDate: correctedEnd, reason: 'Fichier papier' })
      .expect(200);
    expect(corrected.body).toEqual({ id: importedMembership, endDate: correctedEnd });

    const before = await counts(admin, gym);
    const key = randomUUID();
    const changedResponse = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate,
      memberIds: firstPreview.change,
    }, { key }).expect(200);
    const changed: CoverageChanged = changedResponse.body;
    expect(changed).toEqual({
      state: 'changed',
      change: [remaining.id],
      protected: [
        expect.objectContaining({
          id: importedMember.id,
          memberCode: String(importedMember.memberCode),
          fullName: 'Importe Membre',
          siteId: gym.sites.casa,
          reason: 'covered',
          coveredUntil: correctedEnd,
        }),
      ],
      missing: 0,
    });
    expect(await counts(admin, gym)).toEqual(before);

    const savedResponse = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate,
      memberIds: [remaining.id],
    }, { key }).expect(200);
    const saved: CoverageAssigned = savedResponse.body;
    expect(saved).toEqual({ state: 'assigned', count: 1 });
    const rows = await membershipRows(admin, gym);
    expect(rows.filter((row) => row.customerId === importedMember.id)).toEqual([
      expect.objectContaining({
        id: importedMembership,
        startDate: day,
        endDate: correctedEnd,
        status: 'active',
        imported: true,
      }),
    ]);
    expect(rows.filter((row) => row.customerId === remaining.id)).toEqual([
      expect.objectContaining({
        startDate: day,
        endDate,
        status: 'active',
        imported: true,
      }),
    ]);
    const history = await coverageHistory(app, gym);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      siteId: gym.sites.casa,
      coverageBatch: { planName: 'Mensuel', endDate, count: 1 },
    });
  });

  it('AC3 repeats and double-clicks one assignment, then refuses the same key with another list', async () => {
    const gym = await createGym(admin, 'AC3');
    const day = await today(admin);
    const endDate = addCalendarDays(day, 30);
    const members = await addMembers(
      admin,
      gym,
      [1, 2, 3].map((index) => ({ firstName: 'Lot', lastName: `Membre ${index}` })),
    );
    const memberIds = members.map((member) => member.id);
    const key = randomUUID();
    const body = { planId: gym.plans.paid, endDate, memberIds };
    const [first, second] = await Promise.all([
      assign(app, gym, body, { key, target: app }),
      assign(app, gym, body, { key, target: secondApp }),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const firstResult: CoverageAssigned = first.body;
    const secondResult: CoverageAssigned = second.body;
    expect(firstResult).toEqual({ state: 'assigned', count: 3 });
    expect(secondResult).toEqual(firstResult);

    const retryResponse = await assign(app, gym, body, { key }).expect(200);
    const retryResult: CoverageAssigned = retryResponse.body;
    expect(retryResult).toEqual(firstResult);

    const rows = await membershipRows(admin, gym);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toMatchObject({
        siteId: gym.sites.casa,
        planId: gym.plans.paid,
        startDate: day,
        endDate,
        status: 'active',
        imported: true,
      });
    }
    const history = await coverageHistory(app, gym);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      siteId: gym.sites.casa,
      coverageBatch: { planName: 'Mensuel', endDate, count: 3 },
    });
    const [request] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM private.idempotency_requests
      WHERE organization_id = ${gym.org} AND operation = 'membership.coverage_assigned'`;
    expect(request?.count).toBe(1);

    const before = await counts(admin, gym);
    const conflict = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate,
      memberIds: [memberIds[0]!],
    }, { key }).expect(409);
    expect(conflict.body).toMatchObject({
      statusCode: 409,
      error: 'Conflict',
      code: 'BUSINESS_CONFLICT',
      message: 'Operation conflicts with current data',
    });
    expect(await counts(admin, gym)).toEqual(before);
  });

  it('AC4 keeps cash totals, receipts, debts and reports identical', async () => {
    const gym = await createGym(admin, 'AC4');
    const day = await today(admin);
    const monthEnd = addCalendarDays(calendarAnniversary(day, 1), -1);
    const paid = await memberApi(app, gym.owner, gym.org)
      .post('/members/register-and-collect')
      .set('Idempotency-Key', randomUUID())
      .send({
        siteId: gym.sites.casa,
        firstName: 'Payeur',
        lastName: 'Caisse',
        planId: gym.plans.paid,
        startDate: day,
        endDate: monthEnd,
        price: '200.00',
        payment: 'cash',
      })
      .expect(201);
    const paymentId = String(paid.body.receipt.paymentId);
    await memberApi(app, gym.owner, gym.org)
      .post('/members/register-and-collect')
      .set('Idempotency-Key', randomUUID())
      .send({
        siteId: gym.sites.casa,
        firstName: 'Impaye',
        lastName: 'Caisse',
        planId: gym.plans.paid,
        startDate: day,
        endDate: monthEnd,
        price: '200.00',
        payment: 'later',
      })
      .expect(201);
    const debtor = await addMember(admin, gym, { firstName: 'Ancien', lastName: 'Impaye' });
    const oldStart = addCalendarDays(day, -40);
    const oldEnd = addCalendarDays(calendarAnniversary(oldStart, 1), -1);
    const oldMembership = await seedMembership(admin, gym, debtor.id, {
      startDate: oldStart,
      endDate: oldEnd,
    });
    await seedPeriod(admin, gym, debtor.id, oldMembership, {
      startsOn: oldStart,
      endsOnExclusive: addCalendarDays(oldEnd, 1),
      dueDate: oldStart,
      priceMinor: 20000,
    });
    const targets = await addMembers(admin, gym, [
      { firstName: 'Cible', lastName: 'Un' },
      { firstName: 'Cible', lastName: 'Deux' },
    ]);
    const farEnd = addCalendarDays(day, 400);

    const snapshot = async () => {
      const read = (path: string) => memberApi(app, gym.owner, gym.org).get(path);
      const summary = await read('/payments/summary').expect(200);
      const ledger = await read('/payments?view=ledger&limit=50').expect(200);
      const receipt = await read(`/payments/${paymentId}`).expect(200);
      const upcoming = await read('/membership-deadlines?view=upcoming&limit=25').expect(200);
      const overdue = await read('/membership-deadlines?view=overdue&limit=25').expect(200);
      const expired = await read('/membership-deadlines?view=expired&limit=25').expect(200);
      const periods = await read('/membership-periods?limit=50').expect(200);
      const dashboard = await read('/dashboard-overview').expect(200);
      return {
        summary: summary.body,
        ledger: ledger.body,
        receipt: receipt.body,
        upcoming: upcoming.body,
        overdue: overdue.body,
        expired: expired.body,
        periods: periods.body,
        dashboard: overviewSections(dashboard.text),
      };
    };

    const before = await snapshot();
    const saved = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate: farEnd,
      memberIds: targets.map((member) => member.id),
    }).expect(200);
    const result: CoverageAssigned = saved.body;
    expect(result).toEqual({ state: 'assigned', count: 2 });
    expect(await snapshot()).toEqual(before);
  });

  it('AC5 selects all 120 members of a filter across five pages and refuses 501 members', async () => {
    const gym = await createGym(admin, 'AC5');
    const day = await today(admin);
    const endDate = addCalendarDays(day, 60);
    const members = await addMembers(
      admin,
      gym,
      Array.from({ length: 120 }, (_, index) => ({
        site: index < 100 ? 'casa' : 'rabat',
        firstName: 'Filtre',
        lastName: `Membre ${index + 1}`,
      })),
    );
    const covered = await addMember(admin, gym, { firstName: 'Couvert', lastName: 'Filtre' });
    const coveredUntil = addCalendarDays(day, 30);
    await seedMembership(admin, gym, covered.id, { startDate: day, endDate: coveredUntil });
    const archived = await addMember(admin, gym, { firstName: 'Archive', lastName: 'Filtre', archived: true });
    const allExpected = members.map((member) => member.id).sort();

    const listedIds: string[] = [];
    for (const offset of [0, 25, 50, 75, 100]) {
      const response = await memberApi(app, gym.owner, gym.org)
        .get(`/members?coverage=none&limit=25&offset=${offset}`)
        .expect(200);
      const items: Array<{ id: string }> = response.body.items;
      expect(items).toHaveLength(offset === 100 ? 20 : 25);
      expect(response.body.hasMore).toBe(offset < 100);
      listedIds.push(...items.map((item) => item.id));
    }
    expect(listedIds).toHaveLength(120);
    expect(new Set(listedIds).size).toBe(120);
    expect([...listedIds].sort()).toEqual(allExpected);
    expect(listedIds).not.toContain(covered.id);
    expect(listedIds).not.toContain(archived.id);

    const filterPreviewResponse = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate,
      selection: { filter: { coverage: 'none' } },
    }).expect(200);
    const filterPreview: CoveragePreview = filterPreviewResponse.body;
    expect(filterPreview.selected).toBe(120);
    expect(filterPreview.missing).toBe(0);
    expect(filterPreview.protected).toEqual([]);
    expect([...filterPreview.change].sort()).toEqual(allExpected);

    const casaIds = members
      .filter((member) => member.siteId === gym.sites.casa)
      .map((member) => member.id)
      .sort();
    const casaList = await memberApi(app, gym.owner, gym.org)
      .get(`/members?coverage=none&siteId=${gym.sites.casa}&status=active&limit=100`)
      .expect(200);
    const casaItems: Array<{ id: string }> = casaList.body.items;
    expect(casaItems).toHaveLength(100);
    expect(casaItems.map((item) => item.id).sort()).toEqual(casaIds);
    const casaPreviewResponse = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate,
      selection: { filter: { siteId: gym.sites.casa, status: 'active', coverage: 'none' } },
    }).expect(200);
    const casaPreview: CoveragePreview = casaPreviewResponse.body;
    expect(casaPreview.selected).toBe(100);
    expect([...casaPreview.change].sort()).toEqual(casaIds);

    const allFilterResponse = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate,
      selection: { filter: {} },
    }).expect(200);
    const allFilter: CoveragePreview = allFilterResponse.body;
    expect(allFilter.selected).toBe(121);
    expect([...allFilter.change].sort()).toEqual(allExpected);
    expect(allFilter.protected).toEqual([
      expect.objectContaining({
        id: covered.id,
        reason: 'covered',
        coveredUntil,
      }),
    ]);

    await addMembers(
      admin,
      gym,
      Array.from({ length: 501 }, (_, index) => ({
        firstName: 'Beaucoup',
        lastName: `Membre ${index + 1}`,
      })),
    );
    const tooLarge = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate,
      selection: { filter: { coverage: 'none' } },
    }).expect(409);
    expect(tooLarge.body).toMatchObject({
      statusCode: 409,
      error: 'Conflict',
      code: 'COVERAGE_BATCH_TOO_LARGE',
      message: 'Plus de 500 membres',
    });
    for (const filter of [{ q: 'A' }, { status: 'archived' }, { coverage: 'all' }]) {
      const refused = await preview(app, gym, {
        planId: gym.plans.paid,
        endDate,
        selection: { filter },
      }).expect(400);
      expect(refused.body).toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
    }
    await memberApi(app, gym.staff.memberDesk, gym.org).get('/members').expect(200);
    await memberApi(app, gym.staff.memberDesk, gym.org)
      .get('/members?coverage=none')
      .expect(403, forbiddenBody);
  });

  it('AC6 refuses another gym plan and an archived plan, lists an inactive member and reports missing ids', async () => {
    const gym = await createGym(admin, 'AC6 gym');
    const other = await createGym(admin, 'AC6 other');
    const day = await today(admin);
    const endDate = addCalendarDays(day, 60);
    const active = await addMember(admin, gym, { firstName: 'Actif', lastName: 'Membre' });
    const inactive = await addMember(admin, gym, {
      firstName: 'Inactif',
      lastName: 'Membre',
      status: 'inactive',
    });
    const selection = { memberIds: [active.id] };

    await preview(app, gym, { planId: other.plans.paid, endDate, selection }).expect(404, notFoundBody);
    await assign(app, gym, { planId: other.plans.paid, endDate, memberIds: [active.id] })
      .expect(404, notFoundBody);
    for (const response of [
      await preview(app, gym, { planId: gym.plans.archived, endDate, selection }).expect(409),
      await assign(app, gym, { planId: gym.plans.archived, endDate, memberIds: [active.id] }).expect(409),
    ]) {
      expect(response.body).toMatchObject({
        statusCode: 409,
        error: 'Conflict',
        code: 'BUSINESS_CONFLICT',
      });
    }
    expect(await counts(admin, gym)).toMatchObject({ members: 2, memberships: 0, events: 0, requests: 0 });

    const previewResponse = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate,
      selection: { memberIds: [active.id, inactive.id] },
    }).expect(200);
    const previewResult: CoveragePreview = previewResponse.body;
    expect(previewResult).toEqual({
      selected: 2,
      change: [active.id],
      protected: [
        {
          id: inactive.id,
          memberCode: String(inactive.memberCode),
          fullName: 'Inactif Membre',
          siteId: gym.sites.casa,
          reason: 'inactive',
          coveredUntil: null,
        },
      ],
      missing: 0,
      plan: { id: gym.plans.paid, name: 'Mensuel' },
      endDate,
    });

    const missing = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate,
      selection: { memberIds: [active.id, randomUUID()] },
    }).expect(200);
    expect(missing.body).toMatchObject({
      selected: 2,
      change: [active.id],
      protected: [],
      missing: 1,
    });
    const missingSave = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate,
      memberIds: [active.id, randomUUID()],
    }).expect(200);
    expect(missingSave.body).toEqual({
      state: 'changed',
      change: [active.id],
      protected: [],
      missing: 1,
    });
    const inactiveSave = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate,
      memberIds: [active.id, inactive.id],
    }).expect(200);
    expect(inactiveSave.body).toMatchObject({
      state: 'changed',
      change: [active.id],
      missing: 0,
      protected: [expect.objectContaining({ id: inactive.id, reason: 'inactive', coveredUntil: null })],
    });
    expect(await membershipRows(admin, gym)).toEqual([]);

    const saved = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate,
      memberIds: [active.id],
    }).expect(200);
    expect(saved.body).toEqual({ state: 'assigned', count: 1 });
    expect(await membershipRows(admin, gym)).toEqual([
      expect.objectContaining({
        customerId: active.id,
        imported: true,
        startDate: day,
        endDate,
      }),
    ]);
  });

  it('AC7 protects an archived id sent directly, excludes archived members from filters and writes nothing', async () => {
    const gym = await createGym(admin, 'AC7');
    const day = await today(admin);
    const endDate = addCalendarDays(day, 60);
    const active = await addMember(admin, gym, { firstName: 'Actif', lastName: 'Archive' });
    const archived = await addMember(admin, gym, {
      firstName: 'Archive',
      lastName: 'Direct',
      archived: true,
    });

    const directPreviewResponse = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate,
      selection: { memberIds: [active.id, archived.id] },
    }).expect(200);
    const directPreview: CoveragePreview = directPreviewResponse.body;
    expect(directPreview).toEqual({
      selected: 2,
      change: [active.id],
      protected: [
        {
          id: archived.id,
          memberCode: String(archived.memberCode),
          fullName: 'Archive Direct',
          siteId: gym.sites.casa,
          reason: 'archived',
          coveredUntil: null,
        },
      ],
      missing: 0,
      plan: { id: gym.plans.paid, name: 'Mensuel' },
      endDate,
    });

    const listed = await memberApi(app, gym.owner, gym.org).get('/members?coverage=none&limit=50').expect(200);
    const listedItems: Array<{ id: string }> = listed.body.items;
    expect(listedItems.map((item) => item.id)).toEqual([active.id]);
    const filteredResponse = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate,
      selection: { filter: { coverage: 'none' } },
    }).expect(200);
    const filteredPreview: CoveragePreview = filteredResponse.body;
    expect(filteredPreview.selected).toBe(1);
    expect(filteredPreview.change).toEqual([active.id]);
    expect(filteredPreview.protected).toEqual([]);

    const changedResponse = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate,
      memberIds: [active.id, archived.id],
    }).expect(200);
    const changed: CoverageChanged = changedResponse.body;
    expect(changed).toMatchObject({
      state: 'changed',
      change: [active.id],
      missing: 0,
      protected: [expect.objectContaining({ id: archived.id, reason: 'archived' })],
    });
    expect(await membershipRows(admin, gym)).toEqual([]);

    const saved = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate,
      memberIds: [active.id],
    }).expect(200);
    expect(saved.body).toEqual({ state: 'assigned', count: 1 });
    expect(await membershipRows(admin, gym)).toEqual([
      expect.objectContaining({ customerId: active.id, imported: true, startDate: day, endDate }),
    ]);
  });

  it('AC8 keeps 31 December for a member imported until then when 30 June is chosen for the group', async () => {
    const gym = await createGym(admin, 'AC8');
    const day = await today(admin);
    const year = Number(day.slice(0, 4));
    const december = `${year}-12-31`;
    const june = `${year + 1}-06-30`;
    const members = await addMembers(admin, gym, [
      { firstName: 'Decembre', lastName: 'Importe' },
      { firstName: 'Juin', lastName: 'Couvert' },
    ]);
    const decemberMember = members[0]!;
    const juneMember = members[1]!;
    const decemberMembership = await seedMembership(admin, gym, decemberMember.id, {
      startDate: day,
      endDate: december,
      imported: true,
    });
    const juneMembership = await seedMembership(admin, gym, juneMember.id, {
      startDate: day,
      endDate: june,
    });
    const before = await membershipRows(admin, gym);

    const previewResponse = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate: june,
      selection: { memberIds: [decemberMember.id, juneMember.id] },
    }).expect(200);
    const previewResult: CoveragePreview = previewResponse.body;
    expect(previewResult).toEqual({
      selected: 2,
      change: [],
      protected: [
        {
          id: decemberMember.id,
          memberCode: String(decemberMember.memberCode),
          fullName: 'Decembre Importe',
          siteId: gym.sites.casa,
          reason: 'covered',
          coveredUntil: december,
        },
        {
          id: juneMember.id,
          memberCode: String(juneMember.memberCode),
          fullName: 'Juin Couvert',
          siteId: gym.sites.casa,
          reason: 'covered',
          coveredUntil: june,
        },
      ],
      missing: 0,
      plan: { id: gym.plans.paid, name: 'Mensuel' },
      endDate: june,
    });

    const changedResponse = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate: june,
      memberIds: [decemberMember.id, juneMember.id],
    }).expect(200);
    const changed: CoverageChanged = changedResponse.body;
    expect(changed).toMatchObject({
      state: 'changed',
      change: [],
      missing: 0,
      protected: [
        expect.objectContaining({ id: decemberMember.id, reason: 'covered', coveredUntil: december }),
        expect.objectContaining({ id: juneMember.id, reason: 'covered', coveredUntil: june }),
      ],
    });
    const after = await membershipRows(admin, gym);
    expect(after).toEqual(before);
    expect(after).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: decemberMembership,
        customerId: decemberMember.id,
        startDate: day,
        endDate: december,
        imported: true,
      }),
      expect.objectContaining({
        id: juneMembership,
        customerId: juneMember.id,
        startDate: day,
        endDate: june,
        imported: false,
      }),
    ]));
  });

  it('AC9 gives an ended member new imported coverage while keeping the old unpaid period untouched', async () => {
    const gym = await createGym(admin, 'AC9');
    const day = await today(admin);
    const endDate = addCalendarDays(day, 60);
    const member = await addMember(admin, gym, { firstName: 'Fin', lastName: 'Couvert' });
    const oldStart = addCalendarDays(day, -40);
    const oldEnd = addCalendarDays(calendarAnniversary(oldStart, 1), -1);
    const oldMembership = await seedMembership(admin, gym, member.id, {
      startDate: oldStart,
      endDate: oldEnd,
    });
    const oldPeriod = await seedPeriod(admin, gym, member.id, oldMembership, {
      startsOn: oldStart,
      endsOnExclusive: addCalendarDays(oldEnd, 1),
      dueDate: oldStart,
      priceMinor: 20000,
      status: 'expected',
    });
    const beforePeriods = await periodRows(admin, gym);
    expect(beforePeriods).toEqual([
      expect.objectContaining({
        id: oldPeriod,
        membershipId: oldMembership,
        startsOn: oldStart,
        endsOnExclusive: addCalendarDays(oldEnd, 1),
        dueDate: oldStart,
        priceMinor: '20000',
        status: 'expected',
      }),
    ]);

    const previewResponse = await preview(app, gym, {
      planId: gym.plans.paid,
      endDate,
      selection: { memberIds: [member.id] },
    }).expect(200);
    const previewResult: CoveragePreview = previewResponse.body;
    expect(previewResult).toMatchObject({
      selected: 1,
      change: [member.id],
      protected: [],
      missing: 0,
    });

    const saved = await assign(app, gym, {
      planId: gym.plans.paid,
      endDate,
      memberIds: [member.id],
    }).expect(200);
    expect(saved.body).toEqual({ state: 'assigned', count: 1 });

    const rows = await membershipRows(admin, gym);
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: oldMembership,
        customerId: member.id,
        startDate: oldStart,
        endDate: oldEnd,
        status: 'active',
        imported: false,
      }),
      expect.objectContaining({
        customerId: member.id,
        planId: gym.plans.paid,
        startDate: day,
        endDate,
        status: 'active',
        imported: true,
      }),
    ]));
    expect(await periodRows(admin, gym)).toEqual(beforePeriods);
    expect(await counts(admin, gym)).toMatchObject({
      members: 1,
      memberships: 2,
      periods: 1,
      payments: 0,
    });
  });
});
