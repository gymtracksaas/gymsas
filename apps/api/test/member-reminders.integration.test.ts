import type { INestApplication } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rbacRolloutFromList } from '../src/authorization/rbac-rollout.js';
import type { DatabaseService } from '../src/database/database.service.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import { expectDatabaseCode, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { buildRbacTestApp, forbiddenBody, inactiveBody, memberApi, notFoundBody } from './support/member-rbac-support.js';

const PHONE = '+212612345678';
const FIRST_DUE = '2026-09-01';
const SECOND_DUE = '2026-10-01';
const END_DATE = '2026-10-31';
const DESK = ['members.read', 'memberships.read', 'periods.read'];

type SiteName = 'casa' | 'rabat';
type StaffMember = { role: 'manager' | readonly string[]; site: SiteName; name: string | null };

const STAFF = {
  hamza: { role: 'manager', site: 'casa', name: 'Hamza' },
  fatima: { role: DESK, site: 'casa', name: '  Fatima  ' },
  unnamed: { role: DESK, site: 'casa', name: null },
  withoutPeriods: { role: ['members.read', 'memberships.read'], site: 'casa', name: 'Omar' },
  membersOnly: { role: ['members.read'], site: 'casa', name: 'Sara' },
  membershipsOnly: { role: ['memberships.read', 'periods.read'], site: 'casa', name: 'Ali' },
  rabatDesk: { role: DESK, site: 'rabat', name: 'Rania' },
} as const satisfies Record<string, StaffMember>;

type Body = { kind: string; language: string; periodId: string | null };

