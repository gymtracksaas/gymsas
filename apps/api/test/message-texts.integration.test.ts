import type { INestApplication } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import { GymHistoryService } from '../src/gym-history/gym-history.service.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import { customerHttpErrors } from './support/customer-http-test.js';
import { expectDatabaseCode, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { buildRbacTestApp, forbiddenBody, inactiveBody, memberApi } from './support/member-rbac-support.js';

const STAFF = {
  manager: 'manager',
  cashier: ['members.read', 'memberships.read', 'periods.read', 'payments.collect'],
  reader: ['members.read', 'memberships.read'],
  membersOnly: ['members.read'],
  membershipsOnly: ['memberships.read'],
} as const satisfies Record<string, 'manager' | readonly string[]>;

const FRENCH = 'Bonjour {prenom} 👋\n\nÀ très bientôt chez {salle} !';
const ARABIC = 'مرحبا {prenom}\nكود: {code} 💪';

describe('message texts of a gym on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: CustomerPostgresHarness['admin'];
  let app: INestApplication;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template' });
    admin = harness.admin;
    app = await buildRbacTestApp({
      database: harness.database, rollout: rbacRolloutFromList('*'), verifyJwt: async (token) => ({ id: token }),
    });
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  const createGym = async () => {
    const [org, owner, site] = [randomUUID(), randomUUID(), randomUUID()];
    await admin`INSERT INTO auth.users(id) VALUES (${owner})`;
    await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${org},'Text gym',${`texts-${org}`},'active')`;
    await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${site},${org},'Casa')`;
    await admin`INSERT INTO app.staff_memberships(organization_id,auth_user_id,role,display_name,contact_email)
      VALUES (${org},${owner},'owner','Nadia','nadia@example.test')`;
    const staff: Record<string, string> = {};
    for (const [name, rights] of Object.entries<'manager' | readonly string[]>(STAFF)) {
      const [person, membership] = [randomUUID(), randomUUID()];
      const role = rights === 'manager' ? null : randomUUID();
      staff[name] = person;
      await admin`INSERT INTO auth.users(id) VALUES (${person})`;
      if (role && rights !== 'manager') {
        await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${org},${name},1)`;
        for (const permission of rights) {
          await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${role},${permission})`;
        }
      }
      await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,custom_role_id,display_name,contact_email)
        VALUES (${membership},${org},${person},${role ? null : 'manager'},${role},${name},${`${name}@example.test`})`;
      await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES (${org},${membership},${site})`;
    }
    return { org, owner, staff: staff as Record<keyof typeof STAFF, string> };
  };
  type Gym = Awaited<ReturnType<typeof createGym>>;

  const read = (gym: Gym, user: string = gym.owner, query = '') => memberApi(app, user, gym.org).get(`/message-texts${query}`);
  const save = (gym: Gym, target: string, body: unknown, closing: unknown = null, user: string = gym.owner) =>
    memberApi(app, user, gym.org).put(`/message-texts/${target}`).send({ body, closing });
  const restore = (gym: Gym, target: string, user: string = gym.owner) =>
    memberApi(app, user, gym.org).delete(`/message-texts/${target}`);
  const items = async (gym: Gym) => (await read(gym).expect(200)).body.items;

  const historyOf = async (gym: Gym) => (await new GymHistoryService(new CredentialGateService(harness.database))
    .list({ id: gym.owner }, () => ({ organizationId: gym.org, query: { limit: 25, category: 'settings' } }))).items;

  const stored = async (gym: Gym) => {
    const rows = await admin`SELECT message, language, body, closing FROM app.organization_message_texts
      WHERE organization_id = ${gym.org} ORDER BY message, language`;
    const [{ events }] = await admin<{ events: number }[]>`SELECT count(*)::int AS events
      FROM private.audit_events WHERE organization_id = ${gym.org}`;
    return { rows: rows.map((row) => ({ ...row })), events };
  };

  const countStatements = async (work: () => Promise<unknown>) => {
    const previous = getActiveTelemetryRuntime();
    let statements = 0;
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      countDatabaseStatement: () => { statements += 1; },
      traceDatabaseOperation: async (_operation, run) => run(() => undefined),
    });
    try {
      await work();
      return statements;
    } finally {
      setActiveTelemetryRuntime(previous);
    }
  };

  it('saves, replaces and reads each text exactly as written', async () => {
    const [gym, neighbour] = [await createGym(), await createGym()];
    const empty = await read(gym).expect(200);
    expect(empty.body).toEqual({ items: [] });
    expect(empty.headers['cache-control']).toBe('private, no-store');

    const welcome = await save(gym, 'welcome/fr', FRENCH).expect(200);
    expect(welcome.body).toEqual({ message: 'welcome', language: 'fr', body: FRENCH, closing: null });
    expect(welcome.headers['cache-control']).toBe('private, no-store');
    await save(gym, 'welcome/darija', ARABIC).expect(200);
    await save(gym, 'receipt/en', 'Hello {prenom}', 'See you at {salle}').expect(200);
    await save(gym, 'receipt/en', ' Hi {prenom}\r\n', null).expect(200);

    const expected = [
      { message: 'receipt', language: 'en', body: 'Hi {prenom}', closing: null },
      { message: 'welcome', language: 'darija', body: ARABIC, closing: null },
      { message: 'welcome', language: 'fr', body: FRENCH, closing: null },
    ];
    expect(await items(gym)).toEqual(expected);
    expect((await stored(gym)).rows).toEqual(expected);
    expect(await items(neighbour)).toEqual([]);
  });

  it('keeps closure texts out of the historical read and returns them only on request', async () => {
    const gym = await createGym();
    await save(gym, 'welcome/fr', FRENCH).expect(200);
    await save(gym, 'closure/fr', 'Bonjour {prenom}, prolongé jusqu’au {date}').expect(200);
    expect(await items(gym)).toEqual([{ message: 'welcome', language: 'fr', body: FRENCH, closing: null }]);
    const included = await read(gym, gym.owner, '?include=closure').expect(200);
    expect(included.body.items).toEqual([
      { message: 'closure', language: 'fr', body: 'Bonjour {prenom}, prolongé jusqu’au {date}', closing: null },
      { message: 'welcome', language: 'fr', body: FRENCH, closing: null },
    ]);
    for (const query of ['?include=insurance', '?include=closure&include=closure', '?include=']) {
      await read(gym, gym.owner, query).expect(400).expect(customerHttpErrors.validation);
    }
    const before = await stored(gym);
    await save(gym, 'closure/fr', 'Bonjour {montant}', null).expect(400).expect(customerHttpErrors.validation);
    await save(gym, 'closure/en', 'Hello {prenom}', 'Closing').expect(400).expect(customerHttpErrors.validation);
    expect(await stored(gym)).toEqual(before);
  });

  it('restores one language of one message and leaves the others', async () => {
    const gym = await createGym();
    for (const target of ['welcome/fr', 'welcome/en', 'ending/fr']) await save(gym, target, 'Salut {prenom}').expect(200);
    const restored = await restore(gym, 'welcome/fr').expect(204);
    expect(restored.text).toBe('');
    expect(restored.headers['cache-control']).toBe('private, no-store');
    const left = [{ message: 'ending', language: 'fr' }, { message: 'welcome', language: 'en' }];
    expect(await items(gym)).toMatchObject(left);
    await restore(gym, 'welcome/fr').expect(204);
    expect(await items(gym)).toHaveLength(2);
  });

  it('accepts the longest texts and refuses every invalid one without a write', async () => {
    const gym = await createGym();
    for (const [language, character] of [['fr', 'é'], ['darija', 'س'], ['en', '💪']]) {
      await save(gym, `unpaid/${language}`, character.repeat(600)).expect(200);
      await save(gym, `receipt/${language}`, character.repeat(250), character.repeat(250)).expect(200);
      await save(gym, `unpaid/${language}`, character.repeat(601)).expect(400).expect(customerHttpErrors.validation);
      await save(gym, `receipt/${language}`, character.repeat(251)).expect(400);
      await save(gym, `receipt/${language}`, 'ok', character.repeat(251)).expect(400);
    }
    const before = await stored(gym);
    const invalid: [string, unknown, unknown][] = [
      ['welcome/fr', '  ', null], ['welcome/fr', 'Bonjour {montant}', null], ['welcome/fr', 'Bonjour {inconnu}', null],
      ['unpaid/fr', 'Avant le {date}', null], ['receipt/fr', 'Payé {montant}', null], ['receipt/fr', 'Merci', '{date}'],
      ['welcome/fr', 'Bonjour {prenom', null], ['welcome/fr', 'a\u0000b', null], ['welcome/fr', 'a\ud83d', null],
      ['welcome/fr', 'Bonjour', 'Merci'], ['receipt/fr', 'Merci', ''], ['welcome/fr', null, null],
      ['insurance/fr', 'Bonjour', null], ['welcome/ar', 'Bonjour', null],
    ];
    for (const [target, body, closing] of invalid) {
      await save(gym, target, body, closing).expect(400).expect(customerHttpErrors.validation);
    }
    const owner = memberApi(app, gym.owner, gym.org);
    await owner.put('/message-texts/welcome/fr').send({ body: 'Bonjour' }).expect(400);
    await owner.put('/message-texts/welcome/fr').send({ body: 'Bonjour', closing: null, siteId: randomUUID() }).expect(400);
    await restore(gym, 'insurance/fr').expect(400);
    await restore(gym, 'welcome/ar').expect(400);
    expect(await stored(gym)).toEqual(before);
  });

  it('lets only the live owner of an active gym write', async () => {
    const [gym, neighbour] = [await createGym(), await createGym()];
    await save(gym, 'welcome/fr', FRENCH).expect(200);
    const before = await stored(gym);
    const refused = async (user: string) => {
      await save(gym, 'welcome/fr', 'Autre texte', null, user).expect(403).expect(forbiddenBody);
      await save(gym, 'ending/fr', 'Autre texte', null, user).expect(403).expect(forbiddenBody);
      await restore(gym, 'welcome/fr', user).expect(403).expect(forbiddenBody);
    };
    for (const user of [...Object.values(gym.staff), neighbour.owner]) await refused(user);

    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    await save(gym, 'welcome/fr', 'Autre texte').expect(409).expect(inactiveBody);
    await restore(gym, 'welcome/fr').expect(409).expect(inactiveBody);
    await admin`UPDATE app.organizations SET status = 'active' WHERE id = ${gym.org}`;
    const second = randomUUID();
    await admin`INSERT INTO auth.users(id) VALUES (${second})`;
    await admin`INSERT INTO app.staff_memberships(organization_id,auth_user_id,role,display_name,contact_email,revoked_at)
      VALUES (${gym.org},${second},'owner','Ancien','ancien@example.test',now())`;
    await refused(second);
    expect(await stored(gym)).toEqual(before);
  });

  it('lets staff who prepare messages read the texts, and nobody else', async () => {
    const [gym, neighbour] = [await createGym(), await createGym()];
    await save(gym, 'welcome/fr', FRENCH).expect(200);
    const { manager, cashier, reader, membersOnly, membershipsOnly } = gym.staff;
    for (const user of [manager, cashier, reader]) {
      expect((await read(gym, user).expect(200)).body.items).toMatchObject([{ body: FRENCH }]);
    }
    for (const user of [membersOnly, membershipsOnly, neighbour.owner]) {
      await read(gym, user).expect(403).expect(forbiddenBody);
    }
  });

  it('writes one history line for each real change, without the text', async () => {
    const gym = await createGym();
    await save(gym, 'receipt/darija', 'Premier secret', 'Fin secrète').expect(200);
    await save(gym, 'receipt/darija', ' Premier secret ', 'Fin secrète').expect(200);
    await save(gym, 'receipt/darija', 'Premier secret', null).expect(200);
    await restore(gym, 'receipt/darija').expect(204);
    await restore(gym, 'receipt/darija').expect(204);

    const lines = await historyOf(gym);
    expect(lines.map(({ action }) => action)).toEqual([
      'settings.message_text_restored', 'settings.message_text_updated', 'settings.message_text_updated',
    ]);
    for (const line of lines) {
      expect(line).toMatchObject({
        category: 'settings', actor: { authUserId: gym.owner, name: 'Nadia' }, member: null,
        target: { type: 'message_texts', id: gym.org, name: null }, messageText: { message: 'receipt', language: 'darija' },
      });
    }
    const [{ text }] = await admin<{ text: string }[]>`SELECT string_agg(to_jsonb(event)::text, '') AS text
      FROM private.audit_events event WHERE event.organization_id = ${gym.org}`;
    expect(text).not.toMatch(/secret|secrète/);
  });

  it('protects the texts when SQL runs directly as the runtime role', async () => {
    const [gym, neighbour] = [await createGym(), await createGym()];
    await save(gym, 'welcome/fr', FRENCH).expect(200);
    const before = await stored(gym);
    const direct = (user: string, statement: SQL) => harness.database.withIdentityWrite(user, (tx) => tx.execute(statement));
    const insert = sql`INSERT INTO app.organization_message_texts (organization_id, message, language, body)
      VALUES (${gym.org}::uuid, 'ending', 'fr', 'Texte')`;
    const refused = async (user: string, statement: SQL) => {
      const error: unknown = await direct(user, statement).then(() => undefined, (reason: unknown) => reason);
      expectDatabaseCode(error, '42501');
    };
    const change = sql`UPDATE app.organization_message_texts SET body = 'Texte'
      WHERE organization_id = ${gym.org}::uuid RETURNING message`;
    const remove = sql`DELETE FROM app.organization_message_texts WHERE organization_id = ${gym.org}::uuid RETURNING message`;

    for (const user of [gym.staff.manager, gym.staff.cashier, neighbour.owner]) {
      await refused(user, insert);
      expect(await direct(user, change)).toHaveLength(0);
      expect(await direct(user, remove)).toHaveLength(0);
    }
    await refused(gym.owner, sql`UPDATE app.organization_message_texts SET organization_id = ${neighbour.org}::uuid`);
    await refused(gym.owner, sql`SELECT updated_at FROM app.organization_message_texts`);
    const visible = (user: string) => harness.database.withIdentity(user, (tx) =>
      tx.execute(sql`SELECT message FROM app.organization_message_texts`));
    expect(await visible(gym.staff.reader)).toHaveLength(1);
    expect(await visible(neighbour.owner)).toHaveLength(0);

    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    await refused(gym.owner, insert);
    expect(await direct(gym.owner, change)).toHaveLength(0);
    expect(await direct(gym.owner, remove)).toHaveLength(0);
    expect(await stored(gym)).toEqual(before);
  });

  it('stays within the agreed statements', async () => {
    const gym = await createGym();
    const saving = () => save(gym, 'welcome/fr', FRENCH).expect(200);
    const restoring = () => restore(gym, 'welcome/fr').expect(204);
    expect(await countStatements(async () => saving())).toBe(5);
    expect(await countStatements(async () => saving())).toBe(4);
    expect(await countStatements(async () => read(gym).expect(200))).toBe(3);
    expect(await countStatements(async () => restoring())).toBe(5);
    expect(await countStatements(async () => restoring())).toBe(4);
  });
});
