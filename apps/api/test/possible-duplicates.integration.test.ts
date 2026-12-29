import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import { GymHistoryService } from '../src/gym-history/gym-history.service.js';
import { MemberImportDraftsService } from '../src/member-imports/member-import-drafts.service.js';
import { newVerifier } from '../src/payments/cash-code.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import { startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { buildRbacTestApp, forbiddenBody, memberApi } from './support/member-rbac-support.js';

type Admin = CustomerPostgresHarness['admin'];

const PHONE = '+212612345678';
const MEMBER_KEYS = [
  'archivedAt', 'createdAt', 'email', 'firstName', 'fullName', 'id', 'lastName', 'memberCode', 'memberNumber', 'organizationId',
  'phone', 'photoVersion', 'siteId', 'status', 'updatedAt',
];
const DESK_PERMISSIONS = [
  'members.read', 'members.create', 'plans.read', 'memberships.read', 'memberships.create',
  'periods.read', 'periods.generate', 'payments.collect',
];

async function createGym(admin: Admin) {
  const gym = {
    org: randomUUID(), owner: randomUUID(), manager: randomUUID(), desk: randomUUID(), limited: randomUUID(),
    reader: randomUUID(), site: randomUUID(), otherSite: randomUUID(), plan: randomUUID(),
  };
  await admin`INSERT INTO auth.users(id) VALUES (${gym.owner}),(${gym.manager}),(${gym.desk}),(${gym.limited}),(${gym.reader})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${gym.org},'Duplicate gym',${`duplicate-${gym.org}`},'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${gym.site},${gym.org},'Casa'),(${gym.otherSite},${gym.org},'Rabat')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price)
    VALUES (${gym.plan},${gym.org},'Mensuel',1,250)`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role)
    VALUES (${randomUUID()},${gym.org},${gym.owner},'owner')`;
  const assign = (membership: string) => admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
    VALUES (${gym.org},${membership},${gym.site})`;
  const managerMembership = randomUUID();
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role)
    VALUES (${managerMembership},${gym.org},${gym.manager},'manager')`;
  await assign(managerMembership);
  for (const [person, name, permissions] of [
    [gym.desk, 'Accueil', DESK_PERMISSIONS],
    [gym.limited, 'Inscriptions', ['members.read', 'members.create']],
    [gym.reader, 'Lecture', ['members.read']],
  ] as const) {
    const [role, membership] = [randomUUID(), randomUUID()];
    await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${gym.org},${name},1)`;
    for (const permission of permissions) {
      await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${role},${permission})`;
    }
    await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,custom_role_id)
      VALUES (${membership},${gym.org},${person},${role})`;
    await assign(membership);
  }
  return gym;
}

type Gym = Awaited<ReturnType<typeof createGym>>;
type Person = { firstName: string; lastName: string; phone?: string };
type SaveOptions = {
  confirmed?: string[] | null;
  key?: string | null;
  pin?: string;
  site?: string;
  user?: string;
  target?: INestApplication;
};
type Warning = {
  possibleDuplicates: Array<{ id: string; memberCode: string; samePhone: boolean; sameName: boolean } & Record<string, unknown>>;
};

const newcomer: Person = { firstName: 'Anas', lastName: 'Berrada', phone: '06 12 34 56 78' };