describe('confirmed member reminders on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: CustomerPostgresHarness['admin'];
  let database: DatabaseService;
  let app: INestApplication;
  let secondApp: INestApplication;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 2 });
    admin = harness.admin;
    database = harness.runtimeDatabases[0];
    const rollout = rbacRolloutFromList('*');
    const verifyJwt = async (token: string) => ({ id: token });
    app = await buildRbacTestApp({ database, rollout, verifyJwt });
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

  const createGym = async () => {
    const [org, owner, plan] = [randomUUID(), randomUUID(), randomUUID()];
    const sites = { casa: randomUUID(), rabat: randomUUID() };
    await admin`INSERT INTO auth.users(id) VALUES (${owner})`;
    await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${org},'Reminder gym',${`reminder-${org}`},'active')`;
    await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${sites.casa},${org},'Casa'),(${sites.rabat},${org},'Rabat')`;
    await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES (${plan},${org},'Mensuel',1,250)`;
    await admin`INSERT INTO app.staff_memberships(organization_id,auth_user_id,role,display_name,contact_email)
      VALUES (${org},${owner},'owner','Nadia','nadia@example.test')`;
    const people: Record<string, string> = {};
    for (const [name, member] of Object.entries<StaffMember>(STAFF)) {
      const [person, membership, role] = [randomUUID(), randomUUID(), randomUUID()];
      people[name] = person;
      const custom = member.role !== 'manager';
      await admin`INSERT INTO auth.users(id) VALUES (${person})`;
      if (member.role !== 'manager') {
        await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${org},${name},1)`;
        for (const permission of member.role) {
          await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${role},${permission})`;
        }
      }
      await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,custom_role_id,display_name,contact_email)
        VALUES (${membership},${org},${person},${custom ? null : 'manager'},${custom ? role : null},${member.name},${`${name}@example.test`})`;
      await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
        VALUES (${org},${membership},${sites[member.site]})`;
    }
    return { org, owner, plan, sites, staff: people as Record<keyof typeof STAFF, string> };
  };
  type Gym = Awaited<ReturnType<typeof createGym>>;

  const createMember = async (gym: Gym, site: SiteName = 'casa') => {
    const [memberId, membershipId, firstPeriod, secondPeriod] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone)
      VALUES (${memberId},${gym.org},${gym.sites[site]},'Youssef','Alaoui',${PHONE})`;
    await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES (${membershipId},${gym.org},${gym.sites[site]},${memberId},${gym.plan},${FIRST_DUE},${END_DATE})`;
    await admin`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      VALUES
        (${firstPeriod},${gym.org},${gym.sites[site]},${memberId},${membershipId},${FIRST_DUE},${SECOND_DUE},${FIRST_DUE},25000),
        (${secondPeriod},${gym.org},${gym.sites[site]},${memberId},${membershipId},${SECOND_DUE},'2026-11-01',${SECOND_DUE},25000)`;
    return { memberId, membershipId, firstPeriod, secondPeriod };
  };

  const as = (gym: Gym, user: string, target = app) => memberApi(target, user, gym.org);
  const overdue = (periodId: string): Body => ({ kind: 'overdue', language: 'fr', periodId });
  const expired: Body = { kind: 'expired', language: 'darija', periodId: null };

  const confirm = (gym: Gym, user: string, membershipId: string, body: object, key: string = randomUUID(), target = app) =>
    as(gym, user, target).post(`/membership-deadlines/${membershipId}/reminders`).set('Idempotency-Key', key).send(body);
  const last = (gym: Gym, user: string, memberId: string, kind = 'overdue') =>
    as(gym, user).get(`/members/${memberId}/last-reminder?kind=${kind}`);
  const profile = (gym: Gym, user: string, memberId: string) => as(gym, user).get(`/members/${memberId}?include=reminders`);

  const move = (gym: Gym, memberId: string) => as(gym, gym.owner).post(`/members/${memberId}/site`)
    .set('Idempotency-Key', randomUUID()).send({ fromSiteId: gym.sites.casa, toSiteId: gym.sites.rabat }).expect(200);

  const age = (reminderId: string, hours: number) => admin.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`;
    await tx`UPDATE app.member_reminders SET sent_at = now() - make_interval(hours => ${hours}::int) WHERE id = ${reminderId}`;
  });

  const written = async (gym: Gym) => {
    const [counts] = await admin<{ reminders: number; events: number; requests: number }[]>`SELECT
      (SELECT count(*)::int FROM app.member_reminders WHERE organization_id = ${gym.org}) AS reminders,
      (SELECT count(*)::int FROM private.audit_events WHERE organization_id = ${gym.org}) AS events,
      (SELECT count(*)::int FROM private.idempotency_requests WHERE organization_id = ${gym.org}) AS requests`;
    return { ...counts };
  };
  const nothing = { reminders: 0, events: 0, requests: 0 };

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

  it('saves the person, time, kind and member, and never a phone or an email', async () => {
    const gym = await createGym();
    const member = await createMember(gym);
    const before = Date.now();
    const { body, headers } = await confirm(gym, gym.staff.hamza, member.membershipId, overdue(member.firstPeriod)).expect(201);

    expect(body).toEqual({
      id: expect.any(String), kind: 'overdue', language: 'fr', subjectDate: FIRST_DUE, sentAt: expect.any(String), sentByName: 'Hamza',
    });
    expect(headers['cache-control']).toBe('private, no-store');
    expect(new Date(body.sentAt).toISOString()).toBe(body.sentAt);
    expect(Math.abs(new Date(body.sentAt).getTime() - before)).toBeLessThan(60_000);
    const [row] = await admin`SELECT organization_id, customer_id, membership_id, period_id, sent_by_auth_user_id
      FROM app.member_reminders WHERE id = ${body.id}`;
    expect(row).toEqual({
      organization_id: gym.org, customer_id: member.memberId, membership_id: member.membershipId,
      period_id: member.firstPeriod, sent_by_auth_user_id: gym.staff.hamza,
    });
    const [stored] = await admin<{ text: string }[]>`SELECT concat(
      (SELECT string_agg(to_jsonb(r)::text, '') FROM app.member_reminders r WHERE r.organization_id = ${gym.org}),
      (SELECT string_agg(to_jsonb(e)::text, '') FROM private.audit_events e WHERE e.organization_id = ${gym.org})) AS text`;
    for (const secret of [PHONE, 'example.test']) expect(stored.text).not.toContain(secret);
    expect(await written(gym)).toEqual({ reminders: 1, events: 1, requests: 1 });
  });

  it('uses the end date for a membership reminder and copies only a real name', async () => {
    const gym = await createGym();
    const { membershipId, firstPeriod } = await createMember(gym);
    const sent = async (user: string, body: Body) => (await confirm(gym, user, membershipId, body).expect(201)).body;
    expect(await sent(gym.owner, expired)).toMatchObject({ kind: 'expired', language: 'darija', subjectDate: END_DATE, sentByName: 'Nadia' });
    expect(await sent(gym.staff.fatima, { ...expired, kind: 'expiring' })).toMatchObject({ subjectDate: END_DATE, sentByName: 'Fatima' });
    expect(await sent(gym.staff.unnamed, expired)).toMatchObject({ sentByName: null });

    const unknownPeriod = await sent(gym.staff.withoutPeriods, { ...expired, periodId: firstPeriod });
    const knownPeriod = await sent(gym.staff.fatima, { ...expired, periodId: firstPeriod });
    const stored = await admin<{ id: string; period: string | null }[]>`SELECT id, period_id AS period
      FROM app.member_reminders WHERE organization_id = ${gym.org}`;
    const periodOf = (id: string) => stored.find((row) => row.id === id)?.period;
    expect([periodOf(unknownPeriod.id), periodOf(knownPeriod.id)]).toEqual([null, firstPeriod]);
  });

  it('saves one line for a repeated request, also at the same moment', async () => {
    const gym = await createGym();
    const { membershipId, firstPeriod, secondPeriod } = await createMember(gym);
    const key = randomUUID();
    const twice = await Promise.all([app, secondApp].map(async (target) =>
      confirm(gym, gym.staff.hamza, membershipId, overdue(firstPeriod), key, target)));
    expect(twice.map(({ status }) => status)).toEqual([201, 201]);
    expect(twice[1].body).toEqual(twice[0].body);
    expect((await confirm(gym, gym.staff.hamza, membershipId, overdue(firstPeriod), key).expect(201)).body).toEqual(twice[0].body);
    const other = await confirm(gym, gym.staff.hamza, membershipId, overdue(secondPeriod), key).expect(409);
    expect(other.body.code).toBe('BUSINESS_CONFLICT');
    expect(await written(gym)).toEqual({ reminders: 1, events: 1, requests: 1 });
  });

  it('warns a colleague after 23 hours, and not after 25 hours or for another kind', async () => {
    const gym = await createGym();
    const { memberId, membershipId, firstPeriod } = await createMember(gym);
    expect((await last(gym, gym.staff.fatima, memberId).expect(200)).body).toEqual({ lastReminder: null });
    const { body } = await confirm(gym, gym.staff.hamza, membershipId, overdue(firstPeriod)).expect(201);

    await age(body.id, 23);
    for (const user of [gym.staff.hamza, gym.staff.fatima, gym.owner]) {
      expect((await last(gym, user, memberId).expect(200)).body.lastReminder)
        .toMatchObject({ id: body.id, sentByName: 'Hamza', subjectDate: FIRST_DUE });
    }
    expect((await last(gym, gym.staff.fatima, memberId, 'expired').expect(200)).body).toEqual({ lastReminder: null });
    await age(body.id, 25);
    expect((await last(gym, gym.staff.fatima, memberId).expect(200)).body).toEqual({ lastReminder: null });
    expect((await profile(gym, gym.staff.fatima, memberId).expect(200)).body.reminders).toMatchObject([{ id: body.id }]);
  });

  it('names the first unpaid period, then the newest reminder, without blocking the second', async () => {
    const gym = await createGym();
    const { memberId, membershipId, firstPeriod, secondPeriod } = await createMember(gym);
    const first = (await confirm(gym, gym.staff.hamza, membershipId, overdue(firstPeriod)).expect(201)).body;
    await age(first.id, 1);
    expect((await last(gym, gym.staff.fatima, memberId).expect(200)).body.lastReminder.subjectDate).toBe(FIRST_DUE);
    await confirm(gym, gym.staff.fatima, membershipId, overdue(secondPeriod)).expect(201);
    expect((await last(gym, gym.staff.hamza, memberId).expect(200)).body.lastReminder)
      .toMatchObject({ subjectDate: SECOND_DUE, sentByName: 'Fatima' });
  });

  it('follows a moved member to the new site and leaves the old one', async () => {
    const gym = await createGym();
    const { memberId, membershipId, firstPeriod } = await createMember(gym);
    const key = randomUUID();
    const { body } = await confirm(gym, gym.staff.fatima, membershipId, overdue(firstPeriod), key).expect(201);
    await last(gym, gym.staff.rabatDesk, memberId).expect(404).expect(notFoundBody);
    await move(gym, memberId);
    const before = await written(gym);

    expect((await last(gym, gym.staff.rabatDesk, memberId).expect(200)).body).toEqual({ lastReminder: body });
    expect((await profile(gym, gym.staff.rabatDesk, memberId).expect(200)).body.reminders).toEqual([body]);
    for (const user of [gym.staff.fatima, gym.staff.hamza]) {
      await last(gym, user, memberId).expect(404).expect(notFoundBody);
      await profile(gym, user, memberId).expect(404).expect(notFoundBody);
      await confirm(gym, user, membershipId, overdue(firstPeriod)).expect(404).expect(notFoundBody);
    }
    await confirm(gym, gym.staff.fatima, membershipId, overdue(firstPeriod), key).expect(404).expect(notFoundBody);
    expect(await written(gym)).toEqual(before);
    await confirm(gym, gym.staff.rabatDesk, membershipId, overdue(firstPeriod)).expect(201);
  });

  it('keeps the lines of an inactive member', async () => {
    const gym = await createGym();
    const { memberId, membershipId } = await createMember(gym);
    const { body } = await confirm(gym, gym.staff.hamza, membershipId, expired).expect(201);
    await as(gym, gym.owner).patch(`/members/${memberId}`).send({ status: 'inactive' }).expect(200);
    expect((await profile(gym, gym.staff.hamza, memberId).expect(200)).body).toMatchObject({ status: 'inactive', reminders: [body] });
    expect((await last(gym, gym.staff.hamza, memberId, 'expired').expect(200)).body).toEqual({ lastReminder: body });
  });

  it('refuses everybody without the right, the site or the gym, and writes nothing', async () => {
    const [gym, neighbour] = [await createGym(), await createGym()];
    const member = await createMember(gym);
    const [sibling, stranger] = [await createMember(gym), await createMember(neighbour)];
    const { memberId, membershipId, firstPeriod } = member;

    const denied: [string, Body][] = [
      [gym.staff.membersOnly, expired], [gym.staff.membershipsOnly, expired],
      [gym.staff.withoutPeriods, overdue(firstPeriod)], [neighbour.owner, expired],
    ];
    for (const [user, body] of denied) {
      await confirm(gym, user, membershipId, body).expect(403).expect(forbiddenBody);
      await last(gym, user, memberId, body.kind).expect(403).expect(forbiddenBody);
    }
    const hidden: [Gym, string, string, Body][] = [
      [gym, gym.staff.rabatDesk, membershipId, expired], [neighbour, neighbour.owner, membershipId, expired],
      [gym, gym.owner, randomUUID(), expired], [gym, gym.owner, membershipId, overdue(randomUUID())],
      [gym, gym.owner, membershipId, overdue(sibling.firstPeriod)], [gym, gym.owner, membershipId, overdue(stranger.firstPeriod)],
      [gym, gym.staff.fatima, membershipId, { ...expired, periodId: sibling.firstPeriod }],
    ];
    for (const [target, user, id, body] of hidden) {
      await confirm(target, user, id, body).expect(404).expect(notFoundBody);
    }
    await last(neighbour, neighbour.owner, memberId).expect(404).expect(notFoundBody);
    await last(gym, gym.owner, randomUUID()).expect(404).expect(notFoundBody);

    await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE auth_user_id = ${gym.staff.fatima}`;
    await confirm(gym, gym.staff.fatima, membershipId, expired).expect(403).expect(forbiddenBody);
    await last(gym, gym.staff.fatima, memberId).expect(403).expect(forbiddenBody);
    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    for (const user of [gym.owner, gym.staff.hamza, gym.staff.withoutPeriods]) {
      await confirm(gym, user, membershipId, expired).expect(409).expect(inactiveBody);
    }
    expect(await written(gym)).toEqual(nothing);
    expect(await written(neighbour)).toEqual(nothing);
  });

  it('refuses an invalid request before any write', async () => {
    const gym = await createGym();
    const { memberId, membershipId, firstPeriod } = await createMember(gym);
    for (const body of [{}, { ...expired, phone: PHONE }, { ...expired, message: 'Bonjour' }, overdue(''), { ...overdue(firstPeriod), periodId: null }]) {
      await confirm(gym, gym.owner, membershipId, body).expect(400);
    }
    await as(gym, gym.owner).post(`/membership-deadlines/${membershipId}/reminders`).send(expired).expect(400);
    for (const query of ['', '?kind=receipt', '?kind=expired&kind=expired', '?kind=expired&phone=1']) {
      await as(gym, gym.owner).get(`/members/${memberId}/last-reminder${query}`).expect(400);
    }
    for (const query of ['?include=', '?include=relations', '?include=reminders&include=reminders']) {
      await as(gym, gym.owner).get(`/members/${memberId}${query}`).expect(400);
    }
    expect(await written(gym)).toEqual(nothing);
  });

  it('protects the lines when SQL runs directly as the runtime role', async () => {
    const gym = await createGym();
    const member = await createMember(gym);
    const sibling = await createMember(gym);
    const direct = (statement: SQL, user = gym.staff.hamza) => database.withIdentityWrite(user, (tx) => tx.execute(statement));
    const insert = (changes: { sender?: string; memberId?: string; membershipId?: string; periodId?: string } = {}) => {
      const { sender = gym.staff.hamza, memberId = member.memberId, membershipId = member.membershipId, periodId = member.firstPeriod } = changes;
      return sql`INSERT INTO app.member_reminders
        (organization_id, customer_id, membership_id, period_id, kind, language, subject_date, sent_by_auth_user_id)
        VALUES (${gym.org}::uuid, ${memberId}::uuid, ${membershipId}::uuid, ${periodId}::uuid, 'overdue', 'fr', ${FIRST_DUE}::date, ${sender}::uuid)`;
    };
    const refused = async (statement: SQL, user?: string) => {
      const error: unknown = await direct(statement, user).then(() => undefined, (reason: unknown) => reason);
      expectDatabaseCode(error, '42501');
    };

    await direct(insert());
    await refused(insert({ sender: gym.staff.fatima }));
    await refused(insert({ sender: gym.staff.rabatDesk }), gym.staff.rabatDesk);
    await refused(insert({ memberId: sibling.memberId }));
    await refused(insert({ membershipId: sibling.membershipId }));
    await refused(insert({ periodId: sibling.firstPeriod }));
    await refused(sql`INSERT INTO app.member_reminders (sent_at) VALUES (now())`);
    await refused(sql`INSERT INTO app.member_reminders (id) VALUES (gen_random_uuid())`);
    await refused(sql`SELECT sent_by_auth_user_id FROM app.member_reminders`);
    await refused(sql`UPDATE app.member_reminders SET language = 'en'`);
    await refused(sql`DELETE FROM app.member_reminders`);
    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    await refused(insert());
    expect((await written(gym)).reminders).toBe(1);

    await expect(admin`UPDATE app.member_reminders SET sent_at = now() WHERE organization_id = ${gym.org}`).rejects.toThrow('append-only');
    await expect(admin`DELETE FROM app.member_reminders WHERE organization_id = ${gym.org}`).rejects.toThrow('append-only');
    const visible = (user: string) => database.withIdentity(user, (tx) => tx.execute(sql`SELECT id FROM app.member_reminders`));
    expect(await visible(gym.staff.fatima)).toHaveLength(1);
    expect(await visible(gym.staff.rabatDesk)).toHaveLength(0);
    expect(await visible((await createGym()).owner)).toHaveLength(0);
  });

  it('leaves the plain member answer unchanged and adds the last five only when asked', async () => {
    const gym = await createGym();
    const { memberId, membershipId, firstPeriod } = await createMember(gym);
    const plain = async (user: string) => (await as(gym, user).get(`/members/${memberId}`).expect(200)).text;
    const before = await plain(gym.owner);
    expect(Object.keys(JSON.parse(before))).toEqual([
      'id', 'organizationId', 'siteId', 'memberNumber', 'memberCode', 'fullName', 'firstName', 'lastName', 'phone', 'email', 'status',
      'photoVersion', 'archivedAt', 'createdAt', 'updatedAt',
    ]);
    expect((await profile(gym, gym.owner, memberId).expect(200)).body).toEqual({ ...JSON.parse(before), reminders: [] });

    const ids: string[] = [];
    for (const [index, body] of [expired, overdue(firstPeriod), expired, expired, expired, expired].entries()) {
      const saved = await confirm(gym, gym.staff.hamza, membershipId, body).expect(201);
      await age(saved.body.id, 100 - index);
      ids.unshift(saved.body.id);
    }
    expect(await plain(gym.owner)).toBe(before);
    const shown = async (user: string) => {
      const { reminders, ...member } = (await profile(gym, user, memberId).expect(200)).body;
      expect(member).toEqual(JSON.parse(before));
      return reminders === null ? null : (reminders as { id: string }[]).map(({ id }) => id);
    };
    const [fifth, sixth] = [ids[4], ids[5]];
    expect(await shown(gym.staff.fatima)).toEqual(ids.slice(0, 5));
    expect(await shown(gym.staff.withoutPeriods)).toEqual([...ids.slice(0, 5).filter((id) => id !== fifth), sixth]);
    expect(await shown(gym.staff.membersOnly)).toBeNull();
  });

  it('stays within the agreed statements', async () => {
    const gym = await createGym();
    const { memberId, membershipId, firstPeriod } = await createMember(gym);
    const user = gym.staff.fatima;
    const key = randomUUID();
    const send = () => confirm(gym, user, membershipId, overdue(firstPeriod), key).expect(201);
    expect(await countStatements(async () => send())).toBe(6);
    expect(await countStatements(async () => send())).toBe(5);
    const plain = await countStatements(async () => as(gym, user).get(`/members/${memberId}`).expect(200));
    expect(plain).toBe(3);
    expect(await countStatements(async () => profile(gym, user, memberId).expect(200))).toBe(plain + 1);
    expect(await countStatements(async () => last(gym, user, memberId).expect(200))).toBe(plain);
  });
});
