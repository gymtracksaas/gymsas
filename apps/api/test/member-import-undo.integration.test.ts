import { type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { GymExportModule } from '../src/gym-export/gym-export.module.js';
import { GymHistoryModule } from '../src/gym-history/gym-history.module.js';
import { MemberImportsModule } from '../src/member-imports/member-imports.module.js';
import type {
  MemberImportResult,
  MemberImportUndoPreview,
} from '../src/member-imports/draft-contracts.js';
import {
  expectDatabaseCode,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import { csvRecords, zipEntries } from './support/zip-entries.js';

type Admin = CustomerPostgresHarness['admin'];

type Gym = {
  org: string;
  owner: string;
  manager: string;
  managerMembership: string;
  site: string;
  secondSite: string;
  plan: string;
};

type ImportedRow = {
  rowNumber: number;
  customerId: string;
  fullName: string;
  memberCode: number;
};

const PASSWORD = 'une bonne phrase de passe test';
const passwordChecks = vi.fn<typeof fetch>(async (_url, init) => {
  const { email, password } = JSON.parse(
    typeof init?.body === 'string' ? init.body : '{}',
  ) as { email: string; password: string };
  return password === PASSWORD
    ? Response.json({ user: { id: email.replace('@example.test', '') } })
    : Response.json({ error_code: 'invalid_credentials' }, { status: 400 });
});

async function createGym(admin: Admin, label: string): Promise<Gym> {
  const gym: Gym = {
    org: randomUUID(),
    owner: randomUUID(),
    manager: randomUUID(),
    managerMembership: randomUUID(),
    site: randomUUID(),
    secondSite: randomUUID(),
    plan: randomUUID(),
  };
  await admin`INSERT INTO auth.users(id) VALUES (${gym.owner}), (${gym.manager})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status)
    VALUES (${gym.org}, ${`Undo ${label}`}, ${`undo-${gym.org}`}, 'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name)
    VALUES (${gym.site}, ${gym.org}, 'Centre'), (${gym.secondSite}, ${gym.org}, 'Annexe')`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,display_name,contact_email) VALUES
    (${randomUUID()}, ${gym.org}, ${gym.owner}, 'owner', 'Karim Alaoui', 'karim@example.test'),
    (${gym.managerMembership}, ${gym.org}, ${gym.manager}, 'manager', 'Salma Manager', 'salma@example.test')`;
  await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
    VALUES (${gym.org}, ${gym.managerMembership}, ${gym.site})`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price)
    VALUES (${gym.plan}, ${gym.org}, 'Mensuel', 1, 200)`;
  return gym;
}

async function setMemberLimit(admin: Admin, org: string, limit: number): Promise<void> {
  await admin`INSERT INTO app.gym_subscriptions(id,organization_id,plan_name,starts_at,member_limit)
    VALUES (${randomUUID()}, ${org}, 'Test', now() - interval '1 day', ${limit})`;
}

const csvHeader = ['Nom complet', 'Téléphone', 'Email', 'Formule', 'Date de fin'];
function csv(rows: Array<Array<string | null | undefined>>): Buffer {
  const lines = [csvHeader, ...rows.map((row) => row.map((cell) => cell ?? ''))];
  return Buffer.from(lines.map((line) =>
    line.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(';')).join('\r\n'), 'utf8');
}

function uniquePhone(sequence: number): string {
  return `+2127${String(sequence).padStart(8, '0')}`;
}

function readyRows(count: number, start = 0): Array<Array<string | null>> {
  return Array.from({ length: count }, (_, index) => {
    const n = start + index + 1;
    return [`Membre ${n}`, uniquePhone(n), `membre${n}@example.test`, null, null];
  });
}

function datedReadyRows(count: number, start = 0): string[][] {
  return Array.from({ length: count }, (_, index) => {
    const n = start + index + 1;
    return [`Membre ${n}`, uniquePhone(n), `membre${n}@example.test`, 'Mensuel', '31/12/2099'];
  });
}

async function addPaidPeriod(
  admin: Admin,
  gym: Gym,
  customerId: string,
): Promise<{ membershipId: string; periodId: string; paymentId: string }> {
  const membershipId = randomUUID();
  const periodId = randomUUID();
  const paymentId = randomUUID();
  await admin`INSERT INTO app.memberships(
      id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status
    ) VALUES (
      ${membershipId}, ${gym.org}, ${gym.site}, ${customerId}, ${gym.plan}, '2030-01-01', '2030-01-31', 'active'
    )`;
  await admin`INSERT INTO app.membership_periods(
      id, organization_id, site_id, customer_id, membership_id,
      starts_on, ends_on_exclusive, due_date, price_minor, status
    ) VALUES (
      ${periodId}, ${gym.org}, ${gym.site}, ${customerId}, ${membershipId},
      '2030-01-01', '2030-02-01', '2030-01-01', 20000, 'expected'
    )`;
  await admin`INSERT INTO app.payments(
      id, organization_id, membership_period_id, amount_minor, received_at,
      recorded_by_auth_user_id, collected_site_id
    ) VALUES (
      ${paymentId}, ${gym.org}, ${periodId}, 20000, now(), ${gym.owner}, ${gym.site}
    )`;
  await admin`INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
    VALUES (${gym.org}, ${periodId}, ${paymentId})`;
  return { membershipId, periodId, paymentId };
}

async function addBareMembership(admin: Admin, gym: Gym, customerId: string): Promise<string> {
  const membershipId = randomUUID();
  await admin`INSERT INTO app.memberships(
      id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status
    ) VALUES (
      ${membershipId}, ${gym.org}, ${gym.site}, ${customerId}, ${gym.plan}, '2030-01-01', '2030-01-31', 'active'
    )`;
  return membershipId;
}

async function createClosure(admin: Admin, gym: Gym): Promise<string> {
  const closureId = randomUUID();
  await admin`INSERT INTO app.site_closures(
      id, organization_id, site_id, starts_on, ends_on, reason, created_by_auth_user_id
    ) VALUES (
      ${closureId}, ${gym.org}, ${gym.site}, '2027-01-01', '2027-01-02', 'Travaux test', ${gym.owner}
    )`;
  return closureId;
}

async function addClosureExtension(
  admin: Admin,
  gym: Gym,
  closureId: string,
  customerId: string,
  membershipId: string,
  undone = false,
): Promise<string> {
  const extensionId = randomUUID();
  await admin`INSERT INTO app.site_closure_extensions(
      id, organization_id, site_id, closure_id, customer_id, membership_id,
      before_start_date, after_start_date, before_end_date, after_end_date, lost_days,
      status, created_by_auth_user_id, undone_by_auth_user_id, undone_at
    ) VALUES (
      ${extensionId}, ${gym.org}, ${gym.site}, ${closureId}, ${customerId}, ${membershipId},
      '2027-01-01', '2027-01-01', '2027-01-31', '2027-02-02', 2,
      ${undone ? 'undone' : 'active'}, ${gym.owner}, ${undone ? gym.owner : null}, ${undone ? new Date() : null}
    )`;
  return extensionId;
}

describe('member import undo on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: Admin;
  let observer: Admin;
  let app: INestApplication;

  beforeAll(async () => {
    vi.stubGlobal('fetch', passwordChecks);
    harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 3, observer: true });
    admin = harness.admin;
    observer = harness.observer!;
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ({ SUPABASE_URL: 'https://auth.example.test', SUPABASE_PUBLISHABLE_KEY: 'synthetic' })],
        }),
        DatabaseModule,
        MemberImportsModule,
        GymHistoryModule,
        GymExportModule,
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue(harness.database)
      .overrideProvider(SupabaseJwtService)
      .useValue({ verify: async (token: string) => ({ id: token, email: `${token}@example.test` }) })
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

  const auth = (token: string, org: string) => ({
    get: (path: string) => request(app.getHttpServer()).get(path)
      .set('Authorization', `Bearer ${token}`).set('X-Organization-Id', org),
    post: (path: string) => request(app.getHttpServer()).post(path)
      .set('Authorization', `Bearer ${token}`).set('X-Organization-Id', org),
    patch: (path: string) => request(app.getHttpServer()).patch(path)
      .set('Authorization', `Bearer ${token}`).set('X-Organization-Id', org),
  });

  const uploadDraft = (
    targetGym: Gym,
    token: string,
    file: Buffer,
    query = '',
    siteId = targetGym.site,
  ) => auth(token, targetGym.org)
    .post(`/member-imports/drafts?siteId=${siteId}${query}`)
    .set('Content-Type', 'text/csv')
    .set('X-Import-Filename', 'membres.csv')
    .send(file);

  const confirmImport = (targetGym: Gym, token: string, draftId: string) =>
    auth(token, targetGym.org).post(`/member-imports/drafts/${draftId}/import`);
  const continueImport = (targetGym: Gym, token: string, draftId: string) =>
    auth(token, targetGym.org).post(`/member-imports/drafts/${draftId}/continue`);
  const importResult = (targetGym: Gym, token: string, draftId: string) =>
    auth(token, targetGym.org).get(`/member-imports/drafts/${draftId}/result`);
  const undoPreview = (
    targetGym: Gym,
    token: string,
    draftId: string,
    group: 'kept' | 'removable' = 'kept',
    after = 0,
  ) => auth(token, targetGym.org)
    .get(`/member-imports/drafts/${draftId}/undo-preview?group=${group}&after=${after}`);
  const undoImport = (targetGym: Gym, token: string, draftId: string) =>
    auth(token, targetGym.org).post(`/member-imports/drafts/${draftId}/undo`);

  const askExport = (gym: Gym) => auth(gym.owner, gym.org)
    .post('/gym-export').send({ password: PASSWORD });

  async function importRows(
    gym: Gym,
    rows: Array<Array<string | null | undefined>>,
    token = gym.owner,
  ): Promise<{ draftId: string; result: MemberImportResult }> {
    const created = await uploadDraft(gym, token, csv(rows)).expect(201);
    const draftId = created.body.id as string;
    const confirmed = await confirmImport(gym, token, draftId).expect(200);
    return { draftId, result: confirmed.body as MemberImportResult };
  }

  async function draftImportedRows(draftId: string): Promise<ImportedRow[]> {
    return admin<ImportedRow[]>`
      SELECT r.row_number AS "rowNumber", r.customer_id AS "customerId",
        c.full_name AS "fullName", c.member_code AS "memberCode"
      FROM app.member_import_rows r
      JOIN app.customers c ON c.organization_id = r.organization_id AND c.id = r.customer_id
      WHERE r.draft_id = ${draftId} ORDER BY r.row_number`;
  }

  async function waitForUndoLockWait(): Promise<void> {
    for (let attempt = 0; attempt < 1200; attempt += 1) {
      const [row] = await observer`SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database()
          AND usename = 'gymtrack_runtime'
          AND wait_event_type = 'Lock'
          AND query LIKE '%undo_member_import_group%'
        LIMIT 1`;
      if (row) return;
      await delay(10);
    }
    throw new Error('Undo did not wait for the colleague transaction');
  }

  async function waitForRelationLockWait(relation: string): Promise<void> {
    for (let attempt = 0; attempt < 1200; attempt += 1) {
      const [row] = await observer`SELECT 1 FROM pg_locks
        WHERE NOT granted AND locktype = 'relation' AND relation = to_regclass(${relation})
        LIMIT 1`;
      if (row) return;
      await delay(10);
    }
    throw new Error(`Export did not wait for the lock on ${relation}`);
  }

  it('AC1 removes 190 untouched members and keeps 10 with their reason', async () => {
    const gym = await createGym(admin, 'AC1');
    await setMemberLimit(admin, gym.org, 208);
    const temporaryPlan = randomUUID();
    await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price)
      VALUES (${temporaryPlan}, ${gym.org}, 'Temporaire', 1, 200)`;
    const rows: Array<Array<string | null>> = [
      ...readyRows(205),
      ['Ignoré Un', uniquePhone(901), null, null, null],
      ['Ignoré Deux', uniquePhone(902), null, null, null],
    ];
    for (let index = 0; index < 3; index += 1) {
      rows.push([`Date ${index + 1}`, uniquePhone(910 + index), null, 'Temporaire', '31/12/2099']);
    }
    expect(rows).toHaveLength(210);
    const created = await uploadDraft(gym, gym.owner, csv(rows)).expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({ total: 210, ready: 210, selected: 0 });
    for (const rowNumber of [207, 208]) {
      await auth(gym.owner, gym.org)
        .patch(`/member-imports/drafts/${draftId}/rows/${rowNumber}`)
        .send({ skipped: true }).expect(200);
    }
    const selected = Array.from({ length: 210 }, (_, index) => index + 2)
      .filter((rowNumber) => rowNumber !== 207 && rowNumber !== 208);
    expect(selected).toHaveLength(208);
    const selection = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/selection`)
      .send({ selectedRowNumbers: selected }).expect(200);
    expect(selection.body.counts).toMatchObject({ ready: 208, skipped: 2, selected: 208 });
    await admin`UPDATE app.gym_subscriptions SET member_limit = 200 WHERE organization_id = ${gym.org}`;
    await admin`UPDATE app.membership_plans SET is_active = false WHERE id = ${temporaryPlan}`;

    const confirmed = await confirmImport(gym, gym.owner, draftId).expect(200);
    const result = confirmed.body as MemberImportResult;
    expect(result).toMatchObject({
      status: 'importing', canContinue: false, blockedReason: 'MEMBER_LIMIT_REACHED',
      counts: { imported: 200, refused: 3, skipped: 2, waiting: 5 },
      undo: { state: 'available', removed: 0, kept: 0 },
    });
    const imported = await draftImportedRows(draftId);
    expect(imported).toHaveLength(200);
    expect(imported[0]).toMatchObject({ rowNumber: 2, fullName: 'Membre 1' });
    expect(imported.at(-1)).toMatchObject({ rowNumber: 201, fullName: 'Membre 200' });
    const byName = new Map(imported.map((row) => [row.fullName, row]));

    for (const name of ['Membre 1', 'Membre 2', 'Membre 3']) {
      const member = byName.get(name)!;
      await addPaidPeriod(admin, gym, member.customerId);
    }
    for (const name of ['Membre 4', 'Membre 5']) {
      const member = byName.get(name)!;
      await admin`UPDATE app.customers
        SET full_name = ${`${name} Modifié`}, updated_at = now()
        WHERE id = ${member.customerId}`;
    }
    const closureId = await createClosure(admin, gym);
    for (const name of ['Membre 6', 'Membre 7', 'Membre 8', 'Membre 9', 'Membre 10']) {
      const member = byName.get(name)!;
      const membershipId = await addBareMembership(admin, gym, member.customerId);
      await addClosureExtension(admin, gym, closureId, member.customerId, membershipId);
    }

    const keptPreview = await undoPreview(gym, gym.owner, draftId, 'kept', 0).expect(200);
    const kept = keptPreview.body as MemberImportUndoPreview;
    expect(kept).toMatchObject({
      state: 'available', removable: 190, kept: 10, hasMore: false,
      keptByReason: { payment: 3, archive: 0, move: 0, message: 0, group: 5, edit: 2 },
    });
    expect(kept.members).toHaveLength(10);
    expect(new Map(kept.members.map((member) => [member.fullName, member.reason]))).toEqual(new Map([
      ['Membre 1', 'payment'],
      ['Membre 2', 'payment'],
      ['Membre 3', 'payment'],
      ['Membre 4 Modifié', 'edit'],
      ['Membre 5 Modifié', 'edit'],
      ['Membre 6', 'group'],
      ['Membre 7', 'group'],
      ['Membre 8', 'group'],
      ['Membre 9', 'group'],
      ['Membre 10', 'group'],
    ]));
    const removableFirst = await undoPreview(gym, gym.owner, draftId, 'removable', 0).expect(200);
    expect(removableFirst.body).toMatchObject({ removable: 190, kept: 10, hasMore: true });
    expect(removableFirst.body.members).toHaveLength(50);
    const removableSecond = await undoPreview(
      gym, gym.owner, draftId, 'removable',
      (removableFirst.body.members as Array<{ memberCode: number }>).at(-1)!.memberCode,
    ).expect(200);
    expect(removableSecond.body.members).toHaveLength(50);

    const undoneResponse = await undoImport(gym, gym.owner, draftId).expect(200);
    const undone = undoneResponse.body as MemberImportResult;
    expect(undone).toMatchObject({
      draftId, status: 'imported', running: false, canContinue: false, blockedReason: null,
      counts: { imported: 200, refused: 3, skipped: 2, waiting: 0 },
      undo: { state: 'done', availableUntil: null, removed: 190, kept: 10 },
    });
    const [afterState] = await admin<{
      customers: number; rows: number; removed: number; kept: number; waiting: number;
    }[]>`
      SELECT
        (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS customers,
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId}) AS rows,
        draft.undo_removed_count AS removed, draft.undo_kept_count AS kept,
        draft.waiting_count AS waiting
      FROM app.member_import_drafts draft WHERE draft.id = ${draftId}`;
    expect(afterState).toEqual({ customers: 10, rows: 0, removed: 190, kept: 10, waiting: 0 });
    const remaining = await admin<{ fullName: string }[]>`
      SELECT full_name AS "fullName" FROM app.customers WHERE organization_id = ${gym.org}`;
    expect(remaining.map((row) => row.fullName).sort()).toEqual(
      ['Membre 1', 'Membre 2', 'Membre 3', 'Membre 4 Modifié', 'Membre 5 Modifié',
        'Membre 6', 'Membre 7', 'Membre 8', 'Membre 9', 'Membre 10'].sort(),
    );
    const [event] = await admin<{
      metadata: Record<string, number>; category: string; siteId: string;
    }[]>`
      SELECT metadata, history_category AS category, site_id AS "siteId"
      FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'member_import.undone'`;
    expect(event).toEqual({ metadata: { removed: 190, kept: 10 }, category: 'member', siteId: gym.site });
    const notifications = await admin<{ eventKey: string; message: string; link: string }[]>`
      SELECT event_key AS "eventKey", message, link FROM app.staff_notifications
      WHERE organization_id = ${gym.org} AND event_key = ${`member_import.undone:${draftId}`}`;
    expect(notifications).toEqual([{
      eventKey: `member_import.undone:${draftId}`,
      message: 'Import annulé : 190 membres retirés, 10 conservés.',
      link: `/dashboard/members/import?organization=${gym.org}&result=${draftId}`,
    }]);
    const history = await auth(gym.owner, gym.org).get('/history').expect(200);
    const undoHistory = (history.body.items as Array<Record<string, unknown>>)
      .find((item) => item.action === 'member_import.undone');
    expect(undoHistory).toMatchObject({
      action: 'member_import.undone', category: 'member', siteId: gym.site,
      target: { type: 'member_import', id: draftId, name: null },
      importUndo: { removed: 190, kept: 10 },
    });
    const afterPreview = await undoPreview(gym, gym.owner, draftId, 'kept', 0).expect(200);
    expect(afterPreview.body).toMatchObject({
      state: 'done', removable: 0, kept: 10,
      keptByReason: { payment: 3, archive: 0, move: 0, message: 0, group: 5, edit: 2 },
    });
  });

  it('AC2 refuses undo one minute after 24 hours', async () => {
    const gym = await createGym(admin, 'AC2');
    const { draftId } = await importRows(gym, readyRows(2));
    await admin`UPDATE app.member_import_drafts
      SET last_saved_at = now() - interval '24 hours 1 minute'
      WHERE id = ${draftId}`;
    const result = await importResult(gym, gym.owner, draftId).expect(200);
    expect((result.body as MemberImportResult).undo).toEqual({
      state: 'none', availableUntil: null, removed: 0, kept: 0,
    });
    const preview = await undoPreview(gym, gym.owner, draftId, 'removable').expect(409);
    expect(preview.body.code).toBe('IMPORT_UNDO_EXPIRED');
    const refused = await undoImport(gym, gym.owner, draftId).expect(409);
    expect(refused.body.code).toBe('IMPORT_UNDO_EXPIRED');
    const [stored] = await admin<{ customers: number; started: string | null }[]>`
      SELECT (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS customers,
        (SELECT undo_started_at::text FROM app.member_import_drafts WHERE id = ${draftId}) AS started`;
    expect(stored).toEqual({ customers: 2, started: null });
  });

  it('AC3 makes concurrent and repeated undo calls return one result with one event and one notification', async () => {
    const gym = await createGym(admin, 'AC3');
    const { draftId } = await importRows(gym, readyRows(3));
    const [first, second] = await Promise.all([
      undoImport(gym, gym.owner, draftId).expect(200),
      undoImport(gym, gym.owner, draftId).expect(200),
    ]);
    const firstResult = first.body as MemberImportResult;
    expect(firstResult).toMatchObject({
      draftId, status: 'imported', canContinue: false, blockedReason: null,
      counts: { imported: 3, refused: 0, skipped: 0, waiting: 0 },
      undo: { state: 'done', availableUntil: null, removed: 3, kept: 0 },
    });
    expect(second.body).toEqual(first.body);
    const repeated = await undoImport(gym, gym.owner, draftId).expect(200);
    expect(repeated.body).toEqual(first.body);
    expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(0);
    const events = await admin<{ metadata: Record<string, number> }[]>`
      SELECT metadata FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'member_import.undone'`;
    expect(events).toEqual([{ metadata: { removed: 3, kept: 0 } }]);
    const notifications = await admin<{ eventKey: string; message: string; link: string }[]>`
      SELECT event_key AS "eventKey", message, link FROM app.staff_notifications
      WHERE organization_id = ${gym.org} AND event_key = ${`member_import.undone:${draftId}`}`;
    expect(notifications).toEqual([{
      eventKey: `member_import.undone:${draftId}`,
      message: 'Import annulé : 3 membres retirés, 0 conservé.',
      link: `/dashboard/members/import?organization=${gym.org}&result=${draftId}`,
    }]);
  });

  it('AC4 keeps a member paid after the preview', async () => {
    const gym = await createGym(admin, 'AC4');
    const { draftId } = await importRows(gym, readyRows(3));
    const before = await undoPreview(gym, gym.owner, draftId, 'removable').expect(200);
    expect(before.body).toMatchObject({ removable: 3, kept: 0 });
    const imported = await draftImportedRows(draftId);
    const paidMember = imported.find((row) => row.fullName === 'Membre 2')!;
    const { membershipId, periodId, paymentId } = await addPaidPeriod(admin, gym, paidMember.customerId);

    const preview = await undoPreview(gym, gym.owner, draftId, 'kept').expect(200);
    expect(preview.body).toMatchObject({
      state: 'available', removable: 2, kept: 1,
      keptByReason: { payment: 1, archive: 0, move: 0, message: 0, group: 0, edit: 0 },
      members: [{ memberCode: paidMember.memberCode, fullName: 'Membre 2', reason: 'payment' }],
    });
    const undone = await undoImport(gym, gym.owner, draftId).expect(200);
    expect((undone.body as MemberImportResult).undo).toMatchObject({
      state: 'done', removed: 2, kept: 1,
    });
    const remaining = await admin<{ id: string }[]>`
      SELECT id FROM app.customers WHERE organization_id = ${gym.org}`;
    expect(remaining.map((row) => row.id)).toEqual([paidMember.customerId]);
    const [paid] = await admin<{ membership: number; period: number; payment: number }[]>`
      SELECT
        (SELECT count(*)::int FROM app.memberships WHERE id = ${membershipId}) AS membership,
        (SELECT count(*)::int FROM app.membership_periods WHERE id = ${periodId}) AS period,
        (SELECT count(*)::int FROM app.payments WHERE id = ${paymentId}) AS payment`;
    expect(paid).toEqual({ membership: 1, period: 1, payment: 1 });
  });

  it('keeps a member who paid without a period', async () => {
    const gym = await createGym(admin, 'Assurance');
    const { draftId } = await importRows(gym, readyRows(2, 7200));
    const [member] = await draftImportedRows(draftId);
    if (!member) throw new Error('Expected an imported member');
    const paymentId = randomUUID();
    await admin.begin(async (tx) => {
      await tx`INSERT INTO app.payments(id, organization_id, customer_id, amount_minor, received_at, recorded_by_auth_user_id, collected_site_id)
        VALUES (${paymentId}, ${gym.org}, ${member.customerId}, 10000, now(), ${gym.owner}, ${gym.site})`;
      await tx`INSERT INTO app.payment_lines(organization_id, payment_id, position, kind, label, amount_minor)
        VALUES (${gym.org}, ${paymentId}, 1, 'insurance', 'Assurance', 10000)`;
      await tx`INSERT INTO app.member_insurance_periods(organization_id, customer_id, payment_id, payment_position, kind, price_minor, starts_on)
        VALUES (${gym.org}, ${member.customerId}, ${paymentId}, 1, 'once', 10000, CURRENT_DATE)`;
    });
    await undoImport(gym, gym.owner, draftId).expect(200);
    expect(await admin`SELECT id FROM app.customers WHERE import_draft_id = ${draftId}`).toEqual([{ id: member.customerId }]);
    expect(await admin`SELECT customer_id FROM app.payments WHERE id = ${paymentId}`).toEqual([{ customer_id: member.customerId }]);
    expect(await admin`SELECT customer_id FROM app.member_insurance_periods WHERE payment_id = ${paymentId}`).toEqual([{ customer_id: member.customerId }]);
  });

  it('AC5 leaves members who existed before the import byte-identical', async () => {
    const gym = await createGym(admin, 'AC5');
    const existingId = randomUUID();
    await admin`INSERT INTO app.customers(id,organization_id,site_id,full_name,first_name,last_name,phone)
      VALUES (${existingId}, ${gym.org}, ${gym.site}, 'Ancien Membre', 'Ancien', 'Membre', ${uniquePhone(800)})`;
    const existingMembershipId = randomUUID();
    await admin`INSERT INTO app.memberships(
        id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status
      ) VALUES (
        ${existingMembershipId}, ${gym.org}, ${gym.site}, ${existingId}, ${gym.plan},
        '2030-01-01', '2030-01-31', 'active'
      )`;
    const existingPeriodId = randomUUID();
    await admin`INSERT INTO app.membership_periods(
        id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status
      ) VALUES (
        ${existingPeriodId}, ${gym.org}, ${gym.site}, ${existingId}, ${existingMembershipId},
        '2030-01-01', '2030-02-01', '2030-01-01', 20000, 'expected'
      )`;
    const existingPaymentId = randomUUID();
    await admin`INSERT INTO app.payments(
        id, organization_id, membership_period_id, amount_minor, received_at,
        recorded_by_auth_user_id, collected_site_id
      ) VALUES (
        ${existingPaymentId}, ${gym.org}, ${existingPeriodId}, 20000, now(), ${gym.owner}, ${gym.site}
      )`;
    await admin`INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
      VALUES (${gym.org}, ${existingPeriodId}, ${existingPaymentId})`;
    const snapshot = async () => {
      const [row] = await admin<{ data: unknown }[]>`
        SELECT jsonb_build_object(
          'customer', (SELECT to_jsonb(c) FROM app.customers c WHERE c.id = ${existingId}),
          'memberships', COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id)
            FROM app.memberships m WHERE m.customer_id = ${existingId}), '[]'::jsonb),
          'periods', COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id)
            FROM app.membership_periods p WHERE p.customer_id = ${existingId}), '[]'::jsonb),
          'payments', COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id)
            FROM app.payments p WHERE p.id = ${existingPaymentId}), '[]'::jsonb)
        ) AS data`;
      return row!.data;
    };
    const before = await snapshot();
    const { draftId } = await importRows(gym, readyRows(3));
    await undoImport(gym, gym.owner, draftId).expect(200);
    expect(await snapshot()).toEqual(before);
    const [remaining] = await admin<{ customers: number }[]>`
      SELECT count(*)::int AS customers FROM app.customers WHERE organization_id = ${gym.org}`;
    expect(remaining!.customers).toBe(1);
  });

  it('AC6 never reuses a removed member code', async () => {
    const gym = await createGym(admin, 'AC6');
    const { draftId } = await importRows(gym, readyRows(3));
    const imported = await draftImportedRows(draftId);
    expect(imported.map((row) => row.memberCode)).toEqual([100, 101, 102]);
    await undoImport(gym, gym.owner, draftId).expect(200);
    const newCustomerId = randomUUID();
    await admin`INSERT INTO app.customers(id,organization_id,site_id,full_name,first_name,last_name,phone)
      VALUES (${newCustomerId}, ${gym.org}, ${gym.site}, 'Nouveau Membre', 'Nouveau', 'Membre', ${uniquePhone(700)})`;
    const [created] = await admin<{ memberCode: number }[]>`
      SELECT member_code AS "memberCode" FROM app.customers WHERE id = ${newCustomerId}`;
    expect(created!.memberCode).toBeGreaterThan(102);
    expect(created!.memberCode).toBe(103);
    const [counter] = await admin<{ lastCode: number }[]>`
      SELECT last_code AS "lastCode" FROM private.member_code_counters WHERE organization_id = ${gym.org}`;
    expect(counter!.lastCode).toBe(103);
  });

  it('AC7 erases removed personal values from history, import rows and other drafts matches', async () => {
    const gym = await createGym(admin, 'AC7');
    const removedName = 'Personne Effacée';
    const removedPhone = uniquePhone(501);
    const { draftId } = await importRows(gym, [
      [removedName, removedPhone, 'efface@example.test', null, null],
      ['Autre Effacé', uniquePhone(502), null, null, null],
    ]);
    const imported = await draftImportedRows(draftId);
    const removed = imported.find((row) => row.fullName === removedName)!;
    const auditEventId = randomUUID();
    await admin`INSERT INTO private.audit_events(
        id, actor_auth_user_id, event_type, organization_id, resource_type, resource_id, metadata, member_id
      ) VALUES (
        ${auditEventId}, ${gym.owner}, 'member.updated', ${gym.org}, 'member', ${removed.customerId},
        '{}'::jsonb, ${removed.customerId}
      )`;
    await admin`INSERT INTO private.audit_event_personal_values(event_id, organization_id, member_id, personal_values)
      VALUES (
        ${auditEventId}, ${gym.org}, ${removed.customerId},
        ${admin.json({ fullName: removedName, phone: removedPhone })}
      )`;

    const duplicateDraft = await uploadDraft(gym, gym.owner, csv([
      [removedName, removedPhone, null, null, null],
    ])).expect(201);
    const duplicateDraftId = duplicateDraft.body.id as string;
    const duplicateBefore = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${duplicateDraftId}?pageSize=100`).expect(200);
    const duplicateRowBefore = duplicateBefore.body.rows.items[0];
    expect(duplicateRowBefore.state).toBe('duplicate');
    expect(duplicateRowBefore.duplicateMatches).toContainEqual(
      expect.objectContaining({ kind: 'member', id: removed.customerId, fullName: removedName }),
    );

    const undone = await undoImport(gym, gym.owner, draftId).expect(200);
    expect((undone.body as MemberImportResult).undo).toMatchObject({
      state: 'done', removed: 2, kept: 0,
    });
    const [rows] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.member_import_rows WHERE draft_id = ${draftId}`;
    expect(rows!.count).toBe(0);
    const [values] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM private.audit_event_personal_values
      WHERE organization_id = ${gym.org} AND member_id = ${removed.customerId}`;
    expect(values!.count).toBe(0);
    const events = await admin<{ eventType: string; metadata: unknown }[]>`
      SELECT event_type AS "eventType", metadata FROM private.audit_events
      WHERE organization_id = ${gym.org}`;
    expect(JSON.stringify(events)).not.toMatch(/Personne Effacée|Autre Effacé|@example|\+2127/);
    const notifications = await admin<{ message: string; link: string }[]>`
      SELECT message, link FROM app.staff_notifications WHERE organization_id = ${gym.org}`;
    expect(JSON.stringify(notifications)).not.toMatch(/Personne Effacée|Autre Effacé|\+2127/);
    const history = await auth(gym.owner, gym.org).get('/history').expect(200);
    expect(JSON.stringify(history.body)).not.toMatch(/Personne Effacée|Autre Effacé|\+2127/);
    const duplicateAfter = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${duplicateDraftId}?pageSize=100`).expect(200);
    const duplicateRowAfter = duplicateAfter.body.rows.items[0];
    expect(duplicateRowAfter).toMatchObject({ state: 'ready', duplicateMatches: [] });
    expect(JSON.stringify(duplicateRowAfter.duplicateMatches)).not.toContain(removed.customerId);
    const refusedCsv = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${draftId}/refused.csv`).expect(404);
    expect(refusedCsv.body.code).toBe('NOT_FOUND');
    const [storedDraft] = await admin<{ draft: unknown; rows: unknown }[]>`
      SELECT to_jsonb(d) AS draft,
        COALESCE((SELECT jsonb_agg(to_jsonb(r)) FROM app.member_import_rows r WHERE r.draft_id = d.id), '[]'::jsonb) AS rows
      FROM app.member_import_drafts d WHERE d.id = ${draftId}`;
    expect(JSON.stringify(storedDraft)).not.toMatch(/Personne Effacée|Autre Effacé|\+2127/);
  });

  it('AC8 moves the 24-hour limit to the last saved member and caps it at 192 hours', async () => {
    const gym = await createGym(admin, 'AC8');
    const { draftId } = await importRows(gym, readyRows(1));
    await admin`UPDATE app.member_import_drafts
      SET confirmed_at = date_trunc('milliseconds', now()) - interval '5 hours',
        last_saved_at = date_trunc('milliseconds', now())
      WHERE id = ${draftId}`;
    const [continued] = await admin<{ confirmedAt: Date; lastSavedAt: Date }[]>`
      SELECT confirmed_at AS "confirmedAt", last_saved_at AS "lastSavedAt"
      FROM app.member_import_drafts WHERE id = ${draftId}`;
    const result = await importResult(gym, gym.owner, draftId).expect(200);
    const undo = (result.body as MemberImportResult).undo;
    expect(undo.state).toBe('available');
    expect(Date.parse(undo.availableUntil!)).toBe(continued!.lastSavedAt.getTime() + 86_400_000);
    expect(Date.parse(undo.availableUntil!)).not.toBe(continued!.confirmedAt.getTime() + 86_400_000);

    await admin`UPDATE app.member_import_drafts
      SET confirmed_at = date_trunc('milliseconds', now()) - interval '191 hours',
        last_saved_at = date_trunc('milliseconds', now())
      WHERE id = ${draftId}`;
    const [capped] = await admin<{ confirmedAt: Date; lastSavedAt: Date }[]>`
      SELECT confirmed_at AS "confirmedAt", last_saved_at AS "lastSavedAt"
      FROM app.member_import_drafts WHERE id = ${draftId}`;
    const cappedResult = await importResult(gym, gym.owner, draftId).expect(200);
    const cappedUndo = (cappedResult.body as MemberImportResult).undo;
    expect(cappedUndo.state).toBe('available');
    expect(Date.parse(cappedUndo.availableUntil!)).toBe(capped!.confirmedAt.getTime() + 192 * 3_600_000);
    expect(Date.parse(cappedUndo.availableUntil!)).toBeLessThan(capped!.lastSavedAt.getTime() + 86_400_000);

    await admin`UPDATE app.member_import_drafts
      SET confirmed_at = date_trunc('milliseconds', now()) - interval '193 hours',
        last_saved_at = date_trunc('milliseconds', now())
      WHERE id = ${draftId}`;
    const expiredResult = await importResult(gym, gym.owner, draftId).expect(200);
    expect((expiredResult.body as MemberImportResult).undo).toEqual({
      state: 'none', availableUntil: null, removed: 0, kept: 0,
    });
    expect((await undoPreview(gym, gym.owner, draftId, 'removable').expect(409)).body.code)
      .toBe('IMPORT_UNDO_EXPIRED');
    expect((await undoImport(gym, gym.owner, draftId).expect(409)).body.code)
      .toBe('IMPORT_UNDO_EXPIRED');
  });

  it('AC9 refuses an export prepared during undo and excludes removed members from the next export', async () => {
    const gym = await createGym(admin, 'AC9');
    const keptName = 'Membre Gardé';
    const removedName = 'Membre Retiré';
    const removedPhone = uniquePhone(611);
    const { draftId } = await importRows(gym, [
      [keptName, uniquePhone(610), null, null, null],
      [removedName, removedPhone, null, null, null],
      ['Membre Retiré Deux', uniquePhone(612), null, null, null],
    ]);
    const imported = await draftImportedRows(draftId);
    const keptMember = imported.find((row) => row.fullName === keptName)!;
    await admin`UPDATE app.customers SET full_name = ${`${keptName} Modifié`}, updated_at = now()
      WHERE id = ${keptMember.customerId}`;

    let releaseLock!: () => void;
    const lockGate = new Promise<void>((resolve) => { releaseLock = resolve; });
    let lockAcquired!: () => void;
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve; });
    const lockHolder = admin.begin(async (tx) => {
      await tx`LOCK TABLE app.announcements IN ACCESS EXCLUSIVE MODE`;
      lockAcquired();
      await lockGate;
    });
    await acquired;
    let pendingExport: Promise<{ status: number; body: { code?: string } }> | undefined;
    try {
      pendingExport = askExport(gym).then((response) => ({
        status: response.status,
        body: response.body as { code?: string },
      }));
      await waitForRelationLockWait('app.announcements');
      const undone = await undoImport(gym, gym.owner, draftId).expect(200);
      expect((undone.body as MemberImportResult).undo).toMatchObject({
        state: 'done', removed: 2, kept: 1,
      });
    } finally {
      releaseLock();
      await lockHolder;
    }
    const refused = await pendingExport!;
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('GYM_EXPORT_OUTDATED');
    const [beforeExport] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'settings.data_exported'`;
    expect(beforeExport!.count).toBe(0);

    const response = await askExport(gym).buffer(true).parse((source, done) => {
      const parts: Buffer[] = [];
      source.on('data', (part: Buffer) => parts.push(part));
      source.on('end', () => done(null, Buffer.concat(parts)));
    }).expect(200);
    const files = zipEntries(response.body as Buffer);
    const members = csvRecords(files.get('membres.csv') ?? '');
    expect(members).toHaveLength(1);
    expect(members[0]!['Nom complet']).toBe(`${keptName} Modifié`);
    const archiveText = [...files.values()].join('\n');
    expect(archiveText).not.toContain(removedName);
    expect(archiveText).not.toContain('Membre Retiré Deux');
    expect(archiveText).not.toContain(removedPhone);
    const [afterExport] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'settings.data_exported'`;
    expect(afterExport!.count).toBe(1);
  });

  it('AC9 refuses an export when an undo started before it removes a later group during it', async () => {
    const gym = await createGym(admin, 'AC9 earlier undo');
    const { draftId } = await importRows(gym, readyRows(250));
    await admin.unsafe(`
      CREATE FUNCTION private.test_suspend_undo_before_export() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
      BEGIN
        IF OLD.import_draft_id = '${draftId}'::uuid THEN
          UPDATE app.organizations SET status = 'suspended' WHERE id = '${gym.org}'::uuid;
        END IF;
        RETURN OLD;
      END;
      $$;
      CREATE TRIGGER test_suspend_undo_before_export AFTER DELETE ON app.customers
      FOR EACH ROW EXECUTE FUNCTION private.test_suspend_undo_before_export();
    `);
    let partial: MemberImportResult | undefined;
    try {
      const first = await undoImport(gym, gym.owner, draftId).expect(200);
      partial = first.body as MemberImportResult;
    } finally {
      await admin.unsafe(`
        DROP TRIGGER IF EXISTS test_suspend_undo_before_export ON app.customers;
        DROP FUNCTION IF EXISTS private.test_suspend_undo_before_export();
      `);
    }
    expect(partial!).toMatchObject({
      undo: { state: 'started', removed: 200, kept: 0 },
    });
    await admin`UPDATE app.organizations SET status = 'active' WHERE id = ${gym.org}`;

    let releaseLock!: () => void;
    const lockGate = new Promise<void>((resolve) => { releaseLock = resolve; });
    let lockAcquired!: () => void;
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve; });
    const lockHolder = admin.begin(async (tx) => {
      await tx`LOCK TABLE app.announcements IN ACCESS EXCLUSIVE MODE`;
      lockAcquired();
      await lockGate;
    });
    await acquired;
    let pendingExport: Promise<{ status: number; body: { code?: string } }> | undefined;
    try {
      pendingExport = askExport(gym).then((response) => ({
        status: response.status,
        body: response.body as { code?: string },
      }));
      await waitForRelationLockWait('app.announcements');
      const finished = await undoImport(gym, gym.owner, draftId).expect(200);
      expect((finished.body as MemberImportResult).undo).toMatchObject({
        state: 'done', removed: 250, kept: 0,
      });
    } finally {
      releaseLock();
      await lockHolder;
    }
    const refused = await pendingExport!;
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('GYM_EXPORT_OUTDATED');
    const [afterExport] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'settings.data_exported'`;
    expect(afterExport!.count).toBe(0);
  });

  it('AC10 waits for a colleague transaction and keeps edited, paid and messaged members', async () => {
    const gym = await createGym(admin, 'AC10');
    const { draftId } = await importRows(gym, readyRows(3));
    const imported = await draftImportedRows(draftId);
    const editMember = imported.find((row) => row.fullName === 'Membre 1')!;
    const payMember = imported.find((row) => row.fullName === 'Membre 2')!;
    const messageMember = imported.find((row) => row.fullName === 'Membre 3')!;
    const payMembershipId = randomUUID();
    const payPeriodId = randomUUID();
    const payPaymentId = randomUUID();
    const messageMembershipId = randomUUID();
    const reminderId = randomUUID();
    let releaseColleague!: () => void;
    const colleagueGate = new Promise<void>((resolve) => { releaseColleague = resolve; });
    let colleagueReady!: () => void;
    const ready = new Promise<void>((resolve) => { colleagueReady = resolve; });
    const colleague = admin.begin(async (tx) => {
      await tx`UPDATE app.customers SET full_name = 'Membre 1 Modifié', updated_at = now()
        WHERE id = ${editMember.customerId}`;
      await tx`INSERT INTO app.memberships(
          id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status
        ) VALUES (
          ${payMembershipId}, ${gym.org}, ${gym.site}, ${payMember.customerId}, ${gym.plan},
          '2030-01-01', '2030-01-31', 'active'
        )`;
      await tx`INSERT INTO app.membership_periods(
          id, organization_id, site_id, customer_id, membership_id,
          starts_on, ends_on_exclusive, due_date, price_minor, status
        ) VALUES (
          ${payPeriodId}, ${gym.org}, ${gym.site}, ${payMember.customerId}, ${payMembershipId},
          '2030-01-01', '2030-02-01', '2030-01-01', 20000, 'expected'
        )`;
      await tx`INSERT INTO app.payments(
          id, organization_id, membership_period_id, amount_minor, received_at,
          recorded_by_auth_user_id, collected_site_id
        ) VALUES (
          ${payPaymentId}, ${gym.org}, ${payPeriodId}, 20000, now(), ${gym.owner}, ${gym.site}
        )`;
      await tx`INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
        VALUES (${gym.org}, ${payPeriodId}, ${payPaymentId})`;
      await tx`INSERT INTO app.memberships(
          id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status
        ) VALUES (
          ${messageMembershipId}, ${gym.org}, ${gym.site}, ${messageMember.customerId}, ${gym.plan},
          '2030-01-01', '2030-01-31', 'active'
        )`;
      await tx`INSERT INTO app.member_reminders(
          id, organization_id, customer_id, membership_id, kind, language, subject_date, sent_by_auth_user_id
        ) VALUES (
          ${reminderId}, ${gym.org}, ${messageMember.customerId}, ${messageMembershipId},
          'expired', 'fr', '2030-01-31', ${gym.owner}
        )`;
      colleagueReady();
      await colleagueGate;
    });
    await ready;
    let released = false;
    const releaseAndWait = async () => {
      if (released) return;
      released = true;
      releaseColleague();
      await colleague;
    };
    try {
      const pendingUndo = undoImport(gym, gym.owner, draftId).then((response) => response);
      await waitForUndoLockWait();
      const [stillPresent] = await observer<{ count: number }[]>`
        SELECT count(*)::int AS count FROM app.customers WHERE import_draft_id = ${draftId}`;
      expect(stillPresent!.count).toBe(3);
      await releaseAndWait();
      const undone = await pendingUndo;
      expect(undone.status).toBe(200);
      expect(undone.body as MemberImportResult).toMatchObject({
        draftId, status: 'imported', canContinue: false,
        counts: { imported: 3, refused: 0, skipped: 0, waiting: 0 },
        undo: { state: 'done', removed: 0, kept: 3 },
      });
    } finally {
      await releaseAndWait();
    }
    const preview = await undoPreview(gym, gym.owner, draftId, 'kept').expect(200);
    expect(preview.body).toMatchObject({
      state: 'done', removable: 0, kept: 3,
      keptByReason: { payment: 1, archive: 0, move: 0, message: 1, group: 0, edit: 1 },
    });
    const [preserved] = await admin<{
      editedName: string; period: number; payment: number; reminder: number; customers: number;
    }[]>`
      SELECT
        (SELECT full_name FROM app.customers WHERE id = ${editMember.customerId}) AS "editedName",
        (SELECT count(*)::int FROM app.membership_periods WHERE id = ${payPeriodId}) AS period,
        (SELECT count(*)::int FROM app.payments WHERE id = ${payPaymentId}) AS payment,
        (SELECT count(*)::int FROM app.member_reminders WHERE id = ${reminderId}) AS reminder,
        (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS customers`;
    expect(preserved).toEqual({
      editedName: 'Membre 1 Modifié', period: 1, payment: 1, reminder: 1, customers: 3,
    });
  });

  it('AC11 stops when the gym is suspended between groups and resumes after reactivation', async () => {
    const gym = await createGym(admin, 'AC11');
    const { draftId } = await importRows(gym, readyRows(250));
    await admin.unsafe(`
      CREATE FUNCTION private.test_suspend_undo_group() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
      BEGIN
        IF OLD.import_draft_id = '${draftId}'::uuid THEN
          UPDATE app.organizations SET status = 'suspended' WHERE id = '${gym.org}'::uuid;
        END IF;
        RETURN OLD;
      END;
      $$;
      CREATE TRIGGER test_suspend_undo_group AFTER DELETE ON app.customers
      FOR EACH ROW EXECUTE FUNCTION private.test_suspend_undo_group();
    `);
    let partial: MemberImportResult | undefined;
    try {
      const first = await undoImport(gym, gym.owner, draftId).expect(200);
      partial = first.body as MemberImportResult;
    } finally {
      await admin.unsafe(`
        DROP TRIGGER IF EXISTS test_suspend_undo_group ON app.customers;
        DROP FUNCTION IF EXISTS private.test_suspend_undo_group();
      `);
    }
    expect(partial!).toMatchObject({
      draftId, status: 'imported', canContinue: false, blockedReason: null,
      undo: { state: 'started', removed: 200, kept: 0 },
    });
    expect(partial!.undo.availableUntil).not.toBeNull();
    const [partialState] = await admin<{ status: string; customers: number; removed: number }[]>`
      SELECT
        (SELECT status FROM app.organizations WHERE id = ${gym.org}) AS status,
        (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS customers,
        (SELECT undo_removed_count FROM app.member_import_drafts WHERE id = ${draftId}) AS removed`;
    expect(partialState).toEqual({ status: 'suspended', customers: 50, removed: 200 });
    expect((await undoImport(gym, gym.owner, draftId).expect(409)).body.code)
      .toBe('ORGANIZATION_NOT_ACTIVE');

    await admin`UPDATE app.organizations SET status = 'active' WHERE id = ${gym.org}`;
    const resumed = await undoImport(gym, gym.owner, draftId).expect(200);
    expect(resumed.body as MemberImportResult).toMatchObject({
      draftId, status: 'imported', canContinue: false, blockedReason: null,
      counts: { imported: 250, refused: 0, skipped: 0, waiting: 0 },
      undo: { state: 'done', removed: 250, kept: 0 },
    });
    const [after] = await admin<{ customers: number; rows: number; removed: number }[]>`
      SELECT
        (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS customers,
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId}) AS rows,
        draft.undo_removed_count AS removed
      FROM app.member_import_drafts draft WHERE draft.id = ${draftId}`;
    expect(after).toEqual({ customers: 0, rows: 0, removed: 250 });
    const [undoneFlag] = await admin<{ undone: boolean }[]>`
      SELECT undone_at IS NOT NULL AS undone FROM app.member_import_drafts WHERE id = ${draftId}`;
    expect(undoneFlag!.undone).toBe(true);
    const events = await admin<{ metadata: Record<string, number> }[]>`
      SELECT metadata FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'member_import.undone'`;
    expect(events).toEqual([{ metadata: { removed: 250, kept: 0 } }]);
    const notifications = await admin<{ eventKey: string; message: string }[]>`
      SELECT event_key AS "eventKey", message FROM app.staff_notifications
      WHERE organization_id = ${gym.org} AND event_key = ${`member_import.undone:${draftId}`}`;
    expect(notifications).toEqual([{
      eventKey: `member_import.undone:${draftId}`,
      message: 'Import annulé : 250 membres retirés, 0 conservé.',
    }]);
  });

  it('AC13 limits preview and undo to the live owner creator and denies runtime column and delete writes', async () => {
    const gym = await createGym(admin, 'AC13 permissions');
    const otherGym = await createGym(admin, 'AC13 other');
    const cashier = randomUUID();
    const custom = randomUUID();
    const revokedOwner = randomUUID();
    const nextOwner = randomUUID();
    await admin`INSERT INTO auth.users(id) VALUES (${cashier}), (${custom}), (${revokedOwner}), (${nextOwner})`;
    const cashierRole = randomUUID();
    const customRole = randomUUID();
    await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES
      (${cashierRole}, ${gym.org}, 'Caisse', 1),
      (${customRole}, ${gym.org}, 'Gestion', 1)`;
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES
      (${cashierRole}, 'payments.collect'),
      (${cashierRole}, 'members.read'),
      (${customRole}, 'members.read'),
      (${customRole}, 'members.update'),
      (${customRole}, 'members.archive'),
      (${customRole}, 'closures.manage')`;
    const cashierMembership = randomUUID();
    const customMembership = randomUUID();
    const nextOwnerMembership = randomUUID();
    const oldOwnerMembership = randomUUID();
    await admin`INSERT INTO app.staff_memberships(
        id, organization_id, auth_user_id, role, custom_role_id, display_name, contact_email
      ) VALUES
      (${cashierMembership}, ${gym.org}, ${cashier}, NULL, ${cashierRole}, 'Caisse', 'caisse@example.test'),
      (${customMembership}, ${gym.org}, ${custom}, NULL, ${customRole}, 'Gestion', 'gestion@example.test'),
      (${nextOwnerMembership}, ${gym.org}, ${nextOwner}, 'manager', NULL, 'Nouveau', 'nouveau@example.test')`;
    await admin`INSERT INTO app.staff_memberships(
        id, organization_id, auth_user_id, role, custom_role_id, display_name, contact_email, revoked_at
      ) VALUES
      (${oldOwnerMembership}, ${gym.org}, ${revokedOwner}, 'owner', NULL, 'Ancien', 'ancien@example.test', now())`;
    await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES
      (${gym.org}, ${cashierMembership}, ${gym.site}),
      (${gym.org}, ${customMembership}, ${gym.site}),
      (${gym.org}, ${nextOwnerMembership}, ${gym.site})`;

    const { draftId } = await importRows(gym, readyRows(2));
    const imported = await draftImportedRows(draftId);

    for (const [token, org] of [
      [gym.manager, gym.org],
      [cashier, gym.org],
      [custom, gym.org],
      [revokedOwner, gym.org],
      [otherGym.owner, gym.org],
    ] as const) {
      const preview = await undoPreview(gym, token, draftId, 'removable').set('X-Organization-Id', org);
      expect(preview.status, token).toBe(403);
      expect(preview.body.code).toBe('FORBIDDEN');
      const undo = await undoImport(gym, token, draftId).set('X-Organization-Id', org);
      expect(undo.status, token).toBe(403);
      expect(undo.body.code).toBe('FORBIDDEN');
    }
    const otherGymPreview = await auth(otherGym.owner, otherGym.org)
      .get(`/member-imports/drafts/${draftId}/undo-preview?group=removable&after=0`).expect(404);
    expect(otherGymPreview.body.code).toBe('NOT_FOUND');
    const otherGymUndo = await auth(otherGym.owner, otherGym.org)
      .post(`/member-imports/drafts/${draftId}/undo`).expect(404);
    expect(otherGymUndo.body.code).toBe('NOT_FOUND');

    const updateFailure = await harness.database.withIdentityWrite(gym.owner, (tx) => tx.execute(sql`
      UPDATE app.customers SET import_draft_id = ${draftId}::uuid
      WHERE id = ${imported[0]!.customerId}::uuid RETURNING id`))
      .then(() => undefined, (error: unknown) => error);
    expectDatabaseCode(updateFailure, '42501');
    const deleteFailure = await harness.database.withIdentityWrite(gym.owner, (tx) => tx.execute(sql`
      DELETE FROM app.customers WHERE id = ${imported[0]!.customerId}::uuid RETURNING id`))
      .then(() => undefined, (error: unknown) => error);
    expectDatabaseCode(deleteFailure, '42501');
    const [privileges] = await admin<{
      internal: boolean; preview: boolean; undo: boolean;
    }[]>`
      SELECT
        has_function_privilege('gymtrack_runtime', 'private.import_undo_members(uuid,uuid,uuid[])', 'EXECUTE') AS internal,
        has_function_privilege('gymtrack_runtime', 'private.import_undo_preview(uuid,uuid,text,integer)', 'EXECUTE') AS preview,
        has_function_privilege('gymtrack_runtime', 'private.undo_member_import_group(uuid,uuid,integer)', 'EXECUTE') AS undo`;
    expect(privileges).toEqual({ internal: false, preview: true, undo: true });
    const [unchanged] = await admin<{ customers: number; rows: number; started: string | null }[]>`
      SELECT
        (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS customers,
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId}) AS rows,
        (SELECT undo_started_at::text FROM app.member_import_drafts WHERE id = ${draftId}) AS started`;
    expect(unchanged).toEqual({ customers: 2, rows: 2, started: null });

    const undone = await undoImport(gym, gym.owner, draftId).expect(200);
    expect(undone.body as MemberImportResult).toMatchObject({
      canContinue: false, blockedReason: null, undo: { state: 'done', removed: 2, kept: 0 },
    });
    const continued = await continueImport(gym, gym.owner, draftId).expect(200);
    expect(continued.body as MemberImportResult).toMatchObject({
      status: 'imported', canContinue: false, blockedReason: null,
      counts: { imported: 2, refused: 0, skipped: 0, waiting: 0 },
      undo: { state: 'done', removed: 2, kept: 0 },
    });
    expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(0);
    expect(await admin`SELECT id FROM app.memberships WHERE organization_id = ${gym.org}`).toHaveLength(0);
    expect(await admin`SELECT id FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'member_import.undone'`).toHaveLength(1);
    expect(await admin`SELECT id FROM app.staff_notifications
      WHERE organization_id = ${gym.org} AND event_key = ${`member_import.undone:${draftId}`}`).toHaveLength(1);

    const transferred = await importRows(gym, readyRows(1, 50));
    await admin`UPDATE app.staff_memberships SET revoked_at = now()
      WHERE organization_id = ${gym.org} AND auth_user_id = ${gym.owner}`;
    await admin`UPDATE app.staff_memberships SET role = 'owner'
      WHERE organization_id = ${gym.org} AND auth_user_id = ${nextOwner}`;
    const newOwnerPreview = await auth(nextOwner, gym.org)
      .get(`/member-imports/drafts/${transferred.draftId}/undo-preview?group=removable&after=0`).expect(404);
    expect(newOwnerPreview.body.code).toBe('NOT_FOUND');
    const newOwnerUndo = await auth(nextOwner, gym.org)
      .post(`/member-imports/drafts/${transferred.draftId}/undo`).expect(404);
    expect(newOwnerUndo.body.code).toBe('NOT_FOUND');
    const oldOwnerPreview = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${transferred.draftId}/undo-preview?group=removable&after=0`).expect(403);
    expect(oldOwnerPreview.body.code).toBe('FORBIDDEN');
    const oldOwnerUndo = await auth(gym.owner, gym.org)
      .post(`/member-imports/drafts/${transferred.draftId}/undo`).expect(403);
    expect(oldOwnerUndo.body.code).toBe('FORBIDDEN');
    const [transferUnchanged] = await admin<{ customers: number; rows: number; started: string | null }[]>`
      SELECT
        (SELECT count(*)::int FROM app.customers WHERE id IN (
          SELECT customer_id FROM app.member_import_rows WHERE draft_id = ${transferred.draftId}
        )) AS customers,
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${transferred.draftId}) AS rows,
        (SELECT undo_started_at::text FROM app.member_import_drafts WHERE id = ${transferred.draftId}) AS started`;
    expect(transferUnchanged).toEqual({ customers: 1, rows: 1, started: null });
  });

  it('AC13 removes an untouched dated member and keeps corrected, archived, moved, closed and closure-undone members', async () => {
    const gym = await createGym(admin, 'AC13 dated');
    const rows = Array.from({ length: 6 }, (_, index) => [
      `Daté ${index + 1}`, uniquePhone(700 + index), null, 'Mensuel', '31/12/2099',
    ]);
    const { draftId } = await importRows(gym, rows);
    const imported = await admin<{
      customerId: string; membershipId: string; fullName: string;
    }[]>`
      SELECT r.customer_id AS "customerId", m.id AS "membershipId", c.full_name AS "fullName"
      FROM app.member_import_rows r
      JOIN app.customers c ON c.organization_id = r.organization_id AND c.id = r.customer_id
      JOIN app.memberships m ON m.organization_id = r.organization_id AND m.customer_id = c.id
      WHERE r.draft_id = ${draftId} ORDER BY r.row_number`;
    expect(imported).toHaveLength(6);
    expect(imported.map((row) => row.fullName)).toEqual(
      ['Daté 1', 'Daté 2', 'Daté 3', 'Daté 4', 'Daté 5', 'Daté 6'],
    );
    const untouched = imported[0]!;
    const corrected = imported[1]!;
    const archived = imported[2]!;
    const moved = imported[3]!;
    const closed = imported[4]!;
    const undoneClosure = imported[5]!;

    const correctedState = await harness.database.withIdentityWrite(gym.owner, async (tx) => {
      const [row] = await tx.execute<{ result: { state: string } }>(sql`
        SELECT private.correct_imported_coverage(
          ${gym.org}::uuid, ${corrected.membershipId}::uuid, '2099-12-31'::date, '2100-01-15'::date
        ) AS result`);
      return row?.result.state;
    });
    expect(correctedState).toBe('corrected');
    const archivedResult = await harness.database.withIdentityWrite(gym.owner, async (tx) => {
      const [row] = await tx.execute<{ state: string; archivedCount: number }>(sql`
        SELECT state, archived_count AS "archivedCount"
        FROM private.owner_archive_members_batch(${gym.org}::uuid, ARRAY[${archived.customerId}::uuid])`);
      return row;
    });
    expect(archivedResult).toEqual({ state: 'archived', archivedCount: 1 });
    await admin`INSERT INTO app.member_site_moves(
        organization_id, customer_id, from_site_id, to_site_id, moved_at, moved_by_auth_user_id
      ) VALUES (
        ${gym.org}, ${moved.customerId}, ${gym.site}, ${gym.secondSite}, now(), ${gym.owner}
      )`;
    const closureId = await createClosure(admin, gym);
    await addClosureExtension(admin, gym, closureId, closed.customerId, closed.membershipId);
    await addClosureExtension(admin, gym, closureId, undoneClosure.customerId, undoneClosure.membershipId, true);

    const keptPreview = await undoPreview(gym, gym.owner, draftId, 'kept').expect(200);
    const kept = keptPreview.body as MemberImportUndoPreview;
    expect(kept).toMatchObject({
      state: 'available', removable: 1, kept: 5,
      keptByReason: { payment: 0, archive: 1, move: 1, message: 0, group: 2, edit: 1 },
    });
    expect(new Map(kept.members.map((member) => [member.fullName, member.reason]))).toEqual(new Map([
      ['Daté 2', 'edit'],
      ['Daté 3', 'archive'],
      ['Daté 4', 'move'],
      ['Daté 5', 'group'],
      ['Daté 6', 'group'],
    ]));
    const removedPreview = await undoPreview(gym, gym.owner, draftId, 'removable').expect(200);
    expect(removedPreview.body).toMatchObject({
      removable: 1, kept: 5,
      members: [{ fullName: 'Daté 1', reason: null }],
    });

    const undone = await undoImport(gym, gym.owner, draftId).expect(200);
    expect((undone.body as MemberImportResult).undo).toMatchObject({
      state: 'done', removed: 1, kept: 5,
    });
    const remaining = await admin<{ id: string; fullName: string }[]>`
      SELECT id, full_name AS "fullName" FROM app.customers
      WHERE organization_id = ${gym.org} ORDER BY member_code`;
    expect(remaining.map((row) => row.fullName)).toEqual(
      ['Daté 2', 'Daté 3', 'Daté 4', 'Daté 5', 'Daté 6'],
    );
    const [preserved] = await admin<{
      correctedEnd: string; archivedAt: string | null; archiveEvents: number; moves: number;
      extensions: number; undoneExtensions: number;
    }[]>`
      SELECT
        (SELECT end_date::text FROM app.memberships WHERE id = ${corrected.membershipId}) AS "correctedEnd",
        (SELECT archived_at::text FROM app.customers WHERE id = ${archived.customerId}) AS "archivedAt",
        (SELECT count(*)::int FROM app.member_archive_events WHERE customer_id = ${archived.customerId}) AS "archiveEvents",
        (SELECT count(*)::int FROM app.member_site_moves WHERE customer_id = ${moved.customerId}) AS moves,
        (SELECT count(*)::int FROM app.site_closure_extensions
          WHERE customer_id IN (${closed.customerId}, ${undoneClosure.customerId})) AS extensions,
        (SELECT count(*)::int FROM app.site_closure_extensions
          WHERE customer_id = ${undoneClosure.customerId} AND status = 'undone') AS "undoneExtensions"`;
    expect(preserved).toMatchObject({
      correctedEnd: '2100-01-15', archiveEvents: 1, moves: 1, extensions: 2, undoneExtensions: 1,
    });
    expect(preserved!.archivedAt).not.toBeNull();
    const [removed] = await admin<{
      customers: number; memberships: number;
    }[]>`
      SELECT
        (SELECT count(*)::int FROM app.customers WHERE id = ${untouched.customerId}) AS customers,
        (SELECT count(*)::int FROM app.memberships WHERE id = ${untouched.membershipId}) AS memberships`;
    expect(removed).toEqual({ customers: 0, memberships: 0 });
  });

  it('AC13 keeps a later imported_from_file membership on a member imported without a plan', async () => {
    const gym = await createGym(admin, 'AC13 later imported membership');
    const { draftId } = await importRows(gym, [
      ['Sans Plan', uniquePhone(801), null, null, null],
      ['Daté', uniquePhone(802), null, 'Mensuel', '31/12/2099'],
    ]);
    const imported = await draftImportedRows(draftId);
    const withoutPlan = imported.find((row) => row.fullName === 'Sans Plan')!;
    const dated = imported.find((row) => row.fullName === 'Daté')!;
    const laterMembership = randomUUID();
    await admin`
      WITH target AS (
        SELECT created_at FROM app.customers
        WHERE organization_id = ${gym.org} AND id = ${withoutPlan.customerId}
      )
      INSERT INTO app.memberships(
        id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status,
        imported_from_file, created_at, updated_at
      )
      SELECT ${laterMembership}, ${gym.org}, ${gym.site}, ${withoutPlan.customerId}, ${gym.plan},
        '2030-01-01', '2030-01-31', 'active', true,
        target.created_at + interval '1 second', target.created_at + interval '1 second'
      FROM target`;
    const preview = await undoPreview(gym, gym.owner, draftId, 'kept').expect(200);
    const kept = preview.body as MemberImportUndoPreview;
    expect(kept).toMatchObject({
      state: 'available', removable: 1, kept: 1,
      keptByReason: { payment: 0, archive: 0, move: 0, message: 0, group: 0, edit: 1 },
      members: [{ fullName: 'Sans Plan', reason: 'edit' }],
    });
    const removable = await undoPreview(gym, gym.owner, draftId, 'removable').expect(200);
    expect(removable.body).toMatchObject({
      removable: 1, kept: 1,
      members: [{ fullName: 'Daté', reason: null }],
    });
    const undone = await undoImport(gym, gym.owner, draftId).expect(200);
    expect((undone.body as MemberImportResult).undo).toMatchObject({
      state: 'done', removed: 1, kept: 1,
    });
    const remaining = await admin<{ id: string; fullName: string; memberships: number }[]>`
      SELECT c.id, c.full_name AS "fullName",
        (SELECT count(*)::int FROM app.memberships m
          WHERE m.organization_id = ${gym.org} AND m.customer_id = c.id) AS memberships
      FROM app.customers c WHERE c.organization_id = ${gym.org} ORDER BY c.member_code`;
    expect(remaining).toEqual([{ id: withoutPlan.customerId, fullName: 'Sans Plan', memberships: 1 }]);
    expect(remaining[0]!.id).not.toBe(dated.customerId);
    expect(await admin`SELECT id FROM app.memberships WHERE id = ${laterMembership}`).toHaveLength(1);
  });

  it('AC12 keeps the additive result fields read by the production web contract', async () => {
    const gym = await createGym(admin, 'AC12');
    const { result } = await importRows(gym, readyRows(2));
    expect(Object.keys(result).sort()).toEqual([
      'blockedReason', 'canContinue', 'confirmedAt', 'counts', 'draftId', 'expired', 'expiresAt',
      'freePlaces', 'previewCounts', 'refusedCsvAvailable', 'running', 'siteId', 'siteName',
      'status', 'undo',
    ]);
    expect(result).toMatchObject({
      draftId: expect.any(String), siteId: gym.site, siteName: 'Centre', status: 'imported',
      running: false, canContinue: false, blockedReason: null,
      counts: { imported: 2, refused: 0, skipped: 0, waiting: 0 },
      previewCounts: { total: 2, ready: 2, duplicate: 0, error: 0, skipped: 0, corrected: 0, selected: 2 },
      freePlaces: { memberLimit: null, membersUsed: 2, freePlaces: null },
      expired: false, refusedCsvAvailable: false,
      undo: { state: 'available', removed: 0, kept: 0 },
    });
    expect(result.confirmedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(result.expiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(result.undo.availableUntil).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('AC15 undoes 2,000 members in at most 11 transactions within budgets', async () => {
    const gym = await createGym(admin, 'AC15');
    const created = await uploadDraft(gym, gym.owner, csv(datedReadyRows(2000))).expect(201);
    const draftId = created.body.id as string;
    const confirmed = await confirmImport(gym, gym.owner, draftId).expect(200);
    expect(confirmed.body as MemberImportResult).toMatchObject({
      status: 'imported', counts: { imported: 2000, refused: 0, skipped: 0, waiting: 0 },
    });

    const client = harness.database.db.$client as unknown as { options: { debug?: unknown } };
    const database = harness.database as unknown as {
      withIdentityWrite: (
        authUserId: string,
        work: (tx: unknown) => Promise<unknown>,
        bind?: unknown,
      ) => Promise<unknown>;
    };
    const originalDebug = client.options.debug;
    const originalWrite = database.withIdentityWrite;
    const boundWrite = originalWrite.bind(harness.database);
    const statements: Array<{ text: string; at: number }> = [];
    const transactionMs: number[] = [];
    client.options.debug = (_connection: number, text: string) => {
      statements.push({ text, at: performance.now() });
    };
    database.withIdentityWrite = async (authUserId, work, bind) => {
      const started = performance.now();
      try {
        return await boundWrite(authUserId, work, bind);
      } finally {
        transactionMs.push(performance.now() - started);
      }
    };
    let undone: MemberImportResult | undefined;
    let undoSent = 0;
    try {
      const started = performance.now();
      const response = await undoImport(gym, gym.owner, draftId).expect(200);
      undoSent = Math.round(performance.now() - started);
      undone = response.body as MemberImportResult;
    } finally {
      database.withIdentityWrite = originalWrite;
      client.options.debug = originalDebug;
    }
    const finishedAt = performance.now();
    const gaps = statements.map((statement, index) => ({
      text: statement.text,
      ms: Math.round((statements[index + 1]?.at ?? finishedAt) - statement.at),
    }));
    const measured = gaps.filter((statement) =>
      /^\s*(?:WITH|INSERT|UPDATE|DELETE|SELECT)\b/i.test(statement.text)
      && !statement.text.trim().toLowerCase().startsWith('select set_config'));
    const slowest = measured.reduce(
      (worst, current) => current.ms > worst.ms ? current : worst,
      { text: '', ms: 0 },
    );
    const undoFunctionCalls = statements.filter((statement) =>
      statement.text.includes('private.undo_member_import_group'));
    expect(undoFunctionCalls).toHaveLength(11);
    const resultSnapshotCalls = statements.filter((statement) =>
      statement.text.includes('"undoRemoved"'));
    expect(resultSnapshotCalls).toHaveLength(1);
    expect(transactionMs).toHaveLength(11);
    const slowestTransaction = Math.max(...transactionMs);
    expect(undoSent).toBeLessThan(60_000);
    expect(measured.length).toBeGreaterThan(20);
    expect(measured.length).toBeLessThan(100);
    expect(slowest.ms).toBeGreaterThan(0);
    expect(slowest.ms).toBeLessThan(2_000);
    expect(slowestTransaction).toBeLessThan(3_000);
    expect(undone!).toMatchObject({
      draftId, status: 'imported', running: false, canContinue: false, blockedReason: null,
      counts: { imported: 2000, refused: 0, skipped: 0, waiting: 0 },
      undo: { state: 'done', availableUntil: null, removed: 2000, kept: 0 },
    });
    console.info(`[measure] member import undo 2000 members: undo=${undoSent}ms transactions=${transactionMs.length} statements=${measured.length} slowestStatement=${slowest.ms}ms slowestTransaction=${Math.round(slowestTransaction)}ms`);
    const [state] = await admin<{
      customers: number; memberships: number; rows: number; removed: number; kept: number;
    }[]>`
      SELECT
        (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS customers,
        (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${gym.org}) AS memberships,
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId}) AS rows,
        draft.undo_removed_count AS removed, draft.undo_kept_count AS kept
      FROM app.member_import_drafts draft WHERE draft.id = ${draftId}`;
    expect(state).toEqual({ customers: 0, memberships: 0, rows: 0, removed: 2000, kept: 0 });
    expect(await admin`SELECT id FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'member_import.undone'`).toHaveLength(1);
    expect(await admin`SELECT id FROM app.staff_notifications
      WHERE organization_id = ${gym.org} AND event_key = ${`member_import.undone:${draftId}`}`).toHaveLength(1);
    const [activity] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM pg_stat_activity
      WHERE datname = current_database()
        AND usename = 'gymtrack_runtime'
        AND xact_start IS NOT NULL`;
    expect(activity!.count).toBe(0);
  });
});
