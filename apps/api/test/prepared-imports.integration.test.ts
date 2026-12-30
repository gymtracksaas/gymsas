import { type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { GymHistoryModule } from '../src/gym-history/gym-history.module.js';
import { MemberImportsModule } from '../src/member-imports/member-imports.module.js';
import { startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';

type Gym = { org: string; owner: string; manager: string; site: string };

const HEADER = 'Nom complet;Téléphone;Email;Formule;Date de fin';

function phone(sequence: number): string {
  return `+2127${String(sequence).padStart(8, '0')}`;
}

function file(...rows: string[]): Buffer {
  return Buffer.from([HEADER, ...rows].join('\r\n'), 'utf8');
}

function readyFile(count: number, start = 0): Buffer {
  return file(...Array.from({ length: count }, (_, index) => `Nouveau ${start + index + 1};${phone(start + index + 1)};;;`));
}

describe('imports prepared by the GymTrack team on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: CustomerPostgresHarness['admin'];
  let app: INestApplication;
  const team = randomUUID();
  let gym: Gym;
  let other: Gym;

  async function createGym(name: string): Promise<Gym> {
    const created = { org: randomUUID(), owner: randomUUID(), manager: randomUUID(), site: randomUUID() };
    await admin`INSERT INTO auth.users(id) VALUES (${created.owner}), (${created.manager})`;
    await admin`INSERT INTO app.organizations(id,name,slug,status,phone)
      VALUES (${created.org}, ${name}, ${`prepared-${created.org}`}, 'active', '+212522000000')`;
    await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${created.site}, ${created.org}, 'Centre')`;
    await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,display_name,contact_email) VALUES
      (${randomUUID()}, ${created.org}, ${created.owner}, 'owner', 'Nadia Alaoui', 'nadia@example.test'),
      (${randomUUID()}, ${created.org}, ${created.manager}, 'manager', 'Salma Manager', 'salma@example.test')`;
    return created;
  }

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 2 });
    admin = harness.admin;
    await admin`INSERT INTO auth.users(id) VALUES (${team})`;
    await admin`INSERT INTO private.platform_admins(auth_user_id) VALUES (${team})`;
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule, MemberImportsModule, GymHistoryModule,
      ],
    })
      .overrideProvider(DatabaseService).useValue(harness.database)
      .overrideProvider(SupabaseJwtService)
      .useValue({ verify: async (token: string) => ({ id: token, email: token === team ? 'team@example.test' : undefined }) })
      .compile();
    app = module.createNestApplication();
    await app.init();
  }, 180_000);

  beforeEach(async () => {
    vi.stubEnv('GYMTRACK_PREPARED_IMPORTS_ENABLED', 'true');
    vi.stubEnv('GYMTRACK_WHATSAPP_PHONE', '+212600000000');
    gym = await createGym('Atlas');
    other = await createGym('Rif');
  });

  afterEach(() => vi.unstubAllEnvs());

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  const base = (org: string) => `/v1/admin/organizations/${org}/member-imports`;
  const call = (token: string, method: 'get' | 'post' | 'patch', path: string, org?: string) => {
    const pending = request(app.getHttpServer())[method](path).set('Authorization', `Bearer ${token}`);
    return org ? pending.set('X-Organization-Id', org) : pending;
  };
  const upload = (token: string, target: Gym, body: Buffer, action = '', site = target.site) =>
    call(token, 'post', `${base(target.org)}${action}?siteId=${site}`).set('Content-Type', 'text/csv').send(body);
  const page = async (org: string) => (await call(team, 'get', base(org)).expect(200)).body;
  const send = async (body = readyFile(2)) => (await upload(team, gym, body).expect(201)).body as { id: string };
  const stored = async () => {
    const [row] = await admin<{ customers: number; drafts: number; rows: number; prepared: number; notices: number }[]>`
      SELECT (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS customers,
        (SELECT count(*)::int FROM app.member_import_drafts WHERE organization_id = ${gym.org}) AS drafts,
        (SELECT count(*)::int FROM app.member_import_rows WHERE organization_id = ${gym.org}) AS rows,
        (SELECT count(*)::int FROM private.prepared_member_imports WHERE organization_id = ${gym.org}) AS prepared,
        (SELECT count(*)::int FROM app.staff_notifications WHERE organization_id = ${gym.org}) AS notices`;
    return row;
  };

  it('AC3 checks a file with counts only and stores nothing', async () => {
    await admin`INSERT INTO app.customers(organization_id,site_id,full_name,first_name,last_name,phone)
      VALUES (${gym.org}, ${gym.site}, 'Secrète Existante', 'Secrète', 'Existante', ${phone(900)})`;
    const answer = await upload(team, gym, file(
      `Nouveau Un;${phone(1)};;;`, `Autre Nom;${phone(900)};;;`, 'Sans Numéro;abc;;;',
    ), '/check').expect(200);
    expect(answer.headers['cache-control']).toBe('private, no-store');
    expect(answer.body).toMatchObject({
      counts: { total: 3, ready: 1, duplicate: 1, error: 1 },
      freePlaces: null,
      errors: [{ rowNumber: 4, codes: [{ field: 'phone', code: 'INVALID_PHONE' }] }],
    });
    expect(answer.body.columns).toContainEqual({ header: 'Nom complet', field: 'fullName' });
    expect(JSON.stringify(answer.body)).not.toMatch(/Secrète|Autre Nom|\+2127/);
    expect(await stored()).toEqual({ customers: 1, drafts: 0, rows: 0, prepared: 0, notices: 0 });
    const events = await admin`
      SELECT event_type, actor_auth_user_id AS actor, resource_id, metadata, history_category
      FROM private.audit_events WHERE organization_id = ${gym.org}`;
    expect(events).toEqual([{
      event_type: 'member_import.checked', actor: team, resource_id: gym.site,
      metadata: { totalRows: 3 }, history_category: null,
    }]);
  });

  it('AC1 AC2 AC5 AC8 gives the owner the draft, lets only the owner confirm and names both people', async () => {
    const { id } = await send();
    expect(await stored()).toEqual({ customers: 0, drafts: 1, rows: 2, prepared: 1, notices: 1 });
    const [notice] = await admin<{ message: string; link: string }[]>`
      SELECT message, link FROM app.staff_notifications WHERE organization_id = ${gym.org}`;
    const [deadline] = await admin<{ day: string; days: number }[]>`
      SELECT to_char(draft.expires_at AT TIME ZONE organization.timezone, 'DD/MM/YYYY') AS day,
        round(extract(epoch FROM draft.expires_at - draft.created_at) / 86400)::int AS days
      FROM app.member_import_drafts draft JOIN app.organizations organization ON organization.id = draft.organization_id
      WHERE draft.id = ${id}`;
    expect(deadline?.days).toBe(7);
    expect(notice).toEqual({
      message: `Votre import est prêt : 2 lignes à vérifier jusqu’au ${deadline?.day}.`,
      link: `/dashboard/members/import?organization=${gym.org}&draft=${id}`,
    });

    const imports = `/member-imports/drafts/${id}/import`;
    await call(team, 'post', imports, gym.org).expect(403);
    await call(gym.manager, 'post', imports, gym.org).expect(403);
    await call(team, 'post', `${base(gym.org)}/${id}/source-deleted`).expect(409);
    expect((await stored())?.customers).toBe(0);

    const list = await call(gym.owner, 'get', '/member-imports/drafts', gym.org).expect(200);
    expect(list.body).toMatchObject({ teamCanPrepare: true, items: [{ id, prepared: true, savedOnPurpose: true }] });
    await call(gym.owner, 'patch', `/member-imports/drafts/${id}/rows/2`, gym.org)
      .send({ fullName: 'Nom Corrigé' }).expect(200);
    await call(gym.owner, 'post', imports, gym.org).expect(200);
    expect((await stored())?.customers).toBe(2);

    expect((await page(gym.org)).items).toMatchObject([{
      id, siteName: 'Centre', state: 'confirmed', totalRows: 2, sourceDeletedAt: null,
      preparedBy: expect.stringContaining('team@example.test'),
    }]);
    const [platform] = await admin<{ message: string; link: string }[]>`
      SELECT message, link FROM private.platform_notifications WHERE event_key = ${`member_import.answered:${id}`}`;
    expect(platform).toEqual({
      message: 'The owner confirmed the import for Atlas. Delete the source file within 24 hours.',
      link: `/admin/organizations/${gym.org}/import`,
    });
    await call(team, 'post', `${base(gym.org)}/${id}/source-deleted`).expect(200);
    await call(team, 'post', `${base(gym.org)}/${id}/source-deleted`).expect(200);
    expect((await page(gym.org)).items[0]).toMatchObject({
      sourceDeletedAt: expect.any(String), sourceDeletedBy: expect.stringContaining('team@example.test'),
    });
    const events = await admin<{ event_type: string; actor: string; history_category: string | null }[]>`
      SELECT event_type, actor_auth_user_id AS actor, history_category FROM private.audit_events
      WHERE organization_id = ${gym.org} AND event_type LIKE 'member_import.%' ORDER BY event_type`;
    expect(events).toEqual([
      { event_type: 'member_import.imported', actor: gym.owner, history_category: 'member' },
      { event_type: 'member_import.prepared', actor: team, history_category: 'member' },
      { event_type: 'member_import.source_deleted', actor: team, history_category: null },
    ]);
    const history = await call(gym.owner, 'get', '/history', gym.org).expect(200);
    expect(history.body.items).toContainEqual(expect.objectContaining({
      action: 'member_import.prepared',
      importSummary: { totalRows: 2, readyRows: 2, duplicateRows: 0, errorRows: 0, skippedRows: 0, correctedRows: 0 },
    }));
    expect(JSON.stringify(history.body)).not.toContain('team@example.test');
  });

  it('AC4 deletes a refused draft and shows the refusal', async () => {
    const { id } = await send();
    await call(gym.owner, 'post', `/member-imports/drafts/${id}/cancel`, gym.org).expect(200);
    expect(await stored()).toMatchObject({ customers: 0, drafts: 0, rows: 0 });
    expect((await page(gym.org)).items).toMatchObject([{ id, state: 'refused', sourceDeletedAt: null }]);
    await call(team, 'post', `${base(gym.org)}/${id}/withdraw`).expect(409);
  });

  it('AC6 respects the member limit of a trial', async () => {
    await admin`INSERT INTO app.gym_subscriptions(id,organization_id,plan_name,starts_at,member_limit)
      VALUES (${randomUUID()}, ${gym.org}, 'Essai', now() - interval '1 day', 3)`;
    const answer = await upload(team, gym, readyFile(5)).expect(201);
    expect(answer.body).toMatchObject({ counts: { ready: 5 }, freePlaces: 3 });
    const [selected] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.member_import_rows WHERE organization_id = ${gym.org} AND selected`;
    expect(selected?.count).toBe(0);
    await call(gym.owner, 'patch', `/member-imports/drafts/${answer.body.id}/selection`, gym.org)
      .send({ selectedRowNumbers: [2, 3, 4, 5] }).expect(409);
  });

  it('AC7 deletes an unanswered draft after its last day and allows a new one', async () => {
    const { id } = await send();
    await admin`UPDATE app.member_import_drafts SET expires_at = now() - interval '1 minute' WHERE id = ${id}`;
    await admin`UPDATE private.prepared_member_imports SET expires_at = now() - interval '1 minute' WHERE draft_id = ${id}`;
    await page(other.org);
    expect(await stored()).toMatchObject({ drafts: 0, rows: 0, prepared: 1 });
    expect((await page(gym.org)).items).toMatchObject([{ id, state: 'expired', sourceDeletedAt: null }]);
    await send();
    expect((await stored())?.prepared).toBe(2);
  });

  it('AC7 records and announces an unanswered import when the global purge deletes it', async () => {
    const { id } = await send();
    await admin`UPDATE app.member_import_drafts SET expires_at = now() - interval '1 minute' WHERE id = ${id}`;
    await admin`SELECT private.purge_expired_member_import_drafts()`;
    expect(await stored()).toMatchObject({ drafts: 0, rows: 0 });
    const [followUp] = await admin<{ outcome: string }[]>`
      SELECT outcome FROM private.prepared_member_imports WHERE draft_id = ${id}`;
    expect(followUp?.outcome).toBe('expired');
    const notices = await admin<{ message: string }[]>`
      SELECT message FROM private.platform_notifications
      WHERE event_key = ${`member_import.answered:${id}`} AND auth_user_id = ${team}`;
    expect(notices.map(({ message }) => message)).toEqual([
      'The owner did not answer the import for Atlas. Delete the source file within 24 hours.',
    ]);
  });

  it('hides a waiting draft from the old and the new owner after a transfer and still withdraws it', async () => {
    const { id } = await send();
    const successor = randomUUID();
    await admin`INSERT INTO auth.users(id) VALUES (${successor})`;
    await admin`UPDATE app.staff_memberships SET revoked_at = now()
      WHERE organization_id = ${gym.org} AND auth_user_id = ${gym.owner}`;
    await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,display_name,contact_email)
      VALUES (${randomUUID()}, ${gym.org}, ${successor}, 'owner', 'Omar Nouveau', 'omar@example.test')`;
    for (const [token, status] of [[gym.owner, 403], [successor, 404]] as const) {
      await call(token, 'get', `/member-imports/drafts/${id}`, gym.org).expect(status);
      await call(token, 'post', `/member-imports/drafts/${id}/import`, gym.org).expect(status);
    }
    await call(team, 'post', `${base(gym.org)}/${id}/withdraw`).expect(200);
    expect(await stored()).toMatchObject({ customers: 0, drafts: 0, rows: 0 });
  });

  it('lets exactly one of withdraw and confirm win', async () => {
    let imported = 0;
    for (let round = 0; round < 4; round += 1) {
      const { id } = await send(readyFile(2, round * 2));
      const [confirmed, withdrawn] = await Promise.all([
        call(gym.owner, 'post', `/member-imports/drafts/${id}/import`, gym.org),
        call(team, 'post', `${base(gym.org)}/${id}/withdraw`),
      ]);
      expect([confirmed.status === 200, withdrawn.status === 200].filter(Boolean)).toHaveLength(1);
      if (confirmed.status === 200) {
        imported += 2;
        expect(withdrawn.status).toBe(409);
      } else {
        expect(confirmed.status).toBeLessThan(500);
      }
      expect((await stored())?.customers).toBe(imported);
    }
  });

  it('checks and sends 2,000 rows against 2,000 members within the time limit', async () => {
    await admin`INSERT INTO app.customers(organization_id,site_id,full_name,first_name,last_name,phone)
      SELECT ${gym.org}::uuid, ${gym.site}::uuid, 'Ancien ' || n, 'Ancien', n::text, '+2127' || lpad((n + 1800)::text, 8, '0')
      FROM generate_series(1, 2000) AS n`;
    for (const [action, status] of [['/check', 200], ['', 201]] as const) {
      const started = performance.now();
      const answer = await upload(team, gym, readyFile(2000), action).expect(status);
      const elapsed = Math.round(performance.now() - started);
      expect(answer.body.counts).toEqual({ total: 2000, ready: 1800, duplicate: 200, error: 0 });
      console.info(`[measure] prepared import 2000 rows + 2000 members ${action || '/send'}: ${elapsed}ms`);
      expect(elapsed).toBeLessThan(5_000);
    }
  });

  it('AC9 keeps one waiting import per gym and withdraws a wrong one with its notification', async () => {
    const { id } = await send();
    expect((await upload(team, gym, readyFile(1)).expect(409)).body.code).toBe('PREPARED_IMPORT_WAITING');
    expect((await page(gym.org)).organization.name).toBe('Atlas');
    expect((await page(other.org)).items).toEqual([]);
    await call(other.owner, 'get', `/member-imports/drafts/${id}`, other.org).expect(404);
    await call(team, 'post', `${base(other.org)}/${id}/withdraw`).expect(404);
    await call(team, 'post', `${base(gym.org)}/${id}/withdraw`).expect(200);
    await call(team, 'post', `${base(gym.org)}/${id}/withdraw`).expect(200);
    expect(await stored()).toEqual({ customers: 0, drafts: 0, rows: 0, prepared: 1, notices: 0 });
    expect((await page(gym.org)).items).toMatchObject([{ id, state: 'withdrawn' }]);
  });

  it.each([
    ['the switch', 'GYMTRACK_PREPARED_IMPORTS_ENABLED', ''],
    ['an official contact', 'GYMTRACK_WHATSAPP_PHONE', ''],
  ])('AC10 refuses files without %s but still closes earlier ones', async (_label, name, value) => {
    const { id } = await send();
    vi.stubEnv(name, value);
    for (const action of ['', '/check']) {
      const refused = await upload(team, other, readyFile(1), action).expect(409);
      expect(refused.body.code).toBe('PREPARED_IMPORTS_DISABLED');
    }
    expect((await page(gym.org)).enabled).toBe(false);
    const list = await call(gym.owner, 'get', '/member-imports/drafts', gym.org).expect(200);
    expect(list.body.teamCanPrepare).toBe(false);
    await call(team, 'post', `${base(gym.org)}/${id}/withdraw`).expect(200);
  });

  it('AC12 refuses owners, staff, a foreign site and a suspended gym without changing anything', async () => {
    const { id } = await send();
    const before = await stored();
    for (const token of [gym.owner, gym.manager, other.owner]) {
      await call(token, 'get', base(gym.org)).expect(403);
      await upload(token, gym, readyFile(1)).expect(403);
      await upload(token, gym, readyFile(1), '/check').expect(403);
      await call(token, 'post', `${base(gym.org)}/${id}/withdraw`).expect(403);
      await call(token, 'post', `${base(gym.org)}/${id}/source-deleted`).expect(403);
    }
    await upload(team, other, readyFile(1), '', gym.site).expect(404);
    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${other.org}`;
    expect((await upload(team, other, readyFile(1)).expect(409)).body.code).toBe('ORGANIZATION_NOT_ACTIVE');
    expect(await stored()).toEqual(before);
  });

  it('refuses direct runtime access to the follow-up table and functions', async () => {
    const as = (user: string, statement: ReturnType<typeof sql>) =>
      harness.database.withIdentity(user, (tx) => tx.execute(statement));
    const refused = async (attempt: Promise<unknown>) => {
      await expect(attempt).rejects.toMatchObject({ cause: { code: '42501' } });
    };
    await refused(as(team, sql`SELECT 1 FROM private.prepared_member_imports`));
    await refused(as(gym.owner, sql`SELECT private.prepared_member_import_page(${gym.org}::uuid)`));
    await refused(as(gym.owner, sql`SELECT private.prepare_member_import(${gym.org}::uuid, ${gym.site}::uuid, '[]'::jsonb, 'x')`));
    await refused(as(gym.owner, sql`SELECT private.close_prepared_member_import(${gym.org}::uuid, ${randomUUID()}::uuid, 'withdraw', 'x')`));
  });
});
