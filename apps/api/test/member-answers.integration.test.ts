import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import { customerFixture as f, id } from './support/customer-test-fixtures.js';
let harness: CustomerPostgresHarness;
beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
}, 60_000);
afterAll(async () => harness?.close());
it('records history without moving money, denies an unassigned site and counts only an actual confirmed archive', async () => {
  const member = id(50),
    first = randomUUID(),
    pending = randomUUID();
  const save = (
    actor: string,
    key: string,
    answer: string,
    reason: string | null = null,
    archive = false,
  ) =>
    harness.database.withIdentityWrite(actor, (tx) =>
      tx.execute<{ state: string }>(
        sql`SELECT private.record_member_answer(${f.atlas}::uuid,${member}::uuid,${key}::uuid,${answer},${reason},NULL,true,${archive}) AS state`,
      ),
    );
  expect((await save(f.atlasManager, first, 'will_pay'))[0]?.state).toBe(
    'recorded',
  );
  expect((await save(f.atlasManager, first, 'will_pay'))[0]?.state).toBe(
    'recorded',
  );
  expect(
    (await save(f.zeroSiteManager, randomUUID(), 'will_pay'))[0]?.state,
  ).toBe('not_found');
  expect(
    (await save(f.atlasManager, randomUUID(), 'returns_soon'))[0]?.state,
  ).toBe('recorded');
  expect(
    (
      await save(f.atlasManager, randomUUID(), 'not_returning', 'moved', true)
    )[0]?.state,
  ).toBe('pending');
  expect(
    (await save(f.atlasManager, pending, 'not_returning', 'moved', true))[0]
      ?.state,
  ).toBe('pending');
  expect(
    (
      await harness.admin`SELECT count(*)::int AS n FROM app.staff_notifications WHERE event_key LIKE 'member-answer:%'`
    )[0]?.n,
  ).toBe(1);
  expect(
    (
      await harness.admin`SELECT archived_at FROM app.customers WHERE id=${member}`
    )[0]?.archived_at,
  ).toBeNull();
  const resolve = (actor: string) =>
    harness.database.withIdentityWrite(actor, (tx) =>
      tx.execute<{ state: string }>(
        sql`SELECT private.resolve_member_answer(${f.atlas}::uuid,${member}::uuid,${pending}::uuid,true,true) AS state`,
      ),
    );
  expect((await resolve(f.atlasManager))[0]?.state).toBe('denied');
  expect((await resolve(f.atlasOwner))[0]?.state).toBe('departed');
  expect((await resolve(f.atlasOwner))[0]?.state).toBe('departed');
  expect(
    (await save(f.atlasOwner, randomUUID(), 'not_returning', null, true))[0]
      ?.state,
  ).toBe('recorded');
  expect(
    (
      await harness.admin`SELECT count(*)::int AS n FROM app.member_answers WHERE state='departed'`
    )[0]?.n,
  ).toBe(1);
  expect(
    await harness.database.withIdentity(f.zeroSiteManager, (tx) =>
      tx.execute(sql`SELECT id FROM app.member_answers`),
    ),
  ).toHaveLength(0);
});

const record = (actor: string, member: string, answer: string, archive = false) => {
  const key = randomUUID();
  return harness.database
    .withIdentityWrite(actor, (tx) =>
      tx.execute<{ state: string }>(
        sql`SELECT private.record_member_answer(${f.atlas}::uuid,${member}::uuid,${key}::uuid,${answer},NULL,NULL,true,${archive}) AS state`,
      ),
    )
    .then((rows) => ({ key, state: rows[0]?.state }));
};
const addMember = async () => {
  const member = randomUUID();
  await harness.admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,status)
    VALUES(${member},${f.atlas},${f.atlasOne},'Nadia',${member.slice(0, 8)},'active')`;
  return member;
};
const states = async (member: string) =>
  (
    await harness.admin<{ state: string; linked: boolean }[]>`
      SELECT state,archive_event_id IS NOT NULL AS linked FROM app.member_answers
      WHERE customer_id=${member} ORDER BY created_at,id`
  ).map((row) => [row.state, row.linked]);
const notices = async (member: string) =>
  (
    await harness.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM app.staff_notifications WHERE link=${`/dashboard/members/${member}`}`
  )[0]?.n;

it('counts a pending departure when the owner archives the member from the normal button', async () => {
  const member = await addMember();
  expect((await record(f.atlasManager, member, 'not_returning')).state).toBe('pending');
  const archived = await harness.database.withIdentityWrite(f.atlasOwner, (tx) =>
    tx.execute<{ state: string }>(
      sql`SELECT private.set_member_archived(${f.atlas}::uuid,${member}::uuid,true,true) AS state`,
    ),
  );
  expect(archived[0]?.state).toBe('changed');
  expect(await states(member)).toEqual([['departed', true]]);
});

it('replaces a pending answer when the owner records and archives in one step', async () => {
  const member = await addMember();
  await record(f.atlasManager, member, 'not_returning');
  expect((await record(f.atlasOwner, member, 'not_returning', true)).state).toBe('departed');
  expect(await states(member)).toEqual([
    ['dismissed', false],
    ['departed', true],
  ]);
});

it('notifies the owner again after a departure was refused', async () => {
  const member = await addMember();
  const first = await record(f.atlasManager, member, 'not_returning');
  expect(await notices(member)).toBe(1);
  const kept = await harness.database.withIdentityWrite(f.atlasOwner, (tx) =>
    tx.execute<{ state: string }>(
      sql`SELECT private.resolve_member_answer(${f.atlas}::uuid,${member}::uuid,${first.key}::uuid,false,false) AS state`,
    ),
  );
  expect(kept[0]?.state).toBe('dismissed');
  await record(f.atlasManager, member, 'not_returning');
  expect(await notices(member)).toBe(2);
});

it('shows the answers to the staff of the current site after a move', async () => {
  const member = await addMember();
  await record(f.atlasOwner, member, 'returns_soon');
  const read = () =>
    harness.database.withIdentity(f.atlasManager, (tx) =>
      tx.execute(sql`SELECT id FROM app.member_answers WHERE customer_id=${member}::uuid`),
    );
  expect(await read()).toHaveLength(1);
  await harness.admin`UPDATE app.customers SET site_id=${f.atlasTwo} WHERE id=${member}`;
  expect(await read()).toHaveLength(0);
  await harness.admin`UPDATE app.customers SET site_id=${f.atlasOne} WHERE id=${member}`;
  await harness.admin`UPDATE app.member_answers SET site_id=${f.atlasTwo} WHERE customer_id=${member}`;
  expect(await read()).toHaveLength(1);
});
