import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import {
  seedCustomerScopeFixture,
  customerFixture as f,
  id,
} from './support/customer-test-fixtures.js';
let harness: CustomerPostgresHarness;
beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  await seedCustomerScopeFixture(harness.admin);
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
