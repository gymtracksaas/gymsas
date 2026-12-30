import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import type { MemberQuery } from '../src/customer-domain/contracts/requests.js';
import type { DatabaseService } from '../src/database/database.service.js';
import { MembersReadService } from '../src/members/members-read.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { applyCustomerMigrations } from './support/isolated-customer-db.js';
import { memberSearchNames, seedSearchMembers } from './support/member-search-names.js';

const SEARCH_VERSION = '20261228014000';
const PREVIOUS_VERSION = '20261228005500';
const ACCESS_DENIED = 'Access denied';

type Admin = CustomerPostgresHarness['admin'];

async function createGym(admin: Admin) {
  const gym = { org: randomUUID(), owner: randomUUID(), manager: randomUUID(), site: randomUUID(), otherSite: randomUUID() };
  const managerMembership = randomUUID();
  await admin`INSERT INTO auth.users(id) VALUES (${gym.owner}), (${gym.manager})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${gym.org},'Search gym',${`search-${gym.org}`},'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${gym.site},${gym.org},'Casa'),(${gym.otherSite},${gym.org},'Rabat')`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role) VALUES
    (${randomUUID()},${gym.org},${gym.owner},'owner'),(${managerMembership},${gym.org},${gym.manager},'manager')`;
  await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
    VALUES (${gym.org},${managerMembership},${gym.site})`;
  return gym;
}

type Gym = Awaited<ReturnType<typeof createGym>>;

