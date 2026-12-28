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
    await admin`DELETE FROM app.member_import_drafts WHERE organization_id IN (${gym.org}, ${otherGym.org})`;
    await admin`DELETE FROM private.audit_event_personal_values
      WHERE event_id IN (SELECT id FROM private.audit_events WHERE organization_id IN (${gym.org}, ${otherGym.org}))`;
    await admin`DELETE FROM private.audit_events WHERE organization_id IN (${gym.org}, ${otherGym.org})`;
    await admin`DELETE FROM app.gym_subscriptions WHERE organization_id IN (${gym.org}, ${otherGym.org})`;
    await admin`DELETE FROM app.customers WHERE organization_id IN (${gym.org}, ${otherGym.org})`;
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
});
