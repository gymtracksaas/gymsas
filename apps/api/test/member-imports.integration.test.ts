import { type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { GymHistoryModule } from '../src/gym-history/gym-history.module.js';
import { MemberImportDraftsService } from '../src/member-imports/member-import-drafts.service.js';
import { MemberImportsModule } from '../src/member-imports/member-imports.module.js';
import {
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

type Admin = CustomerPostgresHarness['admin'];

type Gym = {
  org: string;
  owner: string;
  site: string;
  secondSite: string;
  manager: string;
  zeroSiteManager: string;
};

async function createGym(admin: Admin, label: string): Promise<Gym> {
  const gym: Gym = {
    org: randomUUID(), owner: randomUUID(), site: randomUUID(), secondSite: randomUUID(),
    manager: randomUUID(), zeroSiteManager: randomUUID(),
  };
  await admin`INSERT INTO auth.users(id) VALUES (${gym.owner}), (${gym.manager}), (${gym.zeroSiteManager})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status)
    VALUES (${gym.org}, ${`Import ${label}`}, ${`import-${gym.org}`}, 'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name)
    VALUES (${gym.site}, ${gym.org}, 'Centre'), (${gym.secondSite}, ${gym.org}, 'Annexe')`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,display_name,contact_email) VALUES
    (${randomUUID()}, ${gym.org}, ${gym.owner}, 'owner', 'Karim Alaoui', 'karim@example.test'),
    (${randomUUID()}, ${gym.org}, ${gym.manager}, 'manager', 'Salma Manager', 'salma@example.test'),
    (${randomUUID()}, ${gym.org}, ${gym.zeroSiteManager}, 'manager', 'Nada Manager', 'nada@example.test')`;
  const [managerMembership] = await admin<{ id: string }[]>`
    SELECT id FROM app.staff_memberships
    WHERE organization_id = ${gym.org} AND auth_user_id = ${gym.manager}`;
  await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
    VALUES (${gym.org}, ${managerMembership!.id}, ${gym.site})`;
  await admin`INSERT INTO app.membership_plans(organization_id,name,duration_months,price) VALUES (${gym.org}, 'Mensuel', 1, 200)`;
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

function readyRows(count: number, start = 0): string[][] {
  return Array.from({ length: count }, (_, index) => {
    const n = start + index + 1;
    return [`Membre ${n}`, uniquePhone(n), `membre${n}@example.test`, 'Mensuel', '31/12/2027'];
  });
}

describe('member import drafts on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: Admin;
  let app: INestApplication;
  let gym: Gym;
  let otherGym: Gym;
  let drafts: MemberImportDraftsService;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 2 });
    admin = harness.admin;
    gym = await createGym(admin, 'Atlas');
    otherGym = await createGym(admin, 'Rif');
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule,
        MemberImportsModule,
        GymHistoryModule,
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue(harness.database)
      .overrideProvider(SupabaseJwtService)
      .useValue({ verify: async (token: string) => ({ id: token }) })
      .compile();
    app = module.createNestApplication();
    await app.init();
    drafts = new MemberImportDraftsService(new CredentialGateService(harness.database));
  }, 180_000);

  afterEach(async () => {
    await admin`DELETE FROM app.member_import_rows WHERE organization_id IN (${gym.org}, ${otherGym.org})`;
    await admin`DELETE FROM app.staff_notifications WHERE organization_id IN (${gym.org}, ${otherGym.org})`;
    await admin`DELETE FROM private.audit_event_personal_values
      WHERE event_id IN (SELECT id FROM private.audit_events WHERE organization_id IN (${gym.org}, ${otherGym.org}))`;
    await admin`DELETE FROM private.audit_events WHERE organization_id IN (${gym.org}, ${otherGym.org})`;
    await admin`DELETE FROM app.gym_subscriptions WHERE organization_id IN (${gym.org}, ${otherGym.org})`;
    await admin`DELETE FROM app.memberships WHERE organization_id IN (${gym.org}, ${otherGym.org})`;
    await admin`DELETE FROM app.customers WHERE organization_id IN (${gym.org}, ${otherGym.org})`;
    await admin`DELETE FROM app.member_import_drafts WHERE organization_id IN (${gym.org}, ${otherGym.org})`;
    await admin`DELETE FROM app.membership_plans
      WHERE organization_id IN (${gym.org}, ${otherGym.org}) AND lower(btrim(name)) <> 'mensuel'`;
  });

  afterAll(async () => {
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

  it('AC1 counts ready rows, duplicates and errors for a 215-row preview', async () => {
    await admin`INSERT INTO app.customers(organization_id,site_id,full_name,first_name,last_name,phone)
      VALUES (${gym.org}, ${gym.site}, 'Existant Un', 'Existant', 'Un', ${uniquePhone(999999)})`;
    const rows: Array<Array<string | null>> = [];
    for (let index = 0; index < 8; index += 1) {
      rows.push([`Doublon ${index}`, uniquePhone(999999), null, 'Mensuel', '31/12/2027']);
    }
    rows.push(...readyRows(200).slice(0, 200));
    rows.push(['Erreur tel 1', 'pas-un-numero', null, null, null]);
    rows.push(['Erreur tel 2', '123', null, null, null]);
    rows.push(['Erreur tel 3', 'abc', null, null, null]);
    rows.push(['Erreur date 1', uniquePhone(900001), null, null, '32/13/2027']);
    rows.push(['Erreur date 2', uniquePhone(900002), null, null, '2027-02-30']);
    rows.push(['Erreur date 3', uniquePhone(900003), null, null, 'demain']);
    rows.push(['', uniquePhone(900004), null, null, null]);
    expect(rows).toHaveLength(215);

    const created = await uploadDraft(gym, gym.owner, csv(rows)).expect(201);
    expect(created.body).toMatchObject({
      status: 'draft', totalRows: 215,
      counts: { total: 215, ready: 200, duplicate: 8, error: 7, skipped: 0, corrected: 0 },
    });
    const detail = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${created.body.id}?pageSize=100`).expect(200);
    const listed = await auth(gym.owner, gym.org).get('/member-imports/drafts').expect(200);
    const isoInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
    for (const summary of [created.body, detail.body, listed.body.items[0]]) {
      expect(summary).toMatchObject({
        id: created.body.id,
        expiresAt: expect.stringMatching(isoInstant),
        createdAt: expect.stringMatching(isoInstant),
        updatedAt: expect.stringMatching(isoInstant),
      });
    }
    expect(detail.body.counts).toEqual({ total: 215, ready: 200, duplicate: 8, error: 7, skipped: 0, corrected: 0, selected: 200 });
    const filtered = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${created.body.id}?status=error&pageSize=100`).expect(200);
    expect(filtered.body.rows.items).toHaveLength(7);
    expect(filtered.body.rows.items.every((row: { state: string }) => row.state === 'error')).toBe(true);
  });

  it('AC2 caps selection at the 20 free places and never cuts rows silently', async () => {
    await setMemberLimit(admin, gym.org, 20);
    const created = await uploadDraft(gym, gym.owner, csv(readyRows(200))).expect(201);
    expect(created.body).toMatchObject({
      freePlaces: { memberLimit: 20, membersUsed: 0, freePlaces: 20 },
      allReadySelected: false,
      counts: { ready: 200, selected: 0 },
    });
    const tooMany = Array.from({ length: 21 }, (_, index) => index + 2);
    const refused = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${created.body.id}/selection`)
      .send({ selectedRowNumbers: tooMany }).expect(409);
    expect(refused.body.code).toBe('IMPORT_SELECTION_LIMIT_REACHED');
    const chosen = tooMany.slice(0, 20);
    const selected = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${created.body.id}/selection`)
      .send({ selectedRowNumbers: chosen }).expect(200);
    expect(selected.body.counts).toMatchObject({ selected: 20, ready: 200 });
    const selectedDetail = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${created.body.id}`).expect(200);
    expect(selectedDetail.body.selectedRowNumbers).toEqual(chosen);
    const replaced = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${created.body.id}/selection`)
      .send({ selectedRowNumbers: [2, 3] }).expect(200);
    expect(replaced.body.counts.selected).toBe(2);
    const invalidRow = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${created.body.id}/selection`)
      .send({ selectedRowNumbers: [9999] }).expect(400);
    expect(invalidRow.body.code).toBe('VALIDATION_ERROR');
  });

  it('AC3 AC8 rechecks only the old and new phone or close-name group and counts both directions', async () => {
    const rows: Array<Array<string | null>> = [];
    for (let rowNumber = 2; rowNumber <= 60; rowNumber += 1) {
      const n = rowNumber;
      if (rowNumber === 10) rows.push(['Amina Groupe', uniquePhone(500), null, null, null]);
      else if (rowNumber === 20) rows.push(['Salma Groupe', uniquePhone(500), null, null, null]);
      else if (rowNumber === 30) rows.push(['Nadia Autre', uniquePhone(530), null, null, null]);
      else rows.push([`Membre ${n}`, uniquePhone(n), null, null, null]);
    }
    const created = await uploadDraft(gym, gym.owner, csv(rows)).expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({ duplicate: 2, ready: 57 });
    const before = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${draftId}?page=1&pageSize=100`).expect(200);
    type RowBody = { rowNumber: number; state: string; duplicateMatches: Array<Record<string, unknown>> };
    const byNumber = (items: RowBody[], rowNumber: number) =>
      items.find((row) => row.rowNumber === rowNumber) as RowBody;
    const initial10 = byNumber(before.body.rows.items, 10);
    const initial20 = byNumber(before.body.rows.items, 20);
    expect(initial10.duplicateMatches).toContainEqual(expect.objectContaining({ kind: 'row', rowNumber: 20, samePhone: true }));
    expect(initial20.duplicateMatches).toContainEqual(expect.objectContaining({ kind: 'row', rowNumber: 10, samePhone: true }));

    const corrected = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/20`)
      .send({ phone: uniquePhone(520) }).expect(200);
    expect(corrected.body.counts).toMatchObject({ duplicate: 0, ready: 59, corrected: 1 });
    const affected10 = byNumber(corrected.body.affected, 10);
    expect(affected10.state).toBe('ready');
    expect(affected10.duplicateMatches).toEqual([]);
    expect(corrected.body.row).toMatchObject({ rowNumber: 20, phone: uniquePhone(520), state: 'ready', wasCorrected: true });

    const changed30 = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/30`)
      .send({ phone: uniquePhone(500) }).expect(200);
    expect(changed30.body.counts).toMatchObject({ duplicate: 2, corrected: 2 });
    const changed10 = byNumber(changed30.body.affected, 10);
    const changedRow30 = byNumber(changed30.body.affected, 30);
    expect(changed10.state).toBe('duplicate');
    expect(changed10.duplicateMatches).toContainEqual(expect.objectContaining({ kind: 'row', rowNumber: 30, samePhone: true }));
    expect(changedRow30.state).toBe('duplicate');
    expect(changedRow30.duplicateMatches).toContainEqual(expect.objectContaining({ kind: 'row', rowNumber: 10, samePhone: true }));

    const skipped = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/10`)
      .send({ skipped: true }).expect(200);
    expect(skipped.body.counts).toMatchObject({ skipped: 1, duplicate: 0, ready: 58 });
    expect(byNumber(skipped.body.affected, 30)).toMatchObject({ state: 'ready', duplicateMatches: [] });
    const restored = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/10`)
      .send({ skipped: false }).expect(200);
    expect(restored.body.counts).toMatchObject({ skipped: 0, duplicate: 2 });
    expect(byNumber(restored.body.affected, 30).state).toBe('duplicate');
  });

  it('AC4 shows the same person twice in the file together and AC5 reopens the corrected draft', async () => {
    const created = await uploadDraft(gym, gym.owner, csv([
      ['Fatima Zahra El Alami', uniquePhone(600), null, null, null],
      ['Fatima Zahra El Alami', uniquePhone(600), null, null, null],
      ['Autre Personne', uniquePhone(601), null, null, null],
    ])).expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({ ready: 1, duplicate: 2 });
    const page = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${draftId}`).expect(200);
    const items = page.body.rows.items;
    expect(items[0].duplicateMatches).toContainEqual(expect.objectContaining({ kind: 'row', rowNumber: 3, samePhone: true, sameName: true }));
    expect(items[1].duplicateMatches).toContainEqual(expect.objectContaining({ kind: 'row', rowNumber: 2, samePhone: true, sameName: true }));

    const patched = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/2`)
      .send({ phone: uniquePhone(602), email: 'fatima@example.test' }).expect(200);
    const edited = patched.body.row;
    expect(edited).toMatchObject({ phone: uniquePhone(602), email: 'fatima@example.test', wasCorrected: true });

    const reopened = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${draftId}`).expect(200);
    expect(reopened.body.rows.items[0]).toMatchObject({
      phone: uniquePhone(602), email: 'fatima@example.test', wasCorrected: true, state: 'duplicate',
    });
    expect(reopened.body.counts).toMatchObject({ corrected: 1, duplicate: 2 });
    const list = await auth(gym.owner, gym.org).get('/member-imports/drafts').expect(200);
    expect(list.body.items).toContainEqual(expect.objectContaining({ id: draftId, counts: expect.objectContaining({ corrected: 1 }) }));
  });

  it('AC6 opens a 2,000-row preview with 2,000 existing members in pages and measures set-based checks', async () => {
    const existing = Array.from({ length: 2000 }, (_, index) => {
      if (index < 200) {
        const n = index + 1;
        return { full_name: `Membre ${n}`, first_name: 'Membre', last_name: `${n}`, phone: uniquePhone(n) };
      }
      if (index < 500) {
        const n = index + 1;
        return { full_name: `Membre ${n} Bis`, first_name: 'Membre', last_name: `${n} Bis`, phone: uniquePhone(300000 + index) };
      }
      const n = index + 1;
      return { full_name: `Ancien ${n}`, first_name: 'Ancien', last_name: `${n}`, phone: uniquePhone(100000 + index) };
    });
    await admin`INSERT INTO app.customers(organization_id, site_id, full_name, first_name, last_name, phone)
      SELECT ${gym.org}::uuid, ${gym.site}::uuid, item.full_name, item.first_name, item.last_name, item.phone
      FROM jsonb_to_recordset(${admin.json(existing)})
        AS item(full_name text, first_name text, last_name text, phone text)`;
    const rows = readyRows(2000);
    const file = csv(rows);
    const client = harness.database.db.$client as unknown as { options: { debug?: unknown } };
    const previousDebug = client.options.debug;
    const statements: Array<{ text: string; values: unknown[]; at: number }> = [];
    client.options.debug = (_connection: number, text: string, values?: unknown[]) => {
      statements.push({ text, values: values ?? [], at: performance.now() });
    };
    let created: { body: Record<string, unknown> } = { body: {} };
    let createMs = 0;
    try {
      const started = performance.now();
      const response = await uploadDraft(gym, gym.owner, file).expect(201);
      createMs = Math.round(performance.now() - started);
      created = response;
    } finally {
      client.options.debug = previousDebug;
    }
    const finishedAt = performance.now();
    const gaps = statements.map((statement, index) => ({
      text: statement.text,
      values: statement.values,
      ms: Math.round((statements[index + 1]?.at ?? finishedAt) - statement.at),
    }));
    const measured = gaps.filter((statement) =>
      /^\s*(?:WITH|INSERT|UPDATE|DELETE|SELECT)\b/i.test(statement.text)
      && !statement.text.trim().toLowerCase().startsWith('select set_config'));
    const slowest = measured.reduce((worst, current) => current.ms > worst.ms ? current : worst, { text: '', values: [], ms: 0 });
    const refresh = gaps.find((statement) => statement.text.includes('UPDATE app.member_import_rows target_row'));
    expect(created!.body.counts).toMatchObject({ total: 2000, ready: 1800, duplicate: 200 });
    const draftId = created!.body.id as string;
    const pageStarted = performance.now();
    const first = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${draftId}?page=1&pageSize=100`).expect(200);
    const last = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${draftId}?page=20&pageSize=100`).expect(200);
    const pageMs = Math.round(performance.now() - pageStarted);
    expect(first.body.rows).toMatchObject({ page: 1, pageSize: 100, totalFiltered: 2000, totalPages: 20, hasMore: true });
    expect(first.body.rows.items).toHaveLength(100);
    expect(first.body.rows.items[0].rowNumber).toBe(2);
    expect(last.body.rows.items).toHaveLength(100);
    expect(last.body.rows.items.at(-1).rowNumber).toBe(2001);
    expect(last.body.rows.hasMore).toBe(false);
    const overflow = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${draftId}?pageSize=101`).expect(400);
    expect(overflow.body.code).toBe('VALIDATION_ERROR');
    expect(createMs).toBeLessThan(5_000);
    expect(slowest.ms).toBeGreaterThan(0);
    expect(slowest.ms).toBeLessThan(2_000);
    console.info(`[measure] member import 2000 rows + 2000 existing members (200 matches): create=${createMs}ms pages=${pageMs}ms slowest=${slowest.ms}ms (${slowest.text.replace(/\s+/g, ' ').slice(0, 80)})`);
    const explainStatement = refresh ?? slowest;
    expect(explainStatement.text).toContain('UPDATE app.member_import_rows target_row');
    let plan = '';
    const rollbackExplain = new Error('rollback explain');
    try {
      await admin.begin(async (tx) => {
        await tx`SELECT set_config('enable_nestloop', 'off', true), set_config('jit', 'off', true)`;
        const result = await tx.unsafe<Record<string, string>[]>(
          `EXPLAIN (ANALYZE, BUFFERS) ${explainStatement.text}`,
          explainStatement.values as Array<string | number | boolean | null>,
        );
        plan = result.map((row) => row['QUERY PLAN']).join('\n');
        throw rollbackExplain;
      });
    } catch (error) {
      if (error !== rollbackExplain) throw error;
    }
    console.info(`[measure] EXPLAIN (ANALYZE, BUFFERS) of the duplicate refresh:\n${plan}`);
  });

  it('keeps 2,000 rows with one shared name and phone and 2,000 existing members linear and shows the same five matches', async () => {
    const sharedName = 'Famille Partagée';
    const sharedPhone = uniquePhone(888888);
    await admin`INSERT INTO app.customers(
        organization_id, site_id, full_name, first_name, last_name, phone, created_at
      )
      SELECT ${gym.org}::uuid, ${gym.site}::uuid, ${sharedName}, 'Famille', 'Partagée',
        ${sharedPhone}, '2026-01-01T00:00:00Z'::timestamptz + ordinal * interval '1 second'
      FROM generate_series(1, 2000) AS ordinal`;
    const expectedMembers = await admin<{ id: string }[]>`
      SELECT id FROM app.customers
      WHERE organization_id = ${gym.org} ORDER BY created_at DESC, id DESC LIMIT 5`;
    const sharedRows = Array.from({ length: 2000 }, () => [sharedName, sharedPhone, null, null, null]);
    const file = csv(sharedRows);
    const client = harness.database.db.$client as unknown as { options: { debug?: unknown } };
    const previousDebug = client.options.debug;
    const statements: Array<{ text: string; values: unknown[]; at: number }> = [];
    client.options.debug = (_connection: number, text: string, values?: unknown[]) => {
      statements.push({ text, values: values ?? [], at: performance.now() });
    };
    let created: { body: Record<string, unknown> } = { body: {} };
    let createMs = 0;
    try {
      const started = performance.now();
      const response = await uploadDraft(gym, gym.owner, file).expect(201);
      createMs = Math.round(performance.now() - started);
      created = response;
    } finally {
      client.options.debug = previousDebug;
    }
    const finishedAt = performance.now();
    const slowest = statements
      .map((statement, index) => ({
        text: statement.text,
        ms: Math.round((statements[index + 1]?.at ?? finishedAt) - statement.at),
      }))
      .filter((statement) =>
        /^\s*(?:WITH|INSERT|UPDATE|DELETE|SELECT)\b/i.test(statement.text)
        && !statement.text.trim().toLowerCase().startsWith('select set_config'))
      .reduce((worst, current) => current.ms > worst.ms ? current : worst, { text: '', ms: 0 });
    expect(created!.body.counts).toMatchObject({ total: 2000, ready: 0, duplicate: 2000, error: 0 });
    expect(createMs).toBeLessThan(5_000);
    expect(slowest.ms).toBeGreaterThan(0);
    expect(slowest.ms).toBeLessThan(2_000);
    console.info(`[measure] member import 2000 rows sharing one name and phone + 2000 existing members: create=${createMs}ms slowest=${slowest.ms}ms (${slowest.text.replace(/\s+/g, ' ').slice(0, 80)})`);

    const draftId = created!.body.id as string;
    const corrected = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/1501`)
      .send({ planName: 'Mensuel' }).expect(200);
    expect(corrected.body.row).toMatchObject({ rowNumber: 1501, planName: 'Mensuel', state: 'duplicate' });
    expect(corrected.body.affected.map((row: { rowNumber: number }) => row.rowNumber)).toEqual([1501]);
    const first = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${draftId}?page=1&pageSize=25`).expect(200);
    const firstRow = first.body.rows.items[0];
    expect(firstRow.rowNumber).toBe(2);
    expect(firstRow.duplicateMatches).toHaveLength(10);
    expect(firstRow.duplicateMatches
      .filter((match: { kind: string }) => match.kind === 'member')
      .map((match: { id: string }) => match.id))
      .toEqual(expectedMembers.map((member) => member.id));
    expect(firstRow.duplicateMatches
      .filter((match: { kind: string }) => match.kind === 'row')
      .map((match: { rowNumber: number }) => match.rowNumber))
      .toEqual([3, 4, 5, 6, 7]);
    const fourthPage = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${draftId}?page=4&pageSize=25`).expect(200);
    const row100 = fourthPage.body.rows.items.find((row: { rowNumber: number }) => row.rowNumber === 100);
    expect(row100.duplicateMatches
      .filter((match: { kind: string }) => match.kind === 'row')
      .map((match: { rowNumber: number }) => match.rowNumber))
      .toEqual([2, 3, 4, 5, 6]);
  });

  it('AC7 expires drafts after 24 hours, keeps saved drafts 7 days, and deletes rows only on a write', async () => {
    const created = await uploadDraft(gym, gym.owner, csv(readyRows(3))).expect(201);
    const draftId = created.body.id as string;
    const [fresh] = await admin<{ expiresInHours: number }[]>`
      SELECT extract(epoch FROM (expires_at - now())) / 3600 AS "expiresInHours"
      FROM app.member_import_drafts WHERE id = ${draftId}`;
    expect(Number(fresh!.expiresInHours)).toBeGreaterThan(23);
    expect(Number(fresh!.expiresInHours)).toBeLessThan(25);

    const saved = await auth(gym.owner, gym.org)
      .post(`/member-imports/drafts/${draftId}/save`).expect(200);
    expect(saved.body.savedOnPurpose).toBe(true);
    const [longer] = await admin<{ expiresInHours: number }[]>`
      SELECT extract(epoch FROM (expires_at - now())) / 3600 AS "expiresInHours"
      FROM app.member_import_drafts WHERE id = ${draftId}`;
    expect(Number(longer!.expiresInHours)).toBeGreaterThan(167);
    expect(Number(longer!.expiresInHours)).toBeLessThan(169);
    const savedAgain = await auth(gym.owner, gym.org)
      .post(`/member-imports/drafts/${draftId}/save`).expect(200);
    expect(savedAgain.body.expiresAt).toBe(saved.body.expiresAt);

    await admin`UPDATE app.member_import_drafts SET expires_at = now() - interval '1 second' WHERE id = ${draftId}`;
    const gone = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${draftId}`).expect(410);
    expect(gone.body.code).toBe('IMPORT_DRAFT_EXPIRED');
    const [retained] = await admin<{ drafts: number; rows: number }[]>`
      SELECT (SELECT count(*)::int FROM app.member_import_drafts WHERE id = ${draftId}) AS drafts,
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId}) AS rows`;
    expect(retained).toEqual({ drafts: 1, rows: 3 });
    const listed = await auth(gym.owner, gym.org).get('/member-imports/drafts').expect(200);
    expect(listed.body.items.map((item: { id: string }) => item.id)).not.toContain(draftId);
    const expiredWrite = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/2`).send({ skipped: true }).expect(410);
    expect(expiredWrite.body.code).toBe('IMPORT_DRAFT_EXPIRED');
    const [remaining] = await admin<{ drafts: number; rows: number }[]>`
      SELECT (SELECT count(*)::int FROM app.member_import_drafts WHERE id = ${draftId}) AS drafts,
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId}) AS rows`;
    expect(remaining).toEqual({ drafts: 0, rows: 0 });

    const unsaved = await uploadDraft(gym, gym.owner, csv(readyRows(4))).expect(201);
    await admin`UPDATE app.member_import_drafts SET expires_at = now() - interval '1 second' WHERE id = ${unsaved.body.id}`;
    const unsavedGone = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${unsaved.body.id}/rows/2`).send({ skipped: true }).expect(410);
    expect(unsavedGone.body.code).toBe('IMPORT_DRAFT_EXPIRED');
    const [unsavedRows] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.member_import_rows WHERE draft_id = ${unsaved.body.id}`;
    expect(unsavedRows!.count).toBe(0);
  });

  it('AC9 cancels with a 200-row preview, deletes the draft and rows, and logs numbers only', async () => {
    const created = await uploadDraft(gym, gym.owner, csv(readyRows(200))).expect(201);
    const draftId = created.body.id as string;
    const cancelled = await auth(gym.owner, gym.org)
      .post(`/member-imports/drafts/${draftId}/cancel`).expect(200);
    expect(cancelled.body).toMatchObject({
      draftId, counts: { total: 200, ready: 200 },
    });
    const [remaining] = await admin<{ drafts: number; rows: number }[]>`
      SELECT (SELECT count(*)::int FROM app.member_import_drafts WHERE id = ${draftId}) AS drafts,
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId}) AS rows`;
    expect(remaining).toEqual({ drafts: 0, rows: 0 });
    const reopened = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${draftId}`).expect(409);
    expect(reopened.body.code).toBe('IMPORT_DRAFT_CANCELLED');
    const saveReopened = await auth(gym.owner, gym.org)
      .post(`/member-imports/drafts/${draftId}/save`).expect(409);
    expect(saveReopened.body.code).toBe('IMPORT_DRAFT_CANCELLED');

    const [event] = await admin<{ metadata: Record<string, number>; memberId: string | null; historyCategory: string }[]>`
      SELECT metadata, member_id AS "memberId", history_category AS "historyCategory"
      FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'member_import.cancelled'`;
    expect(event!.historyCategory).toBe('member');
    expect(event!.memberId).toBeNull();
    expect(Object.keys(event!.metadata).sort((left, right) => left.localeCompare(right)))
      .toEqual(['correctedRows', 'duplicateRows', 'errorRows', 'readyRows', 'skippedRows', 'totalRows']);
    expect(JSON.stringify(event!.metadata)).not.toMatch(/Membre|@example|\+212/);
    const history = await auth(gym.owner, gym.org).get('/history').expect(200);
    expect(history.body.items[0]).toMatchObject({
      action: 'member_import.cancelled', category: 'member', siteId: gym.site,
      target: { type: 'member_import', id: draftId, name: null },
      importSummary: { totalRows: 200, readyRows: 200, duplicateRows: 0, errorRows: 0, skippedRows: 0, correctedRows: 0 },
    });
    expect(JSON.stringify(history.body)).not.toMatch(/Membre 1|@example|\+2127/);
    const [members] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.customers WHERE organization_id = ${gym.org}`;
    expect(members!.count).toBe(0);
  });

  it('AC10 lets only one of cancel and confirm happen and gives the other a clear result', async () => {
    const first = await uploadDraft(gym, gym.owner, csv(readyRows(3))).expect(201);
    const claimed = await drafts.claimForImport({ id: gym.owner }, gym.org, first.body.id);
    expect(claimed).toEqual({ outcome: 'claimed', draftId: first.body.id, siteId: gym.site });
    const lateCancel = await auth(gym.owner, gym.org)
      .post(`/member-imports/drafts/${first.body.id}/cancel`).expect(409);
    expect(lateCancel.body.code).toBe('IMPORT_DRAFT_NOT_EDITABLE');
    const retryClaim = await drafts.claimForImport({ id: gym.owner }, gym.org, first.body.id);
    expect(retryClaim).toEqual({ outcome: 'conflict' });

    const second = await uploadDraft(gym, gym.owner, csv(readyRows(3))).expect(201);
    await auth(gym.owner, gym.org).post(`/member-imports/drafts/${second.body.id}/cancel`).expect(200);
    const lateClaim = await drafts.claimForImport({ id: gym.owner }, gym.org, second.body.id);
    expect(lateClaim).toEqual({ outcome: 'cancelled' });

    for (let round = 0; round < 4; round += 1) {
      const draft = await uploadDraft(gym, gym.owner, csv(readyRows(3))).expect(201);
      const [claimResult, cancelResult] = await Promise.allSettled([
        drafts.claimForImport({ id: gym.owner }, gym.org, draft.body.id),
        auth(gym.owner, gym.org).post(`/member-imports/drafts/${draft.body.id}/cancel`),
      ]);
      const claimOutcome = claimResult.status === 'fulfilled' ? claimResult.value : null;
      const cancelStatus = cancelResult.status === 'fulfilled' ? cancelResult.value.status : 503;
      if (claimOutcome?.outcome === 'claimed') {
        expect(cancelStatus).toBe(409);
      } else {
        expect(claimOutcome).toEqual({ outcome: 'cancelled' });
        expect(cancelStatus).toBe(200);
      }
    }
  });

  it('AC11 keeps the existing inspect and template endpoints working', async () => {
    const template = await auth(gym.owner, gym.org)
      .get('/member-imports/template?format=csv').expect(200);
    expect(template.headers['content-disposition']).toContain('modele-import-membres-gymtrack.csv');
    const inspected = await auth(gym.owner, gym.org)
      .post(`/member-imports/inspect?siteId=${gym.site}`)
      .set('Content-Type', 'text/csv').set('X-Import-Filename', 'membres.csv')
      .send(csv([['Amina B', '0612345678', null, null, null]])).expect(200);
    expect(inspected.body).toMatchObject({ siteId: gym.site, fileType: 'csv', totalRows: 1 });
    expect(inspected.body.previewRows[0].normalized).toMatchObject({ fullName: 'Amina B', phone: '+212612345678' });
  });

  it('AC12 denies another gym, managers and direct runtime access while keeping everything unchanged', async () => {
    const created = await uploadDraft(gym, gym.owner, csv(readyRows(3))).expect(201);
    const draftId = created.body.id as string;

    const otherOwnerList = await auth(otherGym.owner, otherGym.org).get('/member-imports/drafts').expect(200);
    expect(otherOwnerList.body.items).toEqual([]);
    for (const [token, org, listStatus] of [
      [otherGym.owner, otherGym.org, 200],
      [gym.manager, gym.org, 403],
      [gym.zeroSiteManager, gym.org, 403],
      [otherGym.owner, gym.org, 403],
    ] as const) {
      const list = await auth(token, org).get('/member-imports/drafts');
      expect(list.status).toBe(listStatus);
      const detail = await auth(token, org).get(`/member-imports/drafts/${draftId}`);
      expect([403, 404]).toContain(detail.status);
      const patched = await auth(token, org)
        .patch(`/member-imports/drafts/${draftId}/rows/2`).send({ phone: uniquePhone(700) });
      expect([403, 404]).toContain(patched.status);
      const selection = await auth(token, org)
        .patch(`/member-imports/drafts/${draftId}/selection`).send({ selectedRowNumbers: [2] });
      expect([403, 404]).toContain(selection.status);
      const saved = await auth(token, org).post(`/member-imports/drafts/${draftId}/save`);
      expect([403, 404]).toContain(saved.status);
      const cancelled = await auth(token, org).post(`/member-imports/drafts/${draftId}/cancel`);
      expect([403, 404]).toContain(cancelled.status);
    }
    const otherCreate = await uploadDraft(gym, otherGym.owner, csv(readyRows(2)), '', gym.site);
    expect([403, 404]).toContain(otherCreate.status);
    const managerCreate = await uploadDraft(gym, gym.manager, csv(readyRows(2)));
    expect([403, 404]).toContain(managerCreate.status);

    const [state] = await admin<{ drafts: number; rows: number; phone: string | null; status: string }[]>`
      SELECT (SELECT count(*)::int FROM app.member_import_drafts WHERE id = ${draftId}) AS drafts,
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId}) AS rows,
        (SELECT phone FROM app.member_import_rows WHERE draft_id = ${draftId} AND row_number = 2) AS phone,
        (SELECT status FROM app.member_import_drafts WHERE id = ${draftId}) AS status`;
    expect(state).toEqual({ drafts: 1, rows: 3, phone: uniquePhone(1), status: 'draft' });

    const visibleTo = (user: string) => harness.database.withIdentity(user, async (tx) => {
      const [row] = await tx.execute<{ drafts: number; rows: number }>(sql`SELECT
        (SELECT count(*)::int FROM app.member_import_drafts) AS drafts,
        (SELECT count(*)::int FROM app.member_import_rows) AS rows`);
      return row;
    });
    expect(await visibleTo(gym.owner)).toEqual({ drafts: 1, rows: 3 });
    expect(await visibleTo(otherGym.owner)).toEqual({ drafts: 0, rows: 0 });
    expect(await visibleTo(gym.manager)).toEqual({ drafts: 0, rows: 0 });
    const changed = await harness.database.withIdentityWrite(otherGym.owner, (tx) => tx.execute(sql`
      UPDATE app.member_import_rows SET phone = ${uniquePhone(701)}
      WHERE draft_id = ${draftId} RETURNING id`));
    expect(changed).toHaveLength(0);
    const [unchanged] = await admin<{ phone: string | null }[]>`
      SELECT phone FROM app.member_import_rows WHERE draft_id = ${draftId} AND row_number = 2`;
    expect(unchanged!.phone).toBe(uniquePhone(1));
  });

  it('keeps no transaction open while an upload stream stalls and rechecks owner scope before storing', async () => {
    const stateCounts = async () => {
      const [row] = await admin<{ drafts: number; rows: number }[]>`
        SELECT (SELECT count(*)::int FROM app.member_import_drafts WHERE organization_id = ${gym.org}) AS drafts,
          (SELECT count(*)::int FROM app.member_import_rows WHERE organization_id = ${gym.org}) AS rows`;
      return row;
    };
    const before = await stateCounts();
    const file = csv(readyRows(2));
    let release!: () => void;
    let chunkPulled!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const firstChunk = new Promise<void>((resolve) => { chunkPulled = resolve; });
    let stage = 0;
    const iterator = {
      async next(): Promise<IteratorResult<Uint8Array>> {
        if (stage === 0) {
          stage = 1;
          chunkPulled();
          return { done: false, value: file.subarray(0, 10) };
        }
        if (stage === 1) {
          stage = 2;
          await gate;
          return { done: false, value: file.subarray(10) };
        }
        return { done: true, value: undefined };
      },
    };
    const pending = drafts.createDraft(
      { id: gym.owner },
      gym.org,
      gym.site,
      undefined,
      undefined,
      {
        headers: { 'content-type': 'text/csv', 'x-import-filename': 'membres.csv' },
        [Symbol.asyncIterator]: () => iterator,
      },
    );
    await firstChunk;
    const [activity] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM pg_stat_activity
      WHERE datname = current_database()
        AND usename = 'gymtrack_runtime'
        AND xact_start IS NOT NULL`;
    expect(activity!.count).toBe(0);
    let failure: unknown;
    try {
      await admin`UPDATE app.staff_memberships SET role = 'manager'
        WHERE organization_id = ${gym.org} AND auth_user_id = ${gym.owner}`;
      release();
      failure = await pending.then(() => null, (error: unknown) => error);
    } finally {
      release();
      await admin`UPDATE app.staff_memberships SET role = 'owner'
        WHERE organization_id = ${gym.org} AND auth_user_id = ${gym.owner}`;
    }
    expect(failure).not.toBeNull();
    expect((failure as { getStatus?: () => number }).getStatus?.()).toBe(403);
    expect((failure as { getResponse?: () => unknown }).getResponse?.()).toMatchObject({ code: 'FORBIDDEN' });
    expect(await stateCounts()).toEqual(before);
  });

  it('purges expired drafts of every gym including an owner who never returns and ignores fresh and importing drafts', async () => {
    const fresh = await uploadDraft(gym, gym.owner, csv(readyRows(1))).expect(201);
    const importing = await uploadDraft(gym, gym.owner, csv(readyRows(1))).expect(201);
    expect(await drafts.claimForImport({ id: gym.owner }, gym.org, importing.body.id))
      .toEqual({ outcome: 'claimed', draftId: importing.body.id, siteId: gym.site });
    await admin`UPDATE app.member_import_drafts SET expires_at = now() - interval '1 hour'
      WHERE id = ${importing.body.id}`;
    const absentOwner = await uploadDraft(otherGym, otherGym.owner, csv(readyRows(1))).expect(201);
    await admin`UPDATE app.member_import_drafts SET expires_at = now() - interval '1 hour'
      WHERE id = ${absentOwner.body.id}`;
    await admin`INSERT INTO app.member_import_drafts (
        id, organization_id, site_id, created_by_auth_user_id, total_rows, status, expires_at
      )
      SELECT gen_random_uuid(), ${gym.org}::uuid, ${gym.site}::uuid, ${gym.owner}::uuid,
        1, 'draft', now() - interval '1 hour'
      FROM generate_series(1, 300)`;
    await admin`INSERT INTO app.member_import_drafts (
        id, organization_id, site_id, created_by_auth_user_id, total_rows, status, expires_at
      )
      SELECT gen_random_uuid(), ${otherGym.org}::uuid, ${otherGym.site}::uuid, ${otherGym.owner}::uuid,
        1, 'draft', now() - interval '1 hour'
      FROM generate_series(1, 250)`;
    const [expired] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.member_import_drafts
      WHERE status = 'draft' AND expires_at <= now()`;
    expect(expired!.count).toBe(551);
    const [purged] = await admin<{ removed: number }[]>`
      SELECT private.purge_expired_member_import_drafts() AS removed`;
    expect(Number.isInteger(purged!.removed)).toBe(true);
    expect(purged!.removed).toBe(551);
    const remaining = await admin<{ id: string; status: string; organizationId: string; expired: boolean }[]>`
      SELECT id, status, organization_id AS "organizationId", (expires_at <= now()) AS expired
      FROM app.member_import_drafts
      WHERE organization_id IN (${gym.org}, ${otherGym.org})`;
    expect(remaining).toHaveLength(2);
    expect(remaining.find((row) => row.id === fresh.body.id)).toMatchObject({ status: 'draft', expired: false });
    expect(remaining.find((row) => row.id === importing.body.id)).toMatchObject({ status: 'importing', expired: true });
    const [grants] = await admin<{
      anon: boolean; authenticated: boolean; serviceRole: boolean; runtime: boolean; definer: boolean;
    }[]>`
      SELECT
        has_function_privilege('anon', 'private.purge_expired_member_import_drafts()', 'EXECUTE') AS anon,
        has_function_privilege('authenticated', 'private.purge_expired_member_import_drafts()', 'EXECUTE') AS authenticated,
        has_function_privilege('service_role', 'private.purge_expired_member_import_drafts()', 'EXECUTE') AS "serviceRole",
        has_function_privilege('gymtrack_runtime', 'private.purge_expired_member_import_drafts()', 'EXECUTE') AS runtime,
        (SELECT prosecdef FROM pg_proc WHERE oid = 'private.purge_expired_member_import_drafts()'::regprocedure) AS definer`;
    expect(grants).toEqual({
      anon: false, authenticated: false, serviceRole: false, runtime: false, definer: true,
    });
  });

  it('keeps expired importing drafts unreadable but never editable or purged', async () => {
    const created = await uploadDraft(gym, gym.owner, csv(readyRows(2))).expect(201);
    const draftId = created.body.id as string;
    expect(await drafts.claimForImport({ id: gym.owner }, gym.org, draftId))
      .toEqual({ outcome: 'claimed', draftId, siteId: gym.site });
    await admin`UPDATE app.member_import_drafts SET expires_at = now() - interval '1 hour' WHERE id = ${draftId}`;
    const detail = await auth(gym.owner, gym.org).get(`/member-imports/drafts/${draftId}`).expect(409);
    expect(detail.body.code).toBe('IMPORT_DRAFT_NOT_EDITABLE');
    const list = await auth(gym.owner, gym.org).get('/member-imports/drafts').expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).not.toContain(draftId);
    const patched = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/2`).send({ skipped: true }).expect(409);
    expect(patched.body.code).toBe('IMPORT_DRAFT_NOT_EDITABLE');
    const selected = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/selection`).send({ action: 'selectFirstReady' }).expect(409);
    expect(selected.body.code).toBe('IMPORT_DRAFT_NOT_EDITABLE');
    const saved = await auth(gym.owner, gym.org).post(`/member-imports/drafts/${draftId}/save`).expect(409);
    expect(saved.body.code).toBe('IMPORT_DRAFT_NOT_EDITABLE');
    const cancelled = await auth(gym.owner, gym.org).post(`/member-imports/drafts/${draftId}/cancel`).expect(409);
    expect(cancelled.body.code).toBe('IMPORT_DRAFT_NOT_EDITABLE');
    await uploadDraft(gym, gym.owner, csv(readyRows(1))).expect(201);
    await admin`SELECT private.purge_expired_member_import_drafts()`;
    const [stored] = await admin<{ drafts: number; rows: number; status: string }[]>`
      SELECT (SELECT count(*)::int FROM app.member_import_drafts WHERE id = ${draftId}) AS drafts,
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId}) AS rows,
        (SELECT status FROM app.member_import_drafts WHERE id = ${draftId}) AS status`;
    expect(stored).toEqual({ drafts: 1, rows: 2, status: 'importing' });
    expect(await drafts.claimForImport({ id: gym.owner }, gym.org, draftId)).toEqual({ outcome: 'conflict' });
  });

  it('keeps unreadable originals bounded, preserves untouched errors on partial correction and requires an explicit clear', async () => {
    const longPhone = 'x'.repeat(1500);
    const longEmail = `${'y'.repeat(1500)}@`;
    const longDate = 'z'.repeat(1500);
    const created = await uploadDraft(gym, gym.owner, csv([
      ['Amina Source', 'pas-un-numero', 'pas-un-email', 'Mensuel', 'demain'],
      ['Salma Longue', longPhone, longEmail, null, longDate],
    ])).expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({ ready: 0, error: 2 });
    const page = await auth(gym.owner, gym.org).get(`/member-imports/drafts/${draftId}?pageSize=100`).expect(200);
    const row2 = page.body.rows.items.find((row: { rowNumber: number }) => row.rowNumber === 2);
    expect(row2).toMatchObject({
      phone: null, unreadablePhone: 'pas-un-numero',
      email: null, unreadableEmail: 'pas-un-email',
      endDate: null, unreadableEndDate: 'demain',
      state: 'error',
    });
    expect(row2.errorCodes).toEqual(expect.arrayContaining([
      { field: 'phone', code: 'INVALID_PHONE' },
      { field: 'email', code: 'INVALID_EMAIL' },
      { field: 'endDate', code: 'UNCLEAR_DATE' },
    ]));
    const row3 = page.body.rows.items.find((row: { rowNumber: number }) => row.rowNumber === 3);
    expect(row3.unreadablePhone).toHaveLength(1000);
    expect(row3.unreadableEmail).toHaveLength(1000);
    expect(row3.unreadableEndDate).toHaveLength(1000);
    expect(row3.phone).toBeNull();
    expect(row3.email).toBeNull();
    expect(row3.endDate).toBeNull();

    const partial = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/2`)
      .send({ email: 'amina@example.test' }).expect(200);
    expect(partial.body.row).toMatchObject({
      email: 'amina@example.test', unreadableEmail: null,
      phone: null, unreadablePhone: 'pas-un-numero',
      endDate: null, unreadableEndDate: 'demain',
      state: 'error', wasCorrected: true,
    });
    expect(partial.body.row.errorCodes).toEqual(expect.arrayContaining([
      { field: 'phone', code: 'INVALID_PHONE' },
      { field: 'endDate', code: 'UNCLEAR_DATE' },
    ]));
    expect(partial.body.row.errorCodes).toHaveLength(2);
    expect(partial.body.counts).toMatchObject({ error: 2, corrected: 1 });

    const cleared = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/2`)
      .send({ phone: null, endDate: null }).expect(200);
    expect(cleared.body.row).toMatchObject({
      phone: null, unreadablePhone: null,
      email: 'amina@example.test', unreadableEmail: null,
      endDate: null, unreadableEndDate: null,
      state: 'ready', errorCodes: [],
    });
    expect(cleared.body.counts).toMatchObject({ error: 1, ready: 1 });
  });

  it('reports too-long names and plan names without cutting them on upload and rejects them on correction', async () => {
    const name200 = 'N'.repeat(200);
    const name201 = 'M'.repeat(201);
    const plan150 = 'P'.repeat(150);
    const plan151 = 'Q'.repeat(151);
    const created = await uploadDraft(gym, gym.owner, csv([
      [name200, uniquePhone(810), null, plan150, null],
      [name201, uniquePhone(811), null, null, null],
      ['Formule Longue', uniquePhone(812), null, plan151, null],
    ])).expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({ ready: 1, error: 2 });
    const page = await auth(gym.owner, gym.org).get(`/member-imports/drafts/${draftId}?pageSize=100`).expect(200);
    const byNumber = (rowNumber: number) => page.body.rows.items.find((row: { rowNumber: number }) => row.rowNumber === rowNumber);
    expect(byNumber(2)).toMatchObject({ fullName: name200, planName: plan150, state: 'ready', errorCodes: [] });
    expect(byNumber(3)).toMatchObject({ fullName: name201, state: 'error' });
    expect(byNumber(3).errorCodes).toEqual([{ field: 'fullName', code: 'NAME_TOO_LONG' }]);
    expect(byNumber(4)).toMatchObject({ planName: plan151, state: 'error' });
    expect(byNumber(4).errorCodes).toEqual([{ field: 'planName', code: 'PLAN_NAME_TOO_LONG' }]);
    const tooLongName = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/2`).send({ fullName: name201 }).expect(400);
    expect(tooLongName.body.code).toBe('VALIDATION_ERROR');
    const tooLongPlan = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/2`).send({ planName: plan151 }).expect(400);
    expect(tooLongPlan.body.code).toBe('VALIDATION_ERROR');
  });

  it('selects the first free places in file order with selectFirstReady', async () => {
    await setMemberLimit(admin, gym.org, 20);
    const created = await uploadDraft(gym, gym.owner, csv(readyRows(25))).expect(201);
    const draftId = created.body.id as string;
    expect(created.body).toMatchObject({ allReadySelected: false, counts: { ready: 25, selected: 0 } });
    const selected = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/selection`)
      .send({ action: 'selectFirstReady' }).expect(200);
    const expected = Array.from({ length: 20 }, (_, index) => index + 2);
    expect(selected.body.counts).toMatchObject({ selected: 20, ready: 25 });
    expect(selected.body.selectedRowNumbers).toEqual(expected);
    const detail = await auth(gym.owner, gym.org).get(`/member-imports/drafts/${draftId}`).expect(200);
    expect(detail.body.selectedRowNumbers).toEqual(expected);
    const cleared = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/selection`)
      .send({ selectedRowNumbers: [] }).expect(200);
    expect(cleared.body.counts.selected).toBe(0);
    expect(cleared.body.selectedRowNumbers).toEqual([]);
  });

  it('auto-selects a newly ready row while a place is free and signs the ones left unselected when full', async () => {
    await setMemberLimit(admin, gym.org, 2);
    const created = await uploadDraft(gym, gym.owner, csv([
      ['Prêt Un', uniquePhone(820), null, null, null],
      ['Prêt Deux', uniquePhone(821), null, null, null],
      ['Erreur Trois', 'pas-un-numero', null, null, null],
      ['Erreur Quatre', 'abc', null, null, null],
    ])).expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({ ready: 2, error: 2, selected: 2 });
    const full = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/4`)
      .send({ phone: uniquePhone(824) }).expect(200);
    expect(full.body.row).toMatchObject({ rowNumber: 4, state: 'ready', selected: false });
    expect(full.body.counts).toMatchObject({ ready: 3, selected: 2 });
    expect(full.body.newlyReadyUnselected).toEqual([4]);
    const deselect = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/selection`)
      .send({ selectedRowNumbers: [3] }).expect(200);
    expect(deselect.body.selectedRowNumbers).toEqual([3]);
    const auto = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/5`)
      .send({ phone: uniquePhone(825) }).expect(200);
    expect(auto.body.row).toMatchObject({ rowNumber: 5, state: 'ready', selected: true });
    expect(auto.body.counts).toMatchObject({ ready: 4, selected: 2 });
    expect(auto.body.newlyReadyUnselected).toEqual([]);
    const detail = await auth(gym.owner, gym.org).get(`/member-imports/drafts/${draftId}`).expect(200);
    expect(detail.body.selectedRowNumbers).toEqual([3, 5]);
  });

  it('requires one active plan only when importing a covered-through date', async () => {
    const created = await uploadDraft(gym, gym.owner, csv([
      ['Amina', null, null, null, '15/03/2027'],
      ['Omar', null, null, 'Inconnue', '15/03/2027'],
      ['Ali', null, null, 'Mensuel', null],
      ['Sara', null, null, ' mensuel ', '15/03/2020'],
      ['Idriss', null, null, null, null],
    ])).expect(201);
    expect(created.body.counts).toMatchObject({ ready: 3, error: 2 });
    const page = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${created.body.id}?pageSize=100`).expect(200);
    const byNumber = (rowNumber: number) =>
      page.body.rows.items.find((row: { rowNumber: number }) => row.rowNumber === rowNumber);
    expect(byNumber(2).errorCodes).toEqual([{ field: 'planName', code: 'PLAN_REQUIRED' }]);
    expect(byNumber(3).errorCodes).toEqual([{ field: 'planName', code: 'PLAN_REQUIRED' }]);
    expect(byNumber(4)).toMatchObject({ planName: 'Mensuel', endDate: null, state: 'ready', errorCodes: [] });
    expect(byNumber(5)).toMatchObject({ endDate: '2020-03-15', state: 'ready', errorCodes: [] });
    expect(byNumber(6)).toMatchObject({ planName: null, endDate: null, state: 'ready', errorCodes: [] });
    const fixed = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${created.body.id}/rows/2`).send({ planName: 'Mensuel' }).expect(200);
    expect(fixed.body.row).toMatchObject({ state: 'ready', errorCodes: [] });
  });

  it('reports unknown, inactive, duplicate and spaced plan names and rechecks a corrected dated row', async () => {
    await admin`INSERT INTO app.membership_plans(organization_id, name, duration_months, price, is_active) VALUES
      (${gym.org}, 'Inactif', 1, 200, false),
      (${gym.org}, 'Doublon', 1, 200, true),
      (${gym.org}, 'Doublon', 1, 200, true)`;
    const created = await uploadDraft(gym, gym.owner, csv([
      ['Plan Inconnu', uniquePhone(850), null, 'Inconnue', '15/03/2027'],
      ['Plan Inactif', uniquePhone(851), null, 'Inactif', '15/03/2027'],
      ['Plan Doublon', uniquePhone(852), null, ' doublon ', '15/03/2027'],
      ['Plan Espace', uniquePhone(853), null, ' mensuel ', '15/03/2027'],
      ['Plan Sans Date', uniquePhone(854), null, 'Doublon', null],
    ])).expect(201);
    expect(created.body.counts).toMatchObject({ ready: 2, error: 3 });
    const detail = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${created.body.id}?pageSize=100`).expect(200);
    const byNumber = (rowNumber: number) =>
      detail.body.rows.items.find((row: { rowNumber: number }) => row.rowNumber === rowNumber);
    for (const rowNumber of [2, 3, 4]) {
      expect(byNumber(rowNumber)).toMatchObject({
        state: 'error', errorCodes: [{ field: 'planName', code: 'PLAN_REQUIRED' }],
      });
    }
    expect(byNumber(5)).toMatchObject({ state: 'ready', errorCodes: [] });
    expect(byNumber(6)).toMatchObject({ state: 'ready', errorCodes: [] });

    const ambiguous = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${created.body.id}/rows/2`)
      .send({ planName: 'Doublon' }).expect(200);
    expect(ambiguous.body.row).toMatchObject({
      state: 'error', errorCodes: [{ field: 'planName', code: 'PLAN_REQUIRED' }],
    });
    const inactiveKnown = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${created.body.id}/rows/3`)
      .send({ planName: 'Inactif' }).expect(200);
    expect(inactiveKnown.body.row).toMatchObject({
      state: 'error', errorCodes: [{ field: 'planName', code: 'PLAN_REQUIRED' }],
    });
    const fixed = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${created.body.id}/rows/2`)
      .send({ planName: 'Mensuel' }).expect(200);
    expect(fixed.body.row).toMatchObject({ state: 'ready', errorCodes: [] });
    const cleared = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${created.body.id}/rows/3`)
      .send({ endDate: null }).expect(200);
    expect(cleared.body.row).toMatchObject({ state: 'ready', errorCodes: [], endDate: null });
  });

  it('validates files and row corrections with the shared rules', async () => {
    const tooMany = readyRows(2001);
    const rejectedTooMany = await uploadDraft(gym, gym.owner, csv(tooMany)).expect(400);
    expect(rejectedTooMany.body.code).toBe('IMPORT_FILE_TOO_MANY_ROWS');
    const missingName = await uploadDraft(gym, gym.owner,
      Buffer.from('"Téléphone"\r\n"0612345678"\r\n', 'utf8')).expect(400);
    expect(missingName.body.code).toBe('VALIDATION_ERROR');

    const created = await uploadDraft(gym, gym.owner, csv([
      ['Amina B', '0612345678', 'amina@example.test', 'Mensuel', '15/03/2027'],
      ['', '0600000001', null, null, null],
    ]), '&mapping=%5B%22fullName%22%2C%22phone%22%2C%22email%22%2C%22planName%22%2C%22endDate%22%5D').expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({ ready: 1, error: 1 });
    const badPhone = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/2`).send({ phone: 'pas-un-numero' }).expect(400);
    expect(badPhone.body.code).toBe('INVALID_MEMBER_PHONE');
    const badField = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/2`).send({ unknown: 'x' }).expect(400);
    expect(badField.body.code).toBe('VALIDATION_ERROR');
    const fixed = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/3`).send({ fullName: 'Nom Corrigé' }).expect(200);
    expect(fixed.body).toMatchObject({
      row: { rowNumber: 3, fullName: 'Nom Corrigé', state: 'ready', wasCorrected: true },
      counts: { ready: 2, error: 0, corrected: 1 },
    });
    const blank = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/3`).send({ fullName: '   ' }).expect(200);
    expect(blank.body.row).toMatchObject({ fullName: null, state: 'error', selected: false });
    expect(blank.body.row.errorCodes).toEqual([{ field: 'fullName', code: 'NAME_REQUIRED' }]);
  });

  const confirmImport = (targetGym: Gym, token: string, draftId: string) =>
    auth(token, targetGym.org).post(`/member-imports/drafts/${draftId}/import`);
  const continueImport = (targetGym: Gym, token: string, draftId: string) =>
    auth(token, targetGym.org).post(`/member-imports/drafts/${draftId}/continue`);
  const importResult = (targetGym: Gym, token: string, draftId: string) =>
    auth(token, targetGym.org).get(`/member-imports/drafts/${draftId}/result`);
  const importUndoPreview = (targetGym: Gym, token: string, draftId: string) =>
    auth(token, targetGym.org).get(`/member-imports/drafts/${draftId}/undo-preview`);
  const importCsv = (targetGym: Gym, token: string, draftId: string) =>
    auth(token, targetGym.org).get(`/member-imports/drafts/${draftId}/refused.csv`);
  const isoInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

  it('imports the four plan and date cases and records imported coverage only for dated rows', async () => {
    const created = await uploadDraft(gym, gym.owner, csv([
      ['Sans Abonnement', uniquePhone(870), null, null, null],
      ['Couvert Fichier', uniquePhone(871), null, 'Mensuel', '20/04/2027'],
      ['Formule Seule', uniquePhone(872), null, 'Mensuel', null],
      ['Date Seule', uniquePhone(873), null, null, '20/04/2027'],
    ])).expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({ ready: 3, error: 1, selected: 3 });
    const preview = await auth(gym.owner, gym.org)
      .get(`/member-imports/drafts/${draftId}?pageSize=100`).expect(200);
    expect(preview.body.rows.items.find((row: { rowNumber: number }) => row.rowNumber === 5))
      .toMatchObject({ state: 'error', errorCodes: [{ field: 'planName', code: 'PLAN_REQUIRED' }] });
    const corrected = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/rows/5`).send({ planName: 'Mensuel' }).expect(200);
    expect(corrected.body.row).toMatchObject({ state: 'ready', errorCodes: [], planName: 'Mensuel' });

    const confirmed = await confirmImport(gym, gym.owner, draftId).expect(200);
    expect(confirmed.body).toMatchObject({
      status: 'imported', counts: { imported: 4, refused: 0, skipped: 0, waiting: 0 },
    });
    const rows = await admin<{
      rowNumber: number; outcome: string; fullName: string; customerId: string | null;
    }[]>`
      SELECT row_number AS "rowNumber", outcome, full_name AS "fullName", customer_id AS "customerId"
      FROM app.member_import_rows WHERE draft_id = ${draftId} ORDER BY row_number`;
    const rowOf = (fullName: string) => rows.find((row) => row.fullName === fullName)!;
    expect(rowOf('Sans Abonnement').customerId).not.toBeNull();
    expect(rowOf('Couvert Fichier').customerId).not.toBeNull();
    expect(rowOf('Formule Seule').customerId).not.toBeNull();
    expect(rowOf('Date Seule').customerId).not.toBeNull();

    const [today] = await admin<{ today: string }[]>`
      SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date::text AS today`;
    const expectedStart = today!.today < '2027-04-20' ? today!.today : '2027-04-20';
    const memberships = await admin<{
      customerId: string; startDate: string; endDate: string; status: string; imported: boolean; planName: string;
    }[]>`
      SELECT m.customer_id AS "customerId", m.start_date::text AS "startDate", m.end_date::text AS "endDate",
        m.status, m.imported_from_file AS imported, p.name AS "planName"
      FROM app.memberships m
      JOIN app.membership_plans p ON p.organization_id = m.organization_id AND p.id = m.membership_plan_id
      WHERE m.organization_id = ${gym.org} ORDER BY m.customer_id`;
    expect(memberships).toHaveLength(2);
    expect(new Set(memberships.map((row) => row.customerId))).toEqual(new Set([
      rowOf('Couvert Fichier').customerId, rowOf('Date Seule').customerId,
    ]));
    for (const membership of memberships) {
      expect(membership).toEqual({
        customerId: membership.customerId, startDate: expectedStart, endDate: '2027-04-20',
        status: 'active', imported: true, planName: 'Mensuel',
      });
    }
    const [counts] = await admin<{ memberships: number; imported: number; periods: number; payments: number }[]>`
      SELECT (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${gym.org}) AS memberships,
        (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${gym.org} AND imported_from_file) AS imported,
        (SELECT count(*)::int FROM app.membership_periods WHERE organization_id = ${gym.org}) AS periods,
        (SELECT count(*)::int FROM app.payments WHERE organization_id = ${gym.org}) AS payments`;
    expect(counts).toEqual({ memberships: 2, imported: 2, periods: 0, payments: 0 });
  });

  it('refuses a dated row when its plan is disabled between preview and confirm', async () => {
    const planId = randomUUID();
    await admin`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
      VALUES (${planId}, ${gym.org}, 'Temporaire', 1, 200)`;
    const created = await uploadDraft(gym, gym.owner, csv([
      ['Plan Desactive', uniquePhone(860), null, 'Temporaire', '15/03/2027'],
    ])).expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({ ready: 1, selected: 1 });
    await admin`UPDATE app.membership_plans SET is_active = false WHERE id = ${planId}`;
    const confirmed = await confirmImport(gym, gym.owner, draftId).expect(200);
    expect(confirmed.body).toMatchObject({
      status: 'imported', counts: { imported: 0, refused: 1, skipped: 0, waiting: 0 },
    });
    const rows = await admin<{ outcome: string; refusalReason: string | null; customerId: string | null }[]>`
      SELECT outcome, refusal_reason AS "refusalReason", customer_id AS "customerId"
      FROM app.member_import_rows WHERE draft_id = ${draftId}`;
    expect(rows).toEqual([{ outcome: 'refused', refusalReason: 'INVALID_ROW', customerId: null }]);
    const [counts] = await admin<{ customers: number; memberships: number; periods: number; payments: number }[]>`
      SELECT (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS customers,
        (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${gym.org}) AS memberships,
        (SELECT count(*)::int FROM app.membership_periods WHERE organization_id = ${gym.org}) AS periods,
        (SELECT count(*)::int FROM app.payments WHERE organization_id = ${gym.org}) AS payments`;
    expect(counts).toEqual({ customers: 0, memberships: 0, periods: 0, payments: 0 });
  });

  it('AC2 imports 200 dated rows without changing payments, periods or dashboard cash totals', async () => {
    const paidGym = await createGym(admin, 'Caisse');
    let draftId: string | undefined;
    try {
      await admin`UPDATE app.dashboard_cash_site_state SET ready = true
        WHERE organization_id = ${paidGym.org} AND site_id = ${paidGym.site}`;
      const existingCustomer = randomUUID();
      const existingMembership = randomUUID();
      const existingPeriod = randomUUID();
      const existingPayment = randomUUID();
      const [plan] = await admin<{ id: string }[]>`
        SELECT id FROM app.membership_plans WHERE organization_id = ${paidGym.org} AND name = 'Mensuel'`;
      await admin`INSERT INTO app.customers(id, organization_id, site_id, full_name, first_name, last_name, phone)
        VALUES (${existingCustomer}, ${paidGym.org}, ${paidGym.site}, 'Payeur Ordinaire', 'Payeur', 'Ordinaire', ${uniquePhone(880)})`;
      await admin`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
        VALUES (${existingMembership}, ${paidGym.org}, ${paidGym.site}, ${existingCustomer}, ${plan!.id}, '2026-12-01', '2026-12-31', 'active')`;
      await admin`INSERT INTO app.membership_periods(
          id, organization_id, site_id, customer_id, membership_id,
          starts_on, ends_on_exclusive, due_date, price_minor, status
        ) VALUES (
          ${existingPeriod}, ${paidGym.org}, ${paidGym.site}, ${existingCustomer}, ${existingMembership},
          '2026-12-01', '2027-01-01', '2026-12-01', 20000, 'expected'
        )`;
      await admin`INSERT INTO app.payments(
          id, organization_id, membership_period_id, amount_minor, received_at, recorded_by_auth_user_id, collected_site_id
        ) VALUES (${existingPayment}, ${paidGym.org}, ${existingPeriod}, 20000, now(), ${paidGym.owner}, ${paidGym.site})`;
      await admin`INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
        VALUES (${paidGym.org}, ${existingPeriod}, ${existingPayment})`;
      const tableRows = async (table: string) => (await admin<{ row: unknown }[]>`
        SELECT to_jsonb(entry) AS row FROM ${admin(`app.${table}`)} AS entry
        WHERE organization_id = ${paidGym.org} ORDER BY to_jsonb(entry)::text`).map(({ row }) => row);
      const financial = async () => ({
        payments: await tableRows('payments'),
        settlements: await tableRows('period_settlements'),
        periods: await tableRows('membership_periods'),
        reversals: await tableRows('payment_reversals'),
        collectors: await tableRows('dashboard_cash_collectors'),
        daily: await tableRows('dashboard_cash_daily'),
        state: await tableRows('dashboard_cash_site_state'),
      });
      const before = await financial();
      expect(before.payments).toHaveLength(1);
      expect(before.settlements).toHaveLength(1);
      expect(before.periods).toHaveLength(1);
      expect(before.reversals).toHaveLength(0);
      expect(before.collectors).toHaveLength(1);
      expect(before.daily).toHaveLength(1);
      expect(before.state).toHaveLength(2);

      const created = await uploadDraft(paidGym, paidGym.owner, csv(readyRows(200))).expect(201);
      const createdDraftId = created.body.id as string;
      draftId = createdDraftId;
      const confirmed = await confirmImport(paidGym, paidGym.owner, createdDraftId).expect(200);
      expect(confirmed.body).toMatchObject({
        status: 'imported', counts: { imported: 200, refused: 0, skipped: 0, waiting: 0 },
      });
      const [memberships] = await admin<{ total: number; imported: number; withPeriods: number }[]>`
        SELECT (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${paidGym.org}) AS total,
          (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${paidGym.org} AND imported_from_file) AS imported,
          (SELECT count(*)::int FROM app.memberships m
            JOIN app.membership_periods p ON p.organization_id = m.organization_id AND p.membership_id = m.id
            WHERE m.organization_id = ${paidGym.org} AND m.imported_from_file) AS "withPeriods"`;
      expect(memberships).toEqual({ total: 201, imported: 200, withPeriods: 0 });
      expect(await financial()).toEqual(before);

      const repeated = await confirmImport(paidGym, paidGym.owner, createdDraftId).expect(200);
      expect(repeated.body).toMatchObject({
        status: 'imported', counts: { imported: 200, refused: 0, skipped: 0, waiting: 0 },
      });
      const [afterRepeat] = await admin<{ total: number; imported: number }[]>`
        SELECT count(*)::int AS total, count(*) FILTER (WHERE imported_from_file)::int AS imported
        FROM app.memberships WHERE organization_id = ${paidGym.org}`;
      expect(afterRepeat).toEqual({ total: 201, imported: 200 });
      expect(await financial()).toEqual(before);
    } finally {
      if (draftId) {
        await admin`DELETE FROM app.member_import_rows WHERE draft_id = ${draftId}`;
        await admin`DELETE FROM app.memberships
          WHERE customer_id IN (SELECT id FROM app.customers WHERE import_draft_id = ${draftId})`;
        await admin`DELETE FROM app.customers WHERE import_draft_id = ${draftId}`;
        await admin`DELETE FROM app.member_import_drafts WHERE id = ${draftId}`;
      }
    }
  });

  it('AC1 AC2 AC4 AC6 AC8 AC13 confirms once, imports the first 15 rows, leaves 5 waiting and finishes on manual Continue', async () => {
    const created = await uploadDraft(gym, gym.owner, csv(readyRows(20))).expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({ ready: 20, selected: 20 });
    const cleared = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/selection`)
      .send({ selectedRowNumbers: [] }).expect(200);
    expect(cleared.body.counts.selected).toBe(0);
    const empty = await confirmImport(gym, gym.owner, draftId).expect(400);
    expect(empty.body.code).toBe('IMPORT_SELECTION_EMPTY');
    const [stillDraft] = await admin<{ status: string; confirmedAt: string | null }[]>`
      SELECT status, confirmed_at AS "confirmedAt" FROM app.member_import_drafts WHERE id = ${draftId}`;
    expect(stillDraft).toEqual({ status: 'draft', confirmedAt: null });
    const selected = await auth(gym.owner, gym.org)
      .patch(`/member-imports/drafts/${draftId}/selection`)
      .send({ selectedRowNumbers: Array.from({ length: 20 }, (_, index) => index + 2) }).expect(200);
    expect(selected.body.counts.selected).toBe(20);

    await setMemberLimit(admin, gym.org, 15);
    const confirmed = await confirmImport(gym, gym.owner, draftId).expect(200);
    expect(confirmed.body).toMatchObject({
      draftId, siteId: gym.site, siteName: 'Centre', status: 'importing',
      running: false, canContinue: false, blockedReason: 'MEMBER_LIMIT_REACHED',
      expired: false,
      previewCounts: { total: 20, ready: 20, duplicate: 0, error: 0, skipped: 0, corrected: 0, selected: 20 },
      counts: { imported: 15, refused: 0, skipped: 0, waiting: 5 },
      freePlaces: { memberLimit: 15, membersUsed: 15, freePlaces: 0 },
      refusedCsvAvailable: false,
    });
    expect(confirmed.body.undo).toMatchObject({ state: 'available', removed: 0, kept: 0 });
    expect(confirmed.body.undo.availableUntil).toMatch(isoInstant);
    const preview = await importUndoPreview(gym, gym.owner, draftId)
      .query({ group: 'removable', after: '0' }).expect(200);
    expect(preview.body).toMatchObject({
      state: 'available', removable: 15, kept: 0,
      keptByReason: { payment: 0, archive: 0, move: 0, message: 0, group: 0, edit: 0 },
      hasMore: false,
    });
    expect(preview.body.members).toHaveLength(15);
    expect(preview.body.members[0]).toMatchObject({ fullName: 'Membre 1', reason: null });
    expect(Date.parse(confirmed.body.undo.availableUntil) - Date.parse(preview.body.members[0].savedAt))
      .toBe(86_400_000);
    await importUndoPreview(gym, gym.owner, draftId).query({ group: 'kept', after: '-1' }).expect(400);
    await importUndoPreview(gym, gym.owner, draftId).query({ group: 'other', after: '0' }).expect(400);
    expect(confirmed.body.confirmedAt).toMatch(isoInstant);
    expect(confirmed.body.expiresAt).toMatch(isoInstant);
    expect(Date.parse(confirmed.body.expiresAt) - Date.parse(confirmed.body.confirmedAt)).toBe(7 * 24 * 60 * 60 * 1000);
    const confirmedAt = confirmed.body.confirmedAt as string;
    const expiresAt = confirmed.body.expiresAt as string;

    const initialRows = await admin<{ rowNumber: number; outcome: string | null; customerId: string | null }[]>`
      SELECT row_number AS "rowNumber", outcome, customer_id AS "customerId"
      FROM app.member_import_rows WHERE draft_id = ${draftId} ORDER BY row_number`;
    expect(initialRows.slice(0, 15).every((row) => row.outcome === 'imported' && row.customerId !== null)).toBe(true);
    expect(initialRows.slice(15).every((row) => row.outcome === 'waiting' && row.customerId === null)).toBe(true);
    expect(new Set(initialRows.slice(0, 15).map((row) => row.customerId)).size).toBe(15);
    const firstCustomers = await admin<{ id: string; fullName: string }[]>`
      SELECT id, full_name AS "fullName" FROM app.customers WHERE organization_id = ${gym.org} ORDER BY full_name`;
    expect(firstCustomers.map((row) => row.fullName).sort()).toEqual(
      Array.from({ length: 15 }, (_, index) => `Membre ${index + 1}`).sort(),
    );
    const firstIds = new Set(firstCustomers.map((row) => row.id));
    expect(initialRows.slice(0, 15).every((row) => firstIds.has(row.customerId!))).toBe(true);
    const [importedState] = await admin<{ customers: number; memberships: number; periods: number; payments: number }[]>`
      SELECT (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS customers,
        (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${gym.org}) AS memberships,
        (SELECT count(*)::int FROM app.membership_periods WHERE organization_id = ${gym.org}) AS periods,
        (SELECT count(*)::int FROM app.payments WHERE organization_id = ${gym.org}) AS payments`;
    expect(importedState).toEqual({ customers: 15, memberships: 15, periods: 0, payments: 0 });

    const repeated = await confirmImport(gym, gym.owner, draftId).expect(200);
    expect(repeated.body.counts).toEqual({ imported: 15, refused: 0, skipped: 0, waiting: 5 });
    expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(15);
    expect(await admin`SELECT id FROM app.memberships WHERE organization_id = ${gym.org}`).toHaveLength(15);
    expect(await admin`SELECT id FROM app.staff_notifications WHERE organization_id = ${gym.org} AND event_key LIKE 'member_import.completed:%'`).toHaveLength(0);
    expect(await admin`SELECT id FROM private.audit_events WHERE organization_id = ${gym.org} AND event_type = 'member_import.imported'`).toHaveLength(0);

    const blockedContinue = await continueImport(gym, gym.owner, draftId).expect(200);
    expect(blockedContinue.body.undo).toEqual(confirmed.body.undo);
    expect(blockedContinue.body).toMatchObject({
      counts: { imported: 15, refused: 0, skipped: 0, waiting: 5 },
      blockedReason: 'MEMBER_LIMIT_REACHED', canContinue: false,
    });
    expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(15);
    expect((await importCsv(gym, gym.owner, draftId).expect(404)).body.code).toBe('NOT_FOUND');

    await admin`UPDATE app.gym_subscriptions SET member_limit = 25 WHERE organization_id = ${gym.org}`;
    const ready = await importResult(gym, gym.owner, draftId).expect(200);
    expect(ready.body).toMatchObject({
      status: 'importing', canContinue: true, blockedReason: null,
      confirmedAt, expiresAt,
      counts: { imported: 15, refused: 0, skipped: 0, waiting: 5 },
      freePlaces: { memberLimit: 25, membersUsed: 15, freePlaces: 10 },
    });

    const continued = await continueImport(gym, gym.owner, draftId).expect(200);
    expect(Date.parse(continued.body.undo.availableUntil)).toBeGreaterThan(Date.parse(confirmed.body.undo.availableUntil));
    expect(continued.body).toMatchObject({
      draftId, status: 'imported', running: false, canContinue: false, blockedReason: null,
      expired: false, confirmedAt, expiresAt,
      counts: { imported: 20, refused: 0, skipped: 0, waiting: 0 },
      freePlaces: { memberLimit: 25, membersUsed: 20, freePlaces: 5 },
      refusedCsvAvailable: false,
    });
    const finalRows = await admin<{ outcome: string; customerId: string | null }[]>`
      SELECT outcome, customer_id AS "customerId" FROM app.member_import_rows
      WHERE draft_id = ${draftId} ORDER BY row_number`;
    expect(finalRows).toHaveLength(20);
    expect(finalRows.every((row) => row.outcome === 'imported' && row.customerId !== null)).toBe(true);
    expect(new Set(finalRows.map((row) => row.customerId)).size).toBe(20);
    const allCustomers = await admin<{ id: string; fullName: string }[]>`
      SELECT id, full_name AS "fullName" FROM app.customers WHERE organization_id = ${gym.org}`;
    expect(allCustomers).toHaveLength(20);
    expect(new Set(allCustomers.map((row) => row.fullName)).size).toBe(20);
    const allCustomerIds = new Set(allCustomers.map((row) => row.id));
    expect(finalRows.every((row) => allCustomerIds.has(row.customerId!))).toBe(true);
    const [finalState] = await admin<{ memberships: number; periods: number; payments: number; status: string; confirmedAt: Date }[]>`
      SELECT (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${gym.org}) AS memberships,
        (SELECT count(*)::int FROM app.membership_periods WHERE organization_id = ${gym.org}) AS periods,
        (SELECT count(*)::int FROM app.payments WHERE organization_id = ${gym.org}) AS payments,
        draft.status, draft.confirmed_at AS "confirmedAt"
      FROM app.member_import_drafts draft WHERE draft.id = ${draftId}`;
    expect(finalState).toMatchObject({
      memberships: 20, periods: 0, payments: 0, status: 'imported',
      confirmedAt: expect.any(Date),
    });

    const notifications = await admin<{ eventKey: string; message: string; link: string }[]>`
      SELECT event_key AS "eventKey", message, link FROM app.staff_notifications
      WHERE organization_id = ${gym.org} AND event_key = ${`member_import.completed:${draftId}`}`;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      message: 'Import terminé : 20 membres enregistrés.',
      link: `/dashboard/members/import?organization=${gym.org}&result=${draftId}`,
    });
    const events = await admin<{ metadata: Record<string, number> }[]>`
      SELECT metadata FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'member_import.imported'`;
    expect(events).toHaveLength(1);
    expect(events[0]!.metadata).toEqual({ imported: 20, refused: 0, skipped: 0, waiting: 0 });
    expect(Object.keys(events[0]!.metadata).sort()).toEqual(['imported', 'refused', 'skipped', 'waiting']);
    const history = await auth(gym.owner, gym.org).get('/history').expect(200);
    expect(history.body.items[0]).toMatchObject({
      action: 'member_import.imported', category: 'member', siteId: gym.site,
      target: { type: 'member_import', id: draftId, name: null },
      importSummary: null,
      importResult: { imported: 20, refused: 0, skipped: 0, waiting: 0 },
    });
    expect(JSON.stringify(history.body)).not.toMatch(/Membre 1|@example|\+2127/);

    const repeatedAgain = await confirmImport(gym, gym.owner, draftId).expect(200);
    expect(repeatedAgain.body.status).toBe('imported');
    expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(20);
    expect(await admin`SELECT id FROM app.staff_notifications WHERE organization_id = ${gym.org} AND event_key = ${`member_import.completed:${draftId}`}`).toHaveLength(1);
    expect(await admin`SELECT id FROM private.audit_events WHERE organization_id = ${gym.org} AND event_type = 'member_import.imported'`).toHaveLength(1);
  });

  it('AC1 gives one import and one linked member per row for concurrent confirmations', async () => {
    const created = await uploadDraft(gym, gym.owner, csv(readyRows(5))).expect(201);
    const draftId = created.body.id as string;
    const [first, second] = await Promise.all([
      confirmImport(gym, gym.owner, draftId),
      confirmImport(gym, gym.owner, draftId),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const result = await importResult(gym, gym.owner, draftId).expect(200);
    expect(result.body).toMatchObject({
      status: 'imported',
      counts: { imported: 5, refused: 0, skipped: 0, waiting: 0 },
    });
    const rows = await admin<{ outcome: string; customerId: string }[]>`
      SELECT outcome, customer_id AS "customerId" FROM app.member_import_rows
      WHERE draft_id = ${draftId}`;
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => row.outcome === 'imported' && row.customerId)).toBe(true);
    expect(new Set(rows.map((row) => row.customerId)).size).toBe(5);
    expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(5);
    expect(await admin`SELECT id FROM app.staff_notifications WHERE organization_id = ${gym.org} AND event_key = ${`member_import.completed:${draftId}`}`).toHaveLength(1);
    expect(await admin`SELECT id FROM private.audit_events WHERE organization_id = ${gym.org} AND event_type = 'member_import.imported'`).toHaveLength(1);
  });

  it('AC3 AC9 keeps unprocessed rows waiting when a later group fails and Continue processes only those rows', async () => {
    const created = await uploadDraft(gym, gym.owner, csv(readyRows(400))).expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({ ready: 400, selected: 400 });
    await admin.unsafe(`
      CREATE FUNCTION private.test_fail_member_import_group() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.phone = '${uniquePhone(201)}' THEN
          RAISE EXCEPTION 'synthetic group failure' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER test_fail_member_import_group BEFORE INSERT ON app.customers
      FOR EACH ROW EXECUTE FUNCTION private.test_fail_member_import_group();
    `);
    let failedStatus = 0;
    let failedBody: { code?: string } = {};
    try {
      const failed = await confirmImport(gym, gym.owner, draftId);
      failedStatus = failed.status;
      failedBody = failed.body as { code?: string };
    } finally {
      await admin.unsafe(`
        DROP TRIGGER IF EXISTS test_fail_member_import_group ON app.customers;
        DROP FUNCTION IF EXISTS private.test_fail_member_import_group();
      `);
    }
    expect(failedStatus).toBe(500);
    expect(failedBody.code).toBe('INTERNAL_ERROR');
    const [partial] = await admin<{
      status: string; token: string | null; lease: string | null;
      imported: number; refused: number; skipped: number; waiting: number;
    }[]>`
      SELECT status, run_token AS token, run_lease_until AS lease,
        imported_count AS imported, refused_count AS refused,
        skipped_count AS skipped, waiting_count AS waiting
      FROM app.member_import_drafts WHERE id = ${draftId}`;
    expect(partial).toMatchObject({
      status: 'importing', token: null, lease: null,
      imported: 200, refused: 0, skipped: 0, waiting: 200,
    });
    const [counts] = await admin<{ imported: number; waiting: number; customers: number }[]>`
      SELECT (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId} AND outcome = 'imported') AS imported,
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId} AND outcome = 'waiting') AS waiting,
        (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS customers`;
    expect(counts).toEqual({ imported: 200, waiting: 200, customers: 200 });
    const waitingResult = await importResult(gym, gym.owner, draftId).expect(200);
    expect(waitingResult.body).toMatchObject({
      status: 'importing', running: false, canContinue: true, blockedReason: null,
      counts: { imported: 200, refused: 0, skipped: 0, waiting: 200 },
    });
    const continued = await continueImport(gym, gym.owner, draftId).expect(200);
    expect(continued.body).toMatchObject({
      status: 'imported', running: false, canContinue: false, blockedReason: null,
      counts: { imported: 400, refused: 0, skipped: 0, waiting: 0 },
    });
    const rows = await admin<{ outcome: string; customerId: string }[]>`
      SELECT outcome, customer_id AS "customerId" FROM app.member_import_rows
      WHERE draft_id = ${draftId} ORDER BY row_number`;
    expect(rows).toHaveLength(400);
    expect(rows.every((row) => row.outcome === 'imported' && row.customerId)).toBe(true);
    expect(new Set(rows.map((row) => row.customerId)).size).toBe(400);
    const [customers] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.customers WHERE organization_id = ${gym.org}`;
    expect(customers!.count).toBe(400);
    expect(await admin`SELECT id FROM app.staff_notifications WHERE organization_id = ${gym.org} AND event_key = ${`member_import.completed:${draftId}`}`).toHaveLength(1);
    expect(await admin`SELECT id FROM private.audit_events WHERE organization_id = ${gym.org} AND event_type = 'member_import.imported'`).toHaveLength(1);
  });

  it('AC5 AC10 refuses a row when a colleague registered the same person and downloads a reusable, safe refused CSV', async () => {
    const colleaguePhone = uniquePhone(610);
    const normalPhone = uniquePhone(611);
    const created = await uploadDraft(gym, gym.owner, csv([
      ['=1+1', colleaguePhone, null, 'Mensuel', '31/12/2027'],
      ['Amina Normale', normalPhone, 'amina@example.test', null, null],
    ])).expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({ ready: 2, selected: 2 });
    const colleagueId = randomUUID();
    await admin`INSERT INTO app.customers (id, organization_id, site_id, full_name, first_name, last_name, phone, status)
      VALUES (${colleagueId}, ${gym.org}, ${gym.site}, 'Collègue Inscrit', 'Collègue', 'Inscrit', ${colleaguePhone}, 'active')`;
    const confirmed = await confirmImport(gym, gym.owner, draftId).expect(200);
    expect(confirmed.body).toMatchObject({
      status: 'imported', expired: false,
      counts: { imported: 1, refused: 1, skipped: 0, waiting: 0 },
      refusedCsvAvailable: true,
    });
    const [row2, row3] = await admin<{ outcome: string; refusalReason: string | null; customerId: string | null }[]>`
      SELECT outcome, refusal_reason AS "refusalReason", customer_id AS "customerId"
      FROM app.member_import_rows WHERE draft_id = ${draftId} ORDER BY row_number`;
    expect(row2).toEqual({ outcome: 'refused', refusalReason: 'DUPLICATE_MEMBER', customerId: null });
    expect(row3!.outcome).toBe('imported');
    expect(row3!.customerId).not.toBeNull();
    expect(row3!.customerId).not.toBe(colleagueId);
    const colleagues = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.customers
      WHERE organization_id = ${gym.org} AND phone = ${colleaguePhone}`;
    expect(colleagues[0]!.count).toBe(1);
    const [importedRow] = await admin<{ phone: string; fullName: string }[]>`
      SELECT phone, full_name AS "fullName" FROM app.customers WHERE id = ${row3!.customerId}`;
    expect(importedRow).toEqual({ phone: normalPhone, fullName: 'Amina Normale' });
    const notifications = await admin<{ message: string }[]>`
      SELECT message FROM app.staff_notifications
      WHERE organization_id = ${gym.org} AND event_key = ${`member_import.completed:${draftId}`}`;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.message).toBe('Import terminé : 1 membre enregistré, 1 ligne refusée.');
    const events = await admin<{ metadata: Record<string, number> }[]>`
      SELECT metadata FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type = 'member_import.imported'`;
    expect(events[0]!.metadata).toEqual({ imported: 1, refused: 1, skipped: 0, waiting: 0 });
    const history = await auth(gym.owner, gym.org).get('/history').expect(200);
    expect(history.body.items[0]).toMatchObject({
      action: 'member_import.imported',
      importResult: { imported: 1, refused: 1, skipped: 0, waiting: 0 },
    });
    expect(JSON.stringify(history.body)).not.toMatch(/Collègue Inscrit|=1\+1|amina@example|\+2127/);

    const csvResponse = await importCsv(gym, gym.owner, draftId).expect(200);
    expect(csvResponse.headers['content-type']).toMatch(/^text\/csv; charset=utf-8$/);
    expect(csvResponse.headers['content-disposition']).toContain('attachment; filename="lignes-refusees-import-membres.csv"');
    expect(csvResponse.headers['cache-control']).toBe('private, no-store');
    expect(csvResponse.headers['x-content-type-options']).toBe('nosniff');
    const exported = csvResponse.text;
    expect(exported.startsWith('\uFEFF')).toBe(true);
    expect(exported).toContain('"Ligne";"Nom complet";"Téléphone";"Email";"Formule";"Date de fin";"Motif"');
    expect(exported).toContain(`"2";"'=1+1";"'${colleaguePhone}";"";"Mensuel";"2027-12-31";"Membre déjà existant (même téléphone ou nom proche)"`);
    expect(exported).not.toContain('Amina Normale');

    const unchanged = await uploadDraft(gym, gym.owner, Buffer.from(exported, 'utf8')).expect(201);
    expect(unchanged.body.counts).toMatchObject({ total: 1, ready: 0, duplicate: 1, error: 0, selected: 0 });
    const stillDuplicate = await confirmImport(gym, gym.owner, unchanged.body.id as string).expect(400);
    expect(stillDuplicate.body.code).toBe('IMPORT_SELECTION_EMPTY');
    expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org} AND phone = ${colleaguePhone}`).toHaveLength(1);

    const correctedPhone = uniquePhone(612);
    const correctedFile = exported.replace(`"'+${colleaguePhone.slice(1)}"`, `"${correctedPhone}"`);
    expect(correctedFile).not.toBe(exported);
    const reuploaded = await uploadDraft(gym, gym.owner, Buffer.from(correctedFile, 'utf8')).expect(201);
    expect(reuploaded.body.counts).toMatchObject({ total: 1, ready: 1, duplicate: 0, error: 0, selected: 1 });
    const reimported = await confirmImport(gym, gym.owner, reuploaded.body.id as string).expect(200);
    expect(reimported.body).toMatchObject({
      status: 'imported',
      counts: { imported: 1, refused: 0, skipped: 0, waiting: 0 },
    });
    const [importedCorrected] = await admin<{ phone: string; fullName: string }[]>`
      SELECT phone, full_name AS "fullName" FROM app.customers
      WHERE organization_id = ${gym.org} AND phone = ${correctedPhone}`;
    expect(importedCorrected).toEqual({ phone: correctedPhone, fullName: '=1+1' });
  });

  it('AC7 stops a suspended gym, imports nothing while inactive and waits for a manual Continue after reactivation', async () => {
    const precreated = await uploadDraft(gym, gym.owner, csv(readyRows(1, 700))).expect(201);
    const precreatedId = precreated.body.id as string;
    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    try {
      const suspendedUpload = await uploadDraft(gym, gym.owner, csv(readyRows(1, 710)));
      expect(suspendedUpload.status).toBe(409);
      expect(suspendedUpload.body.code).toBe('ORGANIZATION_NOT_ACTIVE');
      const denied = await confirmImport(gym, gym.owner, precreatedId).expect(409);
      expect(denied.body.code).toBe('ORGANIZATION_NOT_ACTIVE');
      expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(0);
      const [stillDraft] = await admin<{ status: string; confirmedAt: string | null }[]>`
        SELECT status, confirmed_at AS "confirmedAt" FROM app.member_import_drafts WHERE id = ${precreatedId}`;
      expect(stillDraft).toEqual({ status: 'draft', confirmedAt: null });
    } finally {
      await admin`UPDATE app.organizations SET status = 'active' WHERE id = ${gym.org}`;
    }

    const created = await uploadDraft(gym, gym.owner, csv(readyRows(400))).expect(201);
    const draftId = created.body.id as string;
    await admin.unsafe(`
      CREATE FUNCTION private.test_suspend_member_import_group() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
      BEGIN
        IF NEW.phone = '${uniquePhone(1)}' THEN
          UPDATE app.organizations SET status = 'suspended' WHERE id = '${gym.org}'::uuid;
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER test_suspend_member_import_group AFTER INSERT ON app.customers
      FOR EACH ROW EXECUTE FUNCTION private.test_suspend_member_import_group();
    `);
    let confirmed: { body: Record<string, unknown> } = { body: {} };
    try {
      const response = await confirmImport(gym, gym.owner, draftId).expect(200);
      confirmed = response;
    } finally {
      await admin.unsafe(`
        DROP TRIGGER IF EXISTS test_suspend_member_import_group ON app.customers;
        DROP FUNCTION IF EXISTS private.test_suspend_member_import_group();
      `);
    }
    try {
      expect(confirmed.body).toMatchObject({
        draftId, status: 'importing', running: false, canContinue: false,
        blockedReason: 'ORGANIZATION_NOT_ACTIVE', expired: false,
        counts: { imported: 200, refused: 0, skipped: 0, waiting: 200 },
      });
      expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(200);
      const [stored] = await admin<{ status: string; token: string | null; lease: string | null }[]>`
        SELECT status, run_token AS token, run_lease_until AS lease
        FROM app.member_import_drafts WHERE id = ${draftId}`;
      expect(stored).toEqual({ status: 'importing', token: null, lease: null });
      expect((await importResult(gym, gym.owner, draftId).expect(409)).body.code).toBe('ORGANIZATION_NOT_ACTIVE');
      expect((await continueImport(gym, gym.owner, draftId).expect(409)).body.code).toBe('ORGANIZATION_NOT_ACTIVE');
      expect((await confirmImport(gym, gym.owner, draftId).expect(409)).body.code).toBe('ORGANIZATION_NOT_ACTIVE');
      expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(200);
    } finally {
      await admin`UPDATE app.organizations SET status = 'active' WHERE id = ${gym.org}`;
    }
    const afterReactivation = await importResult(gym, gym.owner, draftId).expect(200);
    expect(afterReactivation.body).toMatchObject({
      status: 'importing', running: false, canContinue: true, blockedReason: null,
      counts: { imported: 200, refused: 0, skipped: 0, waiting: 200 },
    });
    expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(200);
    const continued = await continueImport(gym, gym.owner, draftId).expect(200);
    expect(continued.body).toMatchObject({
      status: 'imported', running: false, canContinue: false, blockedReason: null,
      counts: { imported: 400, refused: 0, skipped: 0, waiting: 0 },
    });
    const rows = await admin<{ outcome: string; customerId: string | null }[]>`
      SELECT outcome, customer_id AS "customerId" FROM app.member_import_rows
      WHERE draft_id = ${draftId} ORDER BY row_number`;
    expect(rows).toHaveLength(400);
    expect(rows.every((row) => row.outcome === 'imported' && row.customerId)).toBe(true);
    expect(new Set(rows.map((row) => row.customerId)).size).toBe(400);
    expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(400);
    const repeated = await continueImport(gym, gym.owner, draftId).expect(200);
    expect(repeated.body.counts).toEqual({ imported: 400, refused: 0, skipped: 0, waiting: 0 });
    expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(400);
    expect(await admin`SELECT id FROM app.staff_notifications WHERE organization_id = ${gym.org} AND event_key = ${`member_import.completed:${draftId}`}`).toHaveLength(1);
    expect(await admin`SELECT id FROM private.audit_events WHERE organization_id = ${gym.org} AND event_type = 'member_import.imported'`).toHaveLength(1);
  });

  it('AC8 sends one completion notification and only the highest 90% threshold when a group crosses 80% and 90%', async () => {
    await setMemberLimit(admin, gym.org, 10);
    const created = await uploadDraft(gym, gym.owner, csv(readyRows(9))).expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({ ready: 9, selected: 9 });
    await admin`DELETE FROM app.staff_notifications WHERE organization_id = ${gym.org}`;
    const confirmed = await confirmImport(gym, gym.owner, draftId).expect(200);
    expect(confirmed.body).toMatchObject({
      status: 'imported',
      counts: { imported: 9, refused: 0, skipped: 0, waiting: 0 },
      freePlaces: { memberLimit: 10, membersUsed: 9, freePlaces: 1 },
    });
    const notifications = await admin<{ eventKey: string; message: string }[]>`
      SELECT event_key AS "eventKey", message FROM app.staff_notifications
      WHERE organization_id = ${gym.org} ORDER BY event_key`;
    const threshold = notifications.filter((notification) => notification.eventKey.startsWith('member_limit.threshold:'));
    expect(threshold).toHaveLength(1);
    expect(threshold[0]!.eventKey).toMatch(/^member_limit\.threshold:90:\d{4}-w\d{2}$/);
    expect(threshold[0]!.message).toContain('90 %');
    expect(notifications.filter((notification) => notification.eventKey.includes(':80:'))).toEqual([]);
    const completion = notifications.filter((notification) => notification.eventKey === `member_import.completed:${draftId}`);
    expect(completion).toHaveLength(1);
    expect(completion[0]!.message).toBe('Import terminé : 9 membres enregistrés.');
    expect(notifications).toHaveLength(2);
    await confirmImport(gym, gym.owner, draftId).expect(200);
    await continueImport(gym, gym.owner, draftId).expect(200);
    const afterRetries = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.staff_notifications WHERE organization_id = ${gym.org}`;
    expect(afterRetries[0]!.count).toBe(2);
  });

  it('AC11 deletes waiting and refused rows after 7 fixed days, keeps counts and purges globally only without an active lease', async () => {
    const colleaguePhone = uniquePhone(620);
    const created = await uploadDraft(gym, gym.owner, csv([
      ['Refusée', colleaguePhone, null, null, null],
      ...readyRows(3, 621),
    ])).expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({ ready: 4, selected: 4 });
    await admin`INSERT INTO app.customers (organization_id, site_id, full_name, first_name, last_name, phone, status)
      VALUES (${gym.org}, ${gym.site}, 'Collègue Existant', 'Collègue', 'Existant', ${colleaguePhone}, 'active')`;
    await setMemberLimit(admin, gym.org, 3);
    const confirmed = await confirmImport(gym, gym.owner, draftId).expect(200);
    expect(confirmed.body).toMatchObject({
      draftId, status: 'importing', running: false, canContinue: false,
      blockedReason: 'MEMBER_LIMIT_REACHED', expired: false,
      previewCounts: { total: 4, ready: 4, duplicate: 0, error: 0, skipped: 0, corrected: 0, selected: 4 },
      counts: { imported: 2, refused: 1, skipped: 0, waiting: 1 },
      freePlaces: { memberLimit: 3, membersUsed: 3, freePlaces: 0 },
      refusedCsvAvailable: true,
    });
    expect(Date.parse(confirmed.body.expiresAt) - Date.parse(confirmed.body.confirmedAt))
      .toBe(7 * 24 * 60 * 60 * 1000);
    const previewCounts = { total: 4, ready: 4, duplicate: 0, error: 0, skipped: 0, corrected: 0, selected: 4 };
    const [before] = await admin<{ rows: number }[]>`
      SELECT count(*)::int AS rows FROM app.member_import_rows WHERE draft_id = ${draftId}`;
    expect(before!.rows).toBe(4);
    await admin`UPDATE app.member_import_drafts SET confirmed_at = now() - interval '8 days' WHERE id = ${draftId}`;
    const [fixed] = await admin<{ confirmedAt: string; expiresAt: string }[]>`
      SELECT to_char(confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "confirmedAt",
        to_char((confirmed_at + interval '7 days') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "expiresAt"
      FROM app.member_import_drafts WHERE id = ${draftId}`;
    const expired = await importResult(gym, gym.owner, draftId).expect(200);
    expect(expired.body).toMatchObject({
      draftId, status: 'importing', running: false, canContinue: false,
      blockedReason: 'IMPORT_EXPIRED', expired: true,
      confirmedAt: fixed!.confirmedAt, expiresAt: fixed!.expiresAt,
      previewCounts,
      counts: { imported: 2, refused: 1, skipped: 0, waiting: 1 },
      freePlaces: { memberLimit: 3, membersUsed: 3, freePlaces: 0 },
      refusedCsvAvailable: false,
    });
    expect(Date.parse(expired.body.expiresAt) - Date.parse(expired.body.confirmedAt))
      .toBe(7 * 24 * 60 * 60 * 1000);
    const expiredContinue = await continueImport(gym, gym.owner, draftId).expect(200);
    expect(expiredContinue.body).toMatchObject({
      expiresAt: fixed!.expiresAt, expired: true, blockedReason: 'IMPORT_EXPIRED',
      canContinue: false, counts: { imported: 2, refused: 1, skipped: 0, waiting: 1 },
    });
    const expiredConfirm = await confirmImport(gym, gym.owner, draftId).expect(200);
    expect(expiredConfirm.body.expiresAt).toBe(fixed!.expiresAt);
    const [afterExpiry] = await admin<{
      rows: number; imported: number; refused: number; skipped: number; waiting: number;
      status: string; previewCounts: Record<string, number>;
    }[]>`
      SELECT (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId}) AS rows,
        draft.imported_count AS imported, draft.refused_count AS refused,
        draft.skipped_count AS skipped, draft.waiting_count AS waiting,
        draft.status, draft.preview_counts AS "previewCounts"
      FROM app.member_import_drafts draft WHERE draft.id = ${draftId}`;
    expect(afterExpiry).toMatchObject({
      rows: 0, imported: 2, refused: 1, skipped: 0, waiting: 1,
      status: 'importing', previewCounts,
    });
    const expiredCsv = await importCsv(gym, gym.owner, draftId).expect(410);
    expect(expiredCsv.body.code).toBe('IMPORT_DRAFT_EXPIRED');

    await admin`UPDATE app.gym_subscriptions SET member_limit = 10 WHERE organization_id = ${gym.org}`;
    const expiredGymDraft = await uploadDraft(gym, gym.owner, csv(readyRows(3, 630))).expect(201);
    const expiredGymDraftId = expiredGymDraft.body.id as string;
    await confirmImport(gym, gym.owner, expiredGymDraftId).expect(200);
    await admin`UPDATE app.member_import_drafts SET confirmed_at = now() - interval '8 days'
      WHERE id = ${expiredGymDraftId}`;
    const freshOtherDraft = await uploadDraft(otherGym, otherGym.owner, csv(readyRows(1, 640))).expect(201);
    await confirmImport(otherGym, otherGym.owner, freshOtherDraft.body.id as string).expect(200);
    const leasedOtherDraft = await uploadDraft(otherGym, otherGym.owner, csv(readyRows(2, 650))).expect(201);
    const leasedDraftId = leasedOtherDraft.body.id as string;
    await admin`UPDATE app.member_import_drafts
      SET status = 'importing', confirmed_at = now() - interval '8 days',
        run_token = ${randomUUID()}, run_lease_until = now() + interval '1 hour'
      WHERE id = ${leasedDraftId}`;
    expect(await admin`SELECT id FROM app.member_import_rows WHERE draft_id = ${leasedDraftId}`).toHaveLength(2);
    const [firstPurge] = await admin<{ removed: number }[]>`
      SELECT private.purge_expired_member_import_rows() AS removed`;
    expect(firstPurge!.removed).toBe(3);
    expect(await admin`SELECT id FROM app.member_import_rows WHERE draft_id = ${expiredGymDraftId}`).toHaveLength(0);
    expect(await admin`SELECT id FROM app.member_import_rows WHERE draft_id = ${leasedDraftId}`).toHaveLength(2);
    expect(await admin`SELECT id FROM app.member_import_rows WHERE draft_id = ${freshOtherDraft.body.id}`).toHaveLength(1);
    await admin`UPDATE app.member_import_drafts SET run_token = NULL, run_lease_until = NULL WHERE id = ${leasedDraftId}`;
    const [secondPurge] = await admin<{ removed: number }[]>`
      SELECT private.purge_expired_member_import_rows() AS removed`;
    expect(secondPurge!.removed).toBe(2);
    expect(await admin`SELECT id FROM app.member_import_rows WHERE draft_id = ${leasedDraftId}`).toHaveLength(0);
    const [thirdPurge] = await admin<{ removed: number }[]>`
      SELECT private.purge_expired_member_import_rows() AS removed`;
    expect(thirdPurge!.removed).toBe(0);
    const [grants] = await admin<{
      anon: boolean; authenticated: boolean; serviceRole: boolean; runtime: boolean;
      definer: boolean; volatile: string; searchPath: string[];
    }[]>`
      SELECT
        has_function_privilege('anon', 'private.purge_expired_member_import_rows()', 'EXECUTE') AS anon,
        has_function_privilege('authenticated', 'private.purge_expired_member_import_rows()', 'EXECUTE') AS authenticated,
        has_function_privilege('service_role', 'private.purge_expired_member_import_rows()', 'EXECUTE') AS "serviceRole",
        has_function_privilege('gymtrack_runtime', 'private.purge_expired_member_import_rows()', 'EXECUTE') AS runtime,
        p.prosecdef AS definer, p.provolatile AS volatile, p.proconfig AS "searchPath"
      FROM pg_proc p
      WHERE p.oid = 'private.purge_expired_member_import_rows()'::regprocedure`;
    expect(grants).toEqual({
      anon: false, authenticated: false, serviceRole: false, runtime: false,
      definer: true, volatile: 'v', searchPath: ['search_path=pg_catalog'],
    });
  });

  it('AC13 denies other gyms, managers and direct runtime access to confirmation, continuation, result and CSV', async () => {
    const created = await uploadDraft(gym, gym.owner, csv(readyRows(2))).expect(201);
    const draftId = created.body.id as string;
    for (const [token, org] of [
      [otherGym.owner, otherGym.org],
      [gym.manager, gym.org],
      [gym.zeroSiteManager, gym.org],
      [otherGym.owner, gym.org],
    ] as const) {
      const confirmed = await auth(token, org).post(`/member-imports/drafts/${draftId}/import`);
      expect([403, 404]).toContain(confirmed.status);
      const continued = await auth(token, org).post(`/member-imports/drafts/${draftId}/continue`);
      expect([403, 404]).toContain(continued.status);
      const result = await auth(token, org).get(`/member-imports/drafts/${draftId}/result`);
      expect([403, 404]).toContain(result.status);
      const csvResponse = await auth(token, org).get(`/member-imports/drafts/${draftId}/refused.csv`);
      expect([403, 404]).toContain(csvResponse.status);
    }
    const [unchangedDraft] = await admin<{ status: string; confirmedAt: string | null; rows: number }[]>`
      SELECT (SELECT status FROM app.member_import_drafts WHERE id = ${draftId}) AS status,
        (SELECT confirmed_at FROM app.member_import_drafts WHERE id = ${draftId}) AS "confirmedAt",
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId}) AS rows`;
    expect(unchangedDraft).toEqual({ status: 'draft', confirmedAt: null, rows: 2 });
    expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(0);

    const confirmed = await confirmImport(gym, gym.owner, draftId).expect(200);
    expect(confirmed.body.status).toBe('imported');
    expect(confirmed.body.counts).toEqual({ imported: 2, refused: 0, skipped: 0, waiting: 0 });
    for (const [token, org] of [
      [otherGym.owner, otherGym.org],
      [gym.manager, gym.org],
      [gym.zeroSiteManager, gym.org],
      [otherGym.owner, gym.org],
    ] as const) {
      const retried = await auth(token, org).post(`/member-imports/drafts/${draftId}/import`);
      expect([403, 404]).toContain(retried.status);
      const continued = await auth(token, org).post(`/member-imports/drafts/${draftId}/continue`);
      expect([403, 404]).toContain(continued.status);
      const result = await auth(token, org).get(`/member-imports/drafts/${draftId}/result`);
      expect([403, 404]).toContain(result.status);
      const csvResponse = await auth(token, org).get(`/member-imports/drafts/${draftId}/refused.csv`);
      expect([403, 404]).toContain(csvResponse.status);
    }
    expect(await admin`SELECT id FROM app.customers WHERE organization_id = ${gym.org}`).toHaveLength(2);
    expect(await admin`SELECT id FROM app.staff_notifications WHERE organization_id = ${gym.org}`).toHaveLength(1);
    expect(await admin`SELECT id FROM private.audit_events WHERE organization_id = ${gym.org} AND event_type = 'member_import.imported'`).toHaveLength(1);

    const visibleTo = (user: string) => harness.database.withIdentity(user, async (tx) => {
      const [row] = await tx.execute<{ drafts: number; rows: number }>(sql`SELECT
        (SELECT count(*)::int FROM app.member_import_drafts WHERE id = ${draftId}::uuid) AS drafts,
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId}::uuid) AS rows`);
      return row;
    });
    expect(await visibleTo(otherGym.owner)).toEqual({ drafts: 0, rows: 0 });
    expect(await visibleTo(gym.manager)).toEqual({ drafts: 0, rows: 0 });
    expect(await visibleTo(gym.owner)).toEqual({ drafts: 1, rows: 2 });
    const changed = await harness.database.withIdentityWrite(otherGym.owner, (tx) => tx.execute(sql`
      UPDATE app.member_import_drafts SET status = 'draft'
      WHERE id = ${draftId}::uuid RETURNING id`));
    expect(changed).toHaveLength(0);
    const changedRows = await harness.database.withIdentityWrite(gym.manager, (tx) => tx.execute(sql`
      UPDATE app.member_import_rows SET outcome = 'waiting'
      WHERE draft_id = ${draftId}::uuid RETURNING id`));
    expect(changedRows).toHaveLength(0);
    const [finalDraft] = await admin<{ status: string; outcome: string }[]>`
      SELECT (SELECT status FROM app.member_import_drafts WHERE id = ${draftId}) AS status,
        (SELECT outcome FROM app.member_import_rows WHERE draft_id = ${draftId} AND row_number = 2) AS outcome`;
    expect(finalDraft).toEqual({ status: 'imported', outcome: 'imported' });
  });

  it('AC15 imports 2,000 ready rows for a gym with 2,000 members in 200-row groups within statement and transaction budgets', async () => {
    const existing = Array.from({ length: 2000 }, (_, index) => {
      const n = index + 1;
      return {
        full_name: `Ancien ${n}`,
        first_name: 'Ancien',
        last_name: `${n}`,
        phone: uniquePhone(100000 + index),
      };
    });
    await admin`INSERT INTO app.customers(organization_id, site_id, full_name, first_name, last_name, phone)
      SELECT ${gym.org}::uuid, ${gym.site}::uuid, item.full_name, item.first_name, item.last_name, item.phone
      FROM jsonb_to_recordset(${admin.json(existing)})
        AS item(full_name text, first_name text, last_name text, phone text)`;
    const created = await uploadDraft(gym, gym.owner, csv(readyRows(2000))).expect(201);
    const draftId = created.body.id as string;
    expect(created.body.counts).toMatchObject({
      total: 2000, ready: 2000, duplicate: 0, error: 0, selected: 2000,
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
    let confirmed: { body: Record<string, unknown> } = { body: {} };
    let importMs = 0;
    try {
      const started = performance.now();
      const response = await confirmImport(gym, gym.owner, draftId).expect(200);
      importMs = Math.round(performance.now() - started);
      confirmed = response;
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
    const slowest = measured.reduce((worst, current) => current.ms > worst.ms ? current : worst, { text: '', ms: 0 });
    const customerInserts = statements.filter((statement) => /INSERT INTO app\.customers\b/i.test(statement.text));
    expect(confirmed.body).toMatchObject({
      draftId, status: 'imported', running: false, canContinue: false, blockedReason: null, expired: false,
      counts: { imported: 2000, refused: 0, skipped: 0, waiting: 0 },
      freePlaces: { memberLimit: null, membersUsed: 4000, freePlaces: null },
      refusedCsvAvailable: false,
    });
    expect(customerInserts).toHaveLength(10);
    expect(customerInserts.every((statement) => statement.text.includes('jsonb_to_recordset'))).toBe(true);
    expect(transactionMs).toHaveLength(12);
    const slowestTransaction = Math.max(...transactionMs);
    expect(importMs).toBeLessThan(60_000);
    expect(measured.length).toBeGreaterThan(50);
    expect(measured.length).toBeLessThan(400);
    expect(slowest.ms).toBeGreaterThan(0);
    expect(slowest.ms).toBeLessThan(2_000);
    expect(slowestTransaction).toBeLessThan(3_000);
    console.info(`[measure] member import 2000 rows in 200-row groups: import=${importMs}ms statements=${measured.length} inserts=${customerInserts.length} slowestStatement=${slowest.ms}ms slowestTransaction=${Math.round(slowestTransaction)}ms slowestSql=${slowest.text.replace(/\s+/g, ' ').slice(0, 80)}`);

    const [resultState] = await admin<{
      customers: number; importedRows: number; linkedRows: number; distinctLinks: number; wrongLinks: number;
      memberships: number; importedMemberships: number; periods: number; payments: number;
    }[]>`
      SELECT
        (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS customers,
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId} AND outcome = 'imported') AS "importedRows",
        (SELECT count(*)::int FROM app.member_import_rows WHERE draft_id = ${draftId} AND customer_id IS NOT NULL) AS "linkedRows",
        (SELECT count(DISTINCT customer_id)::int FROM app.member_import_rows WHERE draft_id = ${draftId}) AS "distinctLinks",
        (SELECT count(*)::int FROM app.member_import_rows linked_row
          JOIN app.customers customer ON customer.id = linked_row.customer_id
          WHERE linked_row.draft_id = ${draftId}
            AND (customer.full_name, customer.phone) IS DISTINCT FROM (linked_row.full_name, linked_row.phone)) AS "wrongLinks",
        (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${gym.org}) AS memberships,
        (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${gym.org} AND imported_from_file) AS "importedMemberships",
        (SELECT count(*)::int FROM app.membership_periods WHERE organization_id = ${gym.org}) AS periods,
        (SELECT count(*)::int FROM app.payments WHERE organization_id = ${gym.org}) AS payments`;
    expect(resultState).toEqual({
      customers: 4000, importedRows: 2000, linkedRows: 2000, distinctLinks: 2000, wrongLinks: 0,
      memberships: 2000, importedMemberships: 2000, periods: 0, payments: 0,
    });
    expect(await admin`SELECT id FROM app.staff_notifications WHERE organization_id = ${gym.org} AND event_key = ${`member_import.completed:${draftId}`}`).toHaveLength(1);
    expect(await admin`SELECT id FROM private.audit_events WHERE organization_id = ${gym.org} AND event_type = 'member_import.imported'`).toHaveLength(1);
    const [activity] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM pg_stat_activity
      WHERE datname = current_database()
        AND usename = 'gymtrack_runtime'
        AND xact_start IS NOT NULL`;
    expect(activity!.count).toBe(0);
  });
});