describe('member search on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let admin: Admin;
  let reads: MembersReadService;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template' });
    admin = harness.admin;
    reads = new MembersReadService(harness.database);
  });

  afterAll(async () => {
    await harness?.close();
  });

  const add = async (
    gym: Gym,
    firstName: string,
    lastName: string,
    { minute = 0, phone = null, site = gym.site }: { minute?: number; phone?: string | null; site?: string } = {},
  ) => {
    const memberId = randomUUID();
    await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone,created_at)
      VALUES (${memberId},${gym.org},${site},${firstName},${lastName},${phone},
        '2026-10-01T10:00:00Z'::timestamptz + ${minute}::int * interval '1 minute')`;
    return memberId;
  };
  const list = (gym: Gym, query: Partial<MemberQuery>, user = gym.owner, service = reads) =>
    service.listForRequest({ id: user }, () => ({ organizationId: gym.org, query: { limit: 100, offset: 0, ...query } }));
  const find = async (gym: Gym, q: string, user = gym.owner) => (await list(gym, { q }, user)).items.map(({ id }) => id);
  const panel = async (gym: Gym, q: string, user = gym.owner, service = reads) =>
    (await list(gym, { q, include: 'search' }, user, service)).items;

  describe('the 30 reviewed names', () => {
    let gym: Gym;
    const memberIds = new Map<string, string>();

    beforeAll(async () => {
      gym = await createGym(admin);
      for (const { firstName, lastName } of memberSearchNames) {
        memberIds.set(`${firstName}|${lastName}`, await add(gym, firstName, lastName));
      }
    });

    it.each(memberSearchNames)('finds $firstName $lastName', async ({ firstName, lastName, exact, variant, absent }) => {
      expect(memberIds.size).toBe(30);
      const memberId = memberIds.get(`${firstName}|${lastName}`);
      const expected = Object.fromEntries([
        ...exact.map((term) => [term, 'exact']),
        ...variant.map((term) => [term, 'variant']),
        ...absent.map((term) => [term, 'absent']),
      ]);
      const forms = await harness.database.withIdentity(gym.owner, (tx) =>
        tx.execute<{ term: string; result: string }>(sql`
          SELECT typed.term, CASE
            WHEN strpos(member.search_words, chr(10) || private.search_words(typed.term)) > 0 THEN 'exact'
            WHEN strpos(member.search_key, chr(10) || private.search_key(private.search_words(typed.term))) > 0 THEN 'variant'
            ELSE 'absent' END AS result
          FROM app.customers AS member
          CROSS JOIN jsonb_array_elements_text(${JSON.stringify(Object.keys(expected))}::jsonb) AS typed(term)
          WHERE member.id = ${memberId}`));
      expect(Object.fromEntries(forms.map(({ term, result }) => [term, result]))).toEqual(expected);

      for (const term of [...exact, ...variant]) expect(await find(gym, term), term).toContain(memberId);
      for (const term of absent) expect(await find(gym, term), term).not.toContain(memberId);
      const page = await list(gym, { q: exact[0] });
      expect(page.items.find(({ id }) => id === memberId)).toMatchObject({ firstName, lastName });
    });
  });

  it('lists exact matches before variants, even when the variant is newer', async () => {
    const gym = await createGym(admin);
    const olderExact = await add(gym, 'Mohamed', 'Tazi', { minute: 1 });
    const olderVariant = await add(gym, 'Mohammed', 'Alami', { minute: 2 });
    const newerExact = await add(gym, 'Sara', 'Mohamed', { minute: 3 });
    const newerVariant = await add(gym, 'Mouhamed', 'Naciri', { minute: 4 });
    await add(gym, 'Ahmed', 'Tazi', { minute: 5 });

    expect(await find(gym, 'Mohamed')).toEqual([newerExact, olderExact, newerVariant, olderVariant]);
    expect(await find(gym, 'Mohammed')).toEqual([olderVariant, newerVariant, newerExact, olderExact]);
  });

  it('pages across exact matches and variants without a gap or a repeat', async () => {
    const gym = await createGym(admin);
    const firstNames = ['Mohamed', 'Mohammed', 'Mohammed', 'Mohamed', 'Mouhamed', 'Mohamed', 'Mohammad'];
    const ids: string[] = [];
    for (const [index, firstName] of firstNames.entries()) {
      ids.push(await add(gym, firstName, 'Tazi', { minute: Math.floor(index / 3) }));
    }
    const stranger = await add(gym, 'Ahmed', 'Tazi');
    const all = await find(gym, 'Mohamed');
    expect(all).toHaveLength(7);
    expect(new Set(all.slice(0, 3))).toEqual(new Set([ids[0], ids[3], ids[5]]));
    expect(new Set(all)).toEqual(new Set(ids));

    for (const limit of [2, 3]) {
      for (const byAnchor of [true, false]) {
        const walked: string[] = [];
        const more: boolean[] = [];
        for (let offset = 0; offset < all.length; offset += limit) {
          const afterId = byAnchor ? walked.at(-1) : undefined;
          const page = await list(gym, { q: 'Mohamed', limit, offset, ...(afterId ? { afterId } : {}) });
          walked.push(...page.items.map(({ id }) => id));
          more.push(page.hasMore);
        }
        expect(walked).toEqual(all);
        expect(more).toEqual(more.map((_, index) => index < more.length - 1));
      }
    }
    expect(await list(gym, { q: 'Mohamed', afterId: stranger })).toMatchObject({ items: [], hasMore: false });
  });

  it('returns only the first page for a term of one character', async () => {
    const gym = await createGym(admin);
    const ids: string[] = [];
    for (const [minute, firstName] of ['Sara', 'Salma', 'Samir'].entries()) ids.push(await add(gym, firstName, 'Tazi', { minute }));
    const first = await list(gym, { q: 's', limit: 2 });
    expect(first.items.map(({ id }) => id)).toEqual([ids[2], ids[1]]);
    expect(first).toMatchObject({ limit: 2, offset: 0, hasMore: false });
    expect(await list(gym, { q: 's', limit: 2, offset: 2 })).toMatchObject({ items: [], offset: 2, hasMore: false });
    expect(await list(gym, { q: 's', limit: 2, afterId: ids[1] })).toMatchObject({ items: [], hasMore: false });
    expect((await list(gym, { q: 'sa', limit: 2 })).hasMore).toBe(true);
    expect(await find(gym, 'ss')).toEqual([]);
    expect(await find(gym, 'ssara')).toEqual([ids[0]]);
  });

  it('treats special characters as plain text', async () => {
    const gym = await createGym(admin);
    await add(gym, 'Karim', 'Tazi');
    const percent = await add(gym, '%Remise', 'Tazi');
    const underscore = await add(gym, '_Reserve', 'Tazi');
    expect(await find(gym, '%')).toEqual([percent]);
    expect(await find(gym, '_')).toEqual([underscore]);
    for (const term of ['-', '--', "'", '. .', '%%', '__', '%arim', 'K_rim', '!%', '\\%']) {
      expect(await find(gym, term), term).toEqual([]);
    }
  });

  it('finds the new name and not the old one after an edit', async () => {
    const gym = await createGym(admin);
    const memberId = await add(gym, 'Youssef', 'Alami');
    const saved = await new MembersWriteService(harness.database)
      .patch({ id: gym.owner }, gym.org, memberId, { firstName: 'Fatima-Zahra', lastName: 'El Idrissi' });
    expect(saved).toMatchObject({ firstName: 'Fatima-Zahra', lastName: 'El Idrissi' });
    for (const term of ['elidrissi fatimazahra', 'fatima zahra el idrissi']) expect(await find(gym, term), term).toEqual([memberId]);
    for (const term of ['Youssef', 'Yousef', 'alami youssef']) expect(await find(gym, term), term).toEqual([]);
  });

  it('still finds a member by code, phone, last digits and old number', async () => {
    const gym = await createGym(admin);
    const memberId = await add(gym, 'Karima', 'Tazi', { phone: '+212612345678' });
    await add(gym, 'Omar', 'Naciri', { phone: '+212698765432' });
    const [stored] = await admin<{ code: string; number: string }[]>`SELECT member_code::text AS code,
      'GT-' || lpad(member_number::text, greatest(6, length(member_number::text)), '0') AS number
      FROM app.customers WHERE id = ${memberId}`;
    for (const term of [stored.code, stored.number, '06.12.34.56.78', '+2126123', '5678']) {
      expect(await find(gym, term), term).toEqual([memberId]);
    }
    expect(await find(gym, stored.code.slice(0, 2))).toEqual([]);
  });

  it('orders the panel by code, old number, full phone, part of a phone and name, and says why', async () => {
    const gym = await createGym(admin);
    const reasons = async (q: string) => (await panel(gym, q)).map(({ id, matchReason }) => [id, matchReason]);
    await add(gym, 'Rachid', 'Amrani');
    await admin`UPDATE private.member_code_counters SET last_code = 1233 WHERE organization_id = ${gym.org}`;
    const coded = await add(gym, 'Karima', 'Tazi');
    const phones = [
      await add(gym, 'Omar', 'Naciri', { minute: 1, phone: '+212600001234' }),
      await add(gym, 'Hind', 'Naciri', { minute: 2, phone: '+212600011234' }),
    ];
    expect(await reasons('1234')).toEqual([[coded, 'code'], [phones[1], 'phone'], [phones[0], 'phone']]);
    const [{ number }] = await admin<{ number: string }[]>`SELECT
      'GT-' || lpad(member_number::text, greatest(6, length(member_number::text)), '0') AS number
      FROM app.customers WHERE id = ${coded}`;
    expect(await reasons(number)).toEqual([[coded, 'code']]);

    const family = [
      await add(gym, 'Salma', 'Bennis', { minute: 3, phone: '+212612345678' }),
      await add(gym, 'Adam', 'Bennis', { minute: 4, phone: '+212612345678' }),
      await add(gym, 'Lina', 'Bennis', { minute: 5, phone: '+212612345678' }),
    ];
    const abroad = await add(gym, 'Marc', 'Durand', { minute: 6, phone: '+330612345678' });
    expect(await reasons('0612345678')).toEqual([...family.toReversed(), abroad].map((id) => [id, 'phone']));

    const exact = await add(gym, 'Mohammed', 'Fassi', { minute: 7 });
    const variant = await add(gym, 'Mohamed', 'Fassi', { minute: 8 });
    expect(await reasons('Mohammed')).toEqual([[exact, 'name'], [variant, 'name']]);
  });

  it('adds payment and dates to the panel only for a person who may read memberships and periods', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    const [plan, membership, period] = [randomUUID(), randomUUID(), randomUUID()];
    const never = await add(gym, 'Nadia', 'Alami');
    const unpaid = await add(gym, 'Omar', 'Alami', { minute: 1 });
    await add(other, 'Other', 'Alami');
    await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES (${plan},${gym.org},'Mensuel',1,200)`;
    await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status)
      VALUES (${membership},${gym.org},${gym.site},${unpaid},${plan},'2099-01-01','2099-01-31','active')`;
    await admin`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      VALUES (${period},${gym.org},${gym.site},${unpaid},${membership},'2099-01-01','2099-02-01','2099-01-01',20000)`;

    const summaries = new Map((await panel(gym, 'Alami')).map(({ id, membershipSummary }) => [id, membershipSummary]));
    expect([...summaries.keys()].sort()).toEqual([never, unpaid].sort());
    expect(summaries.get(never)).toBeNull();
    expect(summaries.get(unpaid)).toEqual({
      membershipId: membership, membershipStatus: 'active', membershipStartDate: '2099-01-01', membershipEndDate: '2099-01-31',
      membershipEnded: false, payment: 'unpaid', imported: false, dueMembershipId: membership, duePeriodId: period, dueAmountMinor: '20000',
    });

    const [person, role, staff] = [randomUUID(), randomUUID(), randomUUID()];
    await admin`INSERT INTO auth.users(id) VALUES (${person})`;
    await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${gym.org},'Accueil',1)`;
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${role},'members.read'),(${role},'memberships.read')`;
    await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,custom_role_id) VALUES (${staff},${gym.org},${person},${role})`;
    await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES (${gym.org},${staff},${gym.site})`;
    const customRoles = new MembersReadService(harness.database, new RbacRolloutState(['members.read', 'memberships.read', 'periods.read']));
    const restricted = await panel(gym, 'Alami', person, customRoles);
    expect(restricted.map(({ id }) => id).sort()).toEqual([never, unpaid].sort());
    for (const item of restricted) expect(item).not.toHaveProperty('membershipSummary');

    await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${role},'periods.read')`;
    expect((await panel(gym, 'Alami', person, customRoles)).every((item) => 'membershipSummary' in item)).toBe(true);
    await expect(panel(other, 'Alami', gym.owner)).rejects.toThrow(ACCESS_DENIED);
  });

  it('shows nothing outside the gym, the sites and the permissions of the person', async () => {
    const [gym, other] = [await createGym(admin), await createGym(admin)];
    const [person, role, membership] = [randomUUID(), randomUUID(), randomUUID()];
    await admin`INSERT INTO auth.users(id) VALUES (${person})`;
    await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${gym.org},'Formules',1)`;
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${role},'plans.read')`;
    await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,custom_role_id)
      VALUES (${membership},${gym.org},${person},${role})`;
    await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
      VALUES (${gym.org},${membership},${gym.site})`;
    const here = await add(gym, 'Youssef', 'Alami');
    const elsewhere = await add(gym, 'Youssef', 'Alami', { minute: 1, site: gym.otherSite });

    const customRoles = new MembersReadService(harness.database, new RbacRolloutState(['members.read', 'plans.read']));
    for (const q of ['alami youssef', 'Yousef', 'y']) {
      expect(await find(gym, q)).toEqual([elsewhere, here]);
      expect(await find(gym, q, gym.manager)).toEqual([here]);
      expect(await find(other, q)).toEqual([]);
      await expect(list(gym, { q, siteId: gym.otherSite }, gym.manager)).rejects.toThrow(ACCESS_DENIED);
      await expect(list(gym, { q }, other.owner)).rejects.toThrow(ACCESS_DENIED);
      await expect(list(gym, { q }, person, customRoles)).rejects.toThrow(ACCESS_DENIED);
    }
    expect((await list(gym, { q: 'Yousef', afterId: elsewhere }, gym.manager)).items).toEqual([]);

    const visible = (user: string) => harness.database.withIdentity(user, async (tx) => {
      const [row] = await tx.execute<{ members: number }>(sql`SELECT count(*)::int AS members
        FROM app.customers WHERE strpos(search_words, 'alami youssef') > 0`);
      return row?.members;
    });
    expect(await Promise.all([gym.owner, gym.manager, other.owner, person].map(visible))).toEqual([2, 1, 0, 0]);
  });

  it('never returns the search columns and refuses to write them', async () => {
    const gym = await createGym(admin);
    const user = { id: gym.owner };
    const writes = new MembersWriteService(harness.database);
    const created = await writes.create(user, gym.org, { siteId: gym.site, firstName: 'Zineb', lastName: 'El Alami' });
    if ('possibleDuplicates' in created) throw new Error('Expected a created member');
    const patched = await writes.patch(user, gym.org, created.id, { lastName: 'El Idrissi' });
    const [listed] = (await list(gym, { q: 'zaineb elidrissi' })).items;
    const keys = [
      'archivedAt', 'createdAt', 'email', 'firstName', 'fullName', 'id', 'lastName', 'memberCode', 'memberNumber', 'organizationId',
      'phone', 'photoVersion', 'siteId', 'status', 'updatedAt',
    ];
    for (const answer of [created, patched, listed, await reads.get(user, gym.org, created.id)]) {
      expect(Object.keys(answer).sort()).toEqual(keys);
    }

    for (const column of ['search_words', 'search_key'].map((name) => sql.identifier(name))) {
      for (const statement of [
        sql`UPDATE app.customers SET ${column} = 'forged' WHERE id = ${created.id}`,
        sql`INSERT INTO app.customers (organization_id, site_id, first_name, last_name, ${column})
          VALUES (${gym.org}, ${gym.site}, 'Forged', 'Name', 'forged')`,
      ]) {
        await expect(harness.database.withIdentityWrite(gym.owner, (tx) => tx.execute(statement)))
          .rejects.toMatchObject({ cause: { code: '428C9' } });
      }
    }
  });

  describe('timing', () => {
    const gyms = new Map<number, Gym>();

    beforeAll(async () => {
      for (const members of [1_000, 10_000]) {
        const gym = await createGym(admin);
        await seedSearchMembers(admin, { organizationId: gym.org, siteId: gym.site, members });
        gyms.set(members, gym);
      }
      await admin`ANALYZE app.customers`;
    }, 120_000);

    type Statement = { text: string; parameters: string[] };

    async function currentStatement(database: DatabaseService, gym: Gym, q: string): Promise<Statement> {
      const captured: Statement[] = [];
      Object.assign(database.db.$client.options, { debug: (_connection: number, text: string, parameters: string[]) => {
        if (text.includes('search_words')) captured.push({ text, parameters });
      } });
      try {
        await list(gym, { q, limit: 25 });
      } finally {
        Object.assign(database.db.$client.options, { debug: false });
      }
      expect(captured).toHaveLength(1);
      return captured[0];
    }

    const previousStatement = (gym: Gym, q: string): Statement => ({
      text: `SELECT id, organization_id, site_id, first_name, last_name, phone, email, status, created_at, updated_at,
          member_number, photo_version, member_code
        FROM app.customers WHERE organization_id = $1::uuid
          AND (first_name ILIKE $2 ESCAPE '!' OR last_name ILIKE $2 ESCAPE '!' OR phone ILIKE $2 ESCAPE '!')
        ORDER BY created_at DESC, id DESC LIMIT 26 OFFSET 0`,
      parameters: [gym.org, `${q}%`],
    });

    async function run(database: DatabaseService, user: string, { text, parameters }: Statement) {
      return database.db.$client.begin('read only', async (tx) => {
        await tx`SELECT set_config('gymtrack.auth_user_id', ${user}, true), set_config('jit', 'off', true)`;
        const started = performance.now();
        const rows = await tx.unsafe(text, parameters);
        return { milliseconds: performance.now() - started, rows: rows.length };
      });
    }

    const median = (values: number[]) => values.sort((left, right) => left - right)[Math.floor(values.length / 2)].toFixed(2);

    it.each([{ members: 1_000, matches: 6 }, { members: 10_000, matches: 26 }])(
      'prints the search time with $members members before and after',
      async ({ members, matches }) => {
        const gym = gyms.get(members);
        if (!gym) throw new Error('The members are not seeded');
        const { database } = harness;
        for (const { label, q, before, after } of [
          { label: 'one letter', q: 'y', before: 26, after: 26 },
          { label: 'first name', q: 'Youssef', before: 26, after: 26 },
          { label: 'full name', q: 'Youssef Alami', before: 0, after: matches },
          { label: 'variant', q: 'Yousef Alami', before: 0, after: matches },
          { label: 'nothing', q: 'Zakaria Introuvable', before: 0, after: 0 },
        ]) {
          const previous = previousStatement(gym, q);
          const current = await currentStatement(database, gym, q);
          const timings = { previous: [] as number[], current: [] as number[] };
          for (let sample = -3; sample < 15; sample += 1) {
            const old = await run(database, gym.owner, previous);
            const now = await run(database, gym.owner, current);
            expect([old.rows, now.rows]).toEqual([before, after]);
            if (sample >= 0) {
              timings.previous.push(old.milliseconds);
              timings.current.push(now.milliseconds);
            }
          }
          process.stdout.write(`member search, ${members} members, ${label}: before ${median(timings.previous)} ms, after ${median(timings.current)} ms\n`);
        }
      },
    );
  });
});