describe('possible duplicates on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: Admin;
  let app: INestApplication;
  let secondApp: INestApplication;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 2 });
    admin = harness.admin;
    const rollout = rbacRolloutFromList('*');
    const verifyJwt = async (token: string) => ({ id: token });
    app = await buildRbacTestApp({ database: harness.runtimeDatabases[0], rollout, verifyJwt });
    secondApp = await buildRbacTestApp({ database: harness.runtimeDatabases[1], rollout, verifyJwt });
  });

  afterAll(async () => {
    try {
      await app?.close();
      await secondApp?.close();
    } finally {
      await harness?.close();
    }
  });

  const add = async (
    gym: Gym,
    { firstName, lastName, phone = null, minute = 0, site = gym.site, status = 'active' }:
      { firstName: string; lastName: string; phone?: string | null; minute?: number; site?: string; status?: string },
  ) => {
    const memberId = randomUUID();
    const [row] = await admin<{ code: string }[]>`
      INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone,status,created_at)
      VALUES (${memberId},${gym.org},${site},${firstName},${lastName},${phone},${status},
        '2026-10-01T10:00:00Z'::timestamptz + ${minute}::int * interval '1 minute')
      RETURNING member_code::text AS code`;
    return { id: memberId, code: row.code };
  };

  const state = async (gym: Gym) => {
    const [row] = await admin`SELECT
      (SELECT count(*)::int FROM app.customers WHERE organization_id = ${gym.org}) AS members,
      (SELECT count(*)::int FROM app.memberships WHERE organization_id = ${gym.org}) AS memberships,
      (SELECT count(*)::int FROM app.payments WHERE organization_id = ${gym.org}) AS payments,
      (SELECT last_code FROM private.member_code_counters WHERE organization_id = ${gym.org}) AS "lastCode",
      (SELECT count(*)::int FROM private.idempotency_requests WHERE organization_id = ${gym.org}) AS requests,
      (SELECT count(*)::int FROM private.audit_events WHERE organization_id = ${gym.org}) AS events,
      (SELECT sum(failures)::int FROM private.staff_cash_pins WHERE organization_id = ${gym.org}) AS "pinFailures"`;
    return row;
  };

  const lines = (gym: Gym) => admin`SELECT actor_auth_user_id AS actor, resource_id AS resource, site_id AS site,
      member_id AS member, member_code::text AS code, history_category AS category, metadata
    FROM private.audit_events
    WHERE organization_id = ${gym.org} AND event_type = 'member.duplicate_confirmed'
    ORDER BY created_at, id`;

  const countStatements = async <T>(work: () => Promise<T>) => {
    const previous = getActiveTelemetryRuntime();
    let statements = 0;
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      countDatabaseStatement: () => { statements += 1; },
      traceDatabaseOperation: async (_operation, run) => run(() => undefined),
    });
    try {
      return { result: await work(), statements };
    } finally {
      setActiveTelemetryRuntime(previous);
    }
  };

  const requirePin = async (gym: Gym) => {
    await admin`INSERT INTO app.organization_cash_settings(organization_id,cash_pin_required) VALUES (${gym.org},true)`;
    await admin`INSERT INTO private.staff_cash_pins(organization_id,auth_user_id) VALUES (${gym.org},${gym.owner})`;
    await admin`INSERT INTO private.staff_cash_pin_verifiers(organization_id,auth_user_id,verifier)
      VALUES (${gym.org},${gym.owner},${await newVerifier('4321')})`;
  };

  const simple = (gym: Gym, person: Person, options: SaveOptions = {}) => {
    const { confirmed = [], key = randomUUID(), site = gym.site, user = gym.owner, target = app } = options;
    const call = memberApi(target, user, gym.org).post('/members');
    return (key === null ? call : call.set('Idempotency-Key', key)).send({
      siteId: site, ...person, ...(confirmed === null ? {} : { confirmedDuplicateIds: confirmed }),
    });
  };
  const withPayment = (gym: Gym, person: Person, options: SaveOptions = {}) => {
    const { confirmed = [], key = randomUUID(), site = gym.site, user = gym.owner, target = app, pin } = options;
    const call = memberApi(target, user, gym.org).post('/members/register-and-collect');
    return (key === null ? call : call.set('Idempotency-Key', key)).send({
      siteId: site, ...person, planId: gym.plan, ...(pin === undefined ? {} : { pin }),
      ...(confirmed === null ? {} : { confirmedDuplicateIds: confirmed }),
    });
  };

  describe.each([
    { route: 'POST /members', save: simple, memberOf: (body: Record<string, unknown>) => body },
    {
      route: 'POST /members/register-and-collect',
      save: withPayment,
      memberOf: (body: Record<string, unknown>) => body.member as Record<string, unknown>,
    },
  ])('$route', ({ route, save, memberOf }) => {
    const paid = route.endsWith('register-and-collect');

    it('shows the same phone before anything is created', async () => {
      const gym = await createGym(admin);
      const existing = await add(gym, { firstName: 'Karim', lastName: 'Tazi', phone: PHONE });
      const before = await state(gym);
      const answer = await save(gym, newcomer).expect(200).expect('Cache-Control', 'private, no-store');
      expect(answer.body).toEqual({
        possibleDuplicates: [{
          id: existing.id, memberCode: existing.code, fullName: 'Karim Tazi', firstName: 'Karim', lastName: 'Tazi',
          siteId: gym.site, siteName: 'Casa', samePhone: true, sameName: false, archived: false, membershipEndDate: null,
        }],
      });
      expect(await state(gym)).toEqual(before);
    });

    it('shows a close name in both orders and with a usual variant, at any status', async () => {
      const gym = await createGym(admin);
      const existing = await add(gym, { firstName: 'Mohamed', lastName: 'El Alami', status: 'inactive' });
      await add(gym, { firstName: '-', lastName: '-' });
      const before = await state(gym);
      for (const [firstName, lastName] of [['Mohammed', 'Elalami'], ['EL ALAMI', 'Mouhamed']]) {
        const { possibleDuplicates } = (await save(gym, { firstName, lastName }).expect(200)).body as Warning;
        expect(possibleDuplicates).toMatchObject([{ id: existing.id, samePhone: false, sameName: true }]);
      }
      expect(await state(gym)).toEqual(before);
      await save(gym, { firstName: 'Mohamed', lastName: 'El Al' }).expect(201);
      await save(gym, { firstName: '-', lastName: '-' }).expect(201);
      expect(await lines(gym)).toHaveLength(0);
    });

    it('lists at most five matches, the same phone first and then the newest', async () => {
      const gym = await createGym(admin);
      const phones: Array<{ id: string; code: string }> = [];
      for (let minute = 0; minute < 4; minute += 1) {
        phones.push(await add(gym, { firstName: 'Famille', lastName: `Numero${minute}`, phone: PHONE, minute }));
      }
      const names: Array<{ id: string; code: string }> = [];
      for (let minute = 10; minute < 13; minute += 1) {
        names.push(await add(gym, { firstName: 'Berrada', lastName: 'Anas', minute }));
      }
      const expected = [phones[3], phones[2], phones[1], phones[0], names[2]].map(({ id }) => id);
      const warning = (await save(gym, newcomer).expect(200)).body as Warning;
      expect(warning.possibleDuplicates.map(({ id }) => id)).toEqual(expected);

      await save(gym, newcomer, { confirmed: expected }).expect(201);
      expect((await lines(gym)).map(({ metadata }) => metadata)).toEqual([
        { duplicateCodes: [...phones, names[2]].map(({ code }) => code) },
      ]);
    });

    it('creates the member after the confirmation and leaves the first one unchanged', async () => {
      const gym = await createGym(admin);
      const existing = await add(gym, { firstName: 'Karim', lastName: 'Tazi', phone: PHONE });
      const stored = () => admin`SELECT to_jsonb(member) AS row FROM app.customers AS member WHERE id = ${existing.id}`;
      const before = [...await stored()];
      const created = memberOf((await save(gym, newcomer, { confirmed: [existing.id], user: gym.manager }).expect(201)).body);
      expect(created).toMatchObject({ firstName: 'Anas', phone: PHONE });
      expect(created.memberCode).not.toBe(existing.code);
      expect([...await stored()]).toEqual(before);
      expect([...await lines(gym)]).toEqual([{
        actor: gym.manager, resource: created.id, site: gym.site, member: created.id, code: created.memberCode,
        category: 'member', metadata: { duplicateCodes: [existing.code] },
      }]);

      const history = new GymHistoryService(new CredentialGateService(harness.database));
      const page = await history.list({ id: gym.owner }, () => ({ organizationId: gym.org, query: { limit: 25 } }));
      expect(page.items).toMatchObject([{
        action: 'member.duplicate_confirmed', category: 'member', siteId: gym.site,
        actor: { authUserId: gym.manager }, member: { id: created.id, code: created.memberCode },
        duplicateCodes: [existing.code],
      }]);
    });

    it('warns again when a match appeared after the confirmation', async () => {
      const gym = await createGym(admin);
      const first = await add(gym, { firstName: 'Karim', lastName: 'Tazi', phone: PHONE });
      const second = await add(gym, { firstName: 'Salma', lastName: 'Tazi', phone: PHONE, minute: 1 });
      const before = await state(gym);
      const warning = (await save(gym, newcomer, { confirmed: [first.id] }).expect(200)).body as Warning;
      expect(warning.possibleDuplicates.map(({ id }) => id)).toEqual([second.id, first.id]);
      expect(await state(gym)).toEqual(before);
      await save(gym, newcomer, { confirmed: [first.id, second.id] }).expect(201);
    });

    it('creates one member for a repeated request and never checks or records it again', async () => {
      const gym = await createGym(admin);
      const existing = await add(gym, { firstName: 'Karim', lastName: 'Tazi', phone: PHONE });
      const key = randomUUID();
      const first = await save(gym, newcomer, { key, confirmed: [existing.id] }).expect(201);
      const after = await state(gym);
      for (const confirmed of [[existing.id], [], null]) {
        const again = await save(gym, newcomer, { key, confirmed }).expect(201);
        expect(memberOf(again.body)).toEqual(memberOf(first.body));
      }
      expect(await state(gym)).toEqual(after);
      expect(await lines(gym)).toHaveLength(1);

      const other = await save(gym, { ...newcomer, lastName: 'Autre' }, { key }).expect(409);
      expect(other.body.code).toBe('BUSINESS_CONFLICT');
      expect(await state(gym)).toEqual(after);
    });

    it('creates one member for the same request sent twice at the same moment', async () => {
      const gym = await createGym(admin);
      const key = randomUUID();
      const answers = await Promise.all([app, secondApp].map((target) => save(gym, newcomer, { key, target })));
      expect(answers.map(({ status }) => status)).toEqual([201, 201]);
      expect(memberOf(answers[1].body)).toEqual(memberOf(answers[0].body));
      expect(await state(gym)).toMatchObject({ members: 1, lastCode: 100, payments: paid ? 1 : 0 });
    });

    it('loses nobody when two people register the same phone at the same moment', async () => {
      const gym = await createGym(admin);
      const people = [
        { person: newcomer, user: gym.owner, target: app, key: randomUUID() },
        { person: { firstName: 'Lina', lastName: 'Fassi', phone: PHONE }, user: gym.manager, target: secondApp, key: randomUUID() },
      ];
      const answers = await Promise.all(people.map(({ person, ...options }) => save(gym, person, options)));
      expect(answers.map(({ status }) => status).sort()).toEqual([200, 201]);
      const waiting = answers.findIndex(({ status }) => status === 200);
      const created = memberOf(answers[1 - waiting].body);
      const warning = answers[waiting].body as Warning;
      expect(warning.possibleDuplicates.map(({ id }) => id)).toEqual([created.id]);
      const { person, ...options } = people[waiting];
      const second = memberOf((await save(gym, person, { ...options, confirmed: [String(created.id)] }).expect(201)).body);
      const third = (await save(gym, { firstName: 'Rim', lastName: 'Saadi', phone: PHONE }).expect(200)).body as Warning;
      expect(new Set(third.possibleDuplicates.map(({ id }) => id))).toEqual(new Set([created.id, second.id]));
    });

    it('answers exactly as without a match when the match is at a site the person cannot open', async () => {
      const [gym, empty] = [await createGym(admin), await createGym(admin)];
      const hidden = await add(gym, { firstName: 'Anas', lastName: 'Berrada', phone: PHONE, site: gym.otherSite });
      const observe = async (target: Gym, confirmed: string[], user: string) => {
        const before = await state(target);
        const { result, statements } = await countStatements(() => save(target, newcomer, { confirmed, user }));
        const after = await state(target);
        const member = memberOf(result.body);
        await admin`UPDATE app.customers SET first_name = 'Autre', phone = NULL WHERE id = ${String(member.id)}`;
        return {
          status: result.status, statements, body: Object.keys(result.body).sort(), member: Object.keys(member).sort(),
          name: [member.firstName, member.lastName, member.phone],
          events: Number(after.events) - Number(before.events), requests: Number(after.requests) - Number(before.requests),
          lines: (await lines(target)).length,
        };
      };
      for (const user of ['manager', 'desk'] as const) {
        const reference = await observe(empty, [], empty[user]);
        expect(reference).toMatchObject({ status: 201, member: MEMBER_KEYS, lines: 0 });
        expect(await observe(gym, [], gym[user])).toEqual(reference);
        const unknown = await observe(empty, [randomUUID()], empty[user]);
        expect(unknown).toEqual(reference);
        expect(await observe(gym, [hidden.id], gym[user])).toEqual(reference);
      }
      const warning = (await save(gym, newcomer).expect(200)).body as Warning;
      expect(warning.possibleDuplicates).toMatchObject([{ id: hidden.id, siteId: gym.otherSite, siteName: 'Rabat' }]);
    });

    it('never tells anything about another gym and refuses a person without the right or the site', async () => {
      const [gym, other] = [await createGym(admin), await createGym(admin)];
      const existing = await add(gym, { firstName: 'Anas', lastName: 'Berrada', phone: PHONE });
      const before = await state(gym);
      for (const options of [
        { user: other.owner }, { user: gym.reader }, { user: gym.manager, site: gym.otherSite },
        { user: gym.desk, site: gym.otherSite }, { user: gym.owner, site: other.site },
      ]) {
        await save(gym, newcomer, options).expect(403).expect(forbiddenBody);
        await save(gym, newcomer, { ...options, confirmed: [existing.id] }).expect(403).expect(forbiddenBody);
      }
      expect(await state(gym)).toEqual(before);
      await save(other, newcomer, { confirmed: [existing.id] }).expect(201);
      expect(await lines(other)).toHaveLength(0);
    });

    it('creates nothing when the history line cannot be saved', async () => {
      const gym = await createGym(admin);
      const existing = await add(gym, { firstName: 'Karim', lastName: 'Tazi', phone: PHONE });
      const before = await state(gym);
      const key = randomUUID();
      const confirmed = [existing.id];
      await admin.unsafe(`CREATE FUNCTION private.reject_duplicate_line() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'synthetic history failure'; END $$;
        CREATE TRIGGER reject_duplicate_line BEFORE INSERT ON private.audit_events
        FOR EACH ROW WHEN (NEW.event_type = 'member.duplicate_confirmed') EXECUTE FUNCTION private.reject_duplicate_line()`);
      try {
        await save(gym, newcomer, { key, confirmed }).expect(500);
      } finally {
        await admin.unsafe(`DROP TRIGGER reject_duplicate_line ON private.audit_events;
          DROP FUNCTION private.reject_duplicate_line()`);
      }
      expect(await state(gym)).toEqual(before);
      await save(gym, newcomer, { key, confirmed }).expect(201);
      expect(await lines(gym)).toHaveLength(1);
    });

    it('behaves as before for a client that does not send the new field', async () => {
      const gym = await createGym(admin);
      await add(gym, { firstName: 'Anas', lastName: 'Berrada', phone: PHONE });
      const answer = await save(gym, newcomer, { confirmed: null, key: paid ? randomUUID() : null }).expect(201);
      expect(Object.keys(answer.body).sort()).toEqual(paid ? ['member', 'membership', 'periodId', 'receipt'] : MEMBER_KEYS);
      expect(Object.keys(memberOf(answer.body)).sort()).toEqual(MEMBER_KEYS);
      expect(await state(gym)).toMatchObject({ members: 2, requests: paid ? 2 : 0, events: paid ? 2 : 0 });
      expect(await lines(gym)).toHaveLength(0);
    });

    it('refuses invalid confirmed ids', async () => {
      const gym = await createGym(admin);
      const repeated = randomUUID();
      const before = await state(gym);
      for (const confirmed of [['x'], [repeated, repeated.toUpperCase()], Array.from({ length: 6 }, () => randomUUID())]) {
        expect((await save(gym, newcomer, { confirmed }).expect(400)).body.code).toBe('VALIDATION_ERROR');
      }
      expect((await save(gym, newcomer, { key: 'short' }).expect(400)).body.code).toBe('VALIDATION_ERROR');
      expect(await state(gym)).toEqual(before);
    });

    it('adds only the agreed statements', async () => {
      const gym = await createGym(admin);
      const statements = async (person: Person, options: SaveOptions = {}) =>
        (await countStatements(() => save(gym, person, options).expect(({ status }) => {
          if (status !== 200 && status !== 201) throw new Error(`Unexpected status ${status}`);
        }))).statements;
      const existing = await add(gym, { firstName: 'Karim', lastName: 'Tazi', phone: PHONE });
      const before = await statements({ firstName: 'Avant', lastName: 'Un' }, { confirmed: null, key: paid ? randomUUID() : null });
      const added = paid ? 0 : 2;
      expect(await statements({ firstName: 'Sans', lastName: 'Doublon' })).toBe(before + added);
      expect(await statements(newcomer, { confirmed: [existing.id] })).toBe(before + added + 1);
      expect(await statements(newcomer)).toBe(paid ? 4 : 5);
    });
  });

  it('shows the end date only to a person who may read memberships', async () => {
    const gym = await createGym(admin);
    const existing = await add(gym, { firstName: 'Karim', lastName: 'Tazi', phone: PHONE });
    await admin`INSERT INTO app.memberships(organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status) VALUES
      (${gym.org},${gym.site},${existing.id},${gym.plan},'2026-09-01','2026-09-30','expired'),
      (${gym.org},${gym.site},${existing.id},${gym.plan},'2026-10-01','2026-10-31','active'),
      (${gym.org},${gym.site},${existing.id},${gym.plan},'2027-01-01','2027-01-31','cancelled')`;
    for (const save of [simple, withPayment]) {
      for (const user of [gym.owner, gym.manager, gym.desk]) {
        const { possibleDuplicates } = (await save(gym, newcomer, { user }).expect(200)).body as Warning;
        expect(possibleDuplicates).toMatchObject([{ id: existing.id, membershipEndDate: '2026-10-31' }]);
      }
    }
    const { possibleDuplicates } = (await simple(gym, newcomer, { user: gym.limited }).expect(200)).body as Warning;
    expect(possibleDuplicates).toEqual([{
      id: existing.id, memberCode: existing.code, fullName: 'Karim Tazi', firstName: 'Karim', lastName: 'Tazi',
      siteId: gym.site, siteName: 'Casa', samePhone: true, sameName: false, archived: false,
    }]);
    await withPayment(gym, newcomer, { user: gym.limited }).expect(403).expect(forbiddenBody);
  });

  it('warns before the cash code is read and counts a wrong code only after the confirmation', async () => {
    const gym = await createGym(admin);
    await requirePin(gym);
    const existing = await add(gym, { firstName: 'Karim', lastName: 'Tazi', phone: PHONE });
    const before = await state(gym);
    const key = randomUUID();
    for (const pin of ['9999', '4321', undefined]) {
      const warning = (await withPayment(gym, newcomer, { key, pin }).expect(200)).body as Warning;
      expect(warning.possibleDuplicates.map(({ id }) => id)).toEqual([existing.id]);
    }
    expect(await state(gym)).toEqual(before);

    const confirmed = [existing.id];
    expect((await withPayment(gym, newcomer, { key, confirmed, pin: '9999' }).expect(403)).body.code).toBe('CASH_CODE_INVALID');
    expect(await state(gym)).toEqual({ ...before, pinFailures: 1 });
    await withPayment(gym, newcomer, { key, confirmed, pin: '4321' }).expect(201);
    expect(await state(gym)).toMatchObject({ members: 2, payments: 1, pinFailures: 0 });
    expect(await lines(gym)).toHaveLength(1);
  });

  it('keeps the simple save without a key when only the new field is sent', async () => {
    const gym = await createGym(admin);
    await simple(gym, newcomer, { key: null }).expect(201);
    expect(await state(gym)).toMatchObject({ members: 1, requests: 0, events: 0 });
    await simple(gym, newcomer, { key: null }).expect(200);
  });

  it('matches the same phone, name, accent, Arabic and short-name cases as the import draft check', async () => {
    const drafts = new MemberImportDraftsService(new CredentialGateService(harness.database));
    const importMatches = async (gym: Gym, fullName: string, phone: string) => {
      const csv = Buffer.from(
        '"Nom complet";"Téléphone";"Email";"Formule";"Date de fin"\r\n'
        + `"${fullName.replaceAll('"', '""')}";"${phone}";"";"";""\r\n`,
        'utf8',
      );
      const request = {
        headers: { 'content-type': 'text/csv', 'x-import-filename': 'membres.csv' },
        async *[Symbol.asyncIterator]() {
          yield csv;
        },
      };
      const created = await drafts.createDraft(
        { id: gym.owner }, gym.org, gym.site, undefined, undefined, request,
      );
      const detail = await drafts.getDraft({ id: gym.owner }, gym.org, created.id, undefined, '1', '100');
      return detail.rows.items[0]!.duplicateMatches
        .filter((match) => match.kind === 'member')
        .map(({ id, samePhone, sameName, archived }) => ({ id, samePhone, sameName, archived }))
        .sort((left, right) => left.id.localeCompare(right.id));
    };
    const registrationMatches = async (gym: Gym, person: Person) => {
      const answer = await simple(gym, person);
      if (answer.status === 200) {
        return (answer.body as Warning).possibleDuplicates
          .map(({ id, samePhone, sameName, archived }) => ({ id, samePhone, sameName, archived }))
          .sort((left, right) => left.id.localeCompare(right.id));
      }
      expect(answer.status).toBe(201);
      return [];
    };
    const cases: Array<{
      label: string;
      existing: { firstName: string; lastName: string; phone?: string | null };
      archived?: boolean;
      candidate: Person;
      fullName: string;
      phone: string;
    }> = [
      {
        label: 'same phone',
        existing: { firstName: 'Karim', lastName: 'Tazi', phone: PHONE },
        candidate: { firstName: 'Anas', lastName: 'Berrada', phone: '06 12 34 56 78' },
        fullName: 'Anas Berrada',
        phone: '06 12 34 56 78',
      },
      {
        label: 'accented close name',
        existing: { firstName: 'Amina', lastName: 'El Amrani' },
        candidate: { firstName: 'Amîna', lastName: 'El Amrani' },
        fullName: 'Amîna El Amrani',
        phone: '',
      },
      {
        label: 'Arabic close name',
        existing: { firstName: 'أمينة', lastName: 'العلوي' },
        candidate: { firstName: 'أمينة', lastName: 'العلوي' },
        fullName: 'أمينة العلوي',
        phone: '',
      },
      {
        label: 'short names',
        existing: { firstName: '-', lastName: '-' },
        candidate: { firstName: '-', lastName: '-' },
        fullName: '-',
        phone: '',
      },
      {
        label: 'archived member',
        existing: { firstName: 'Karim', lastName: 'Tazi', phone: PHONE },
        archived: true,
        candidate: { firstName: 'Anas', lastName: 'Berrada', phone: '06 12 34 56 78' },
        fullName: 'Anas Berrada',
        phone: '06 12 34 56 78',
      },
    ];
    for (const item of cases) {
      const gym = await createGym(admin);
      const member = await add(gym, item.existing);
      if (item.archived) {
        await admin`UPDATE app.customers SET archived_at = now() WHERE id = ${member.id}`;
      }
      const imported = await importMatches(gym, item.fullName, item.phone);
      const registered = await registrationMatches(gym, item.candidate);
      expect(registered, `${item.label} registration`).toEqual(imported);
      if (item.label === 'short names') {
        expect(imported, 'short names match nothing').toEqual([]);
      } else {
        expect(imported, `${item.label} match`).toHaveLength(1);
        expect(imported[0]!.id, `${item.label} member`).toBe(member.id);
        expect(imported[0]!.archived, `${item.label} archived`).toBe(Boolean(item.archived));
        expect(imported[0]!.samePhone, `${item.label} same phone`).toBe(item.label.includes('phone') || item.archived === true);
        expect(imported[0]!.sameName, `${item.label} same name`).toBe(item.label.includes('name'));
      }
    }
  });
});