describe('member search migration on an existing database', () => {
  let harness: CustomerPostgresHarness;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'cluster', throughVersion: PREVIOUS_VERSION });
  }, 180_000);

  afterAll(async () => harness?.close());

  it('fills the search forms of existing members and changes nothing else', async () => {
    const { admin } = harness;
    const gym = await createGym(admin);
    await admin`INSERT INTO app.customers(organization_id,site_id,first_name,last_name) VALUES
      (${gym.org},${gym.site},'Fatima-Zahra','Bennani'),(${gym.org},${gym.site},'Mohammed','El  Alami')`;
    const before = await admin`SELECT to_jsonb(member) AS row FROM app.customers AS member ORDER BY id`;

    await applyCustomerMigrations(admin, { afterVersion: PREVIOUS_VERSION, throughVersion: SEARCH_VERSION });

    const after = await admin`SELECT to_jsonb(member) - 'search_words' - 'search_key' AS row
      FROM app.customers AS member ORDER BY id`;
    expect([...after]).toEqual([...before]);
    expect(await admin`SELECT search_words, search_key FROM app.customers
      WHERE organization_id = ${gym.org} ORDER BY first_name`).toEqual([
      { search_words: '\nfatima zahra bennani\nbennani fatima zahra\n', search_key: '\nfatimazahrabenani\nbenanifatimazahra\n' },
      { search_words: '\nmohammed el alami\nel alami mohammed\n', search_key: '\nmohamedelalami\nelalamimohamed\n' },
    ]);
  });
});
