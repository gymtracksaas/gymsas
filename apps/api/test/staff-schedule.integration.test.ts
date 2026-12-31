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
it('requires opt-in and active site assignment; recurring overnight shifts preserve wall time and are replay safe', async () => {
  const shift = randomUUID();
  const create = (actor: string, person: string, shiftId: string) =>
    harness.database.withIdentityWrite(actor, (tx) =>
      tx.execute<{ state: string }>(
        sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${f.atlasOne}::uuid,${person}::uuid,${shiftId}::uuid,'2027-01-04','18:00','01:00',true) AS state`,
      ),
    );
  expect((await create(f.atlasOwner, id(33), shift))[0]?.state).toBe(
    'disabled',
  );
  expect(
    (
      await harness.database.withIdentityWrite(f.atlasManager, (tx) =>
        tx.execute<{ saved: boolean }>(
          sql`SELECT private.set_schedule_enabled(${f.atlas}::uuid,true) AS saved`,
        ),
      )
    )[0]?.saved,
  ).toBe(false);
  expect(
    (
      await harness.database.withIdentityWrite(f.atlasOwner, (tx) =>
        tx.execute<{ saved: boolean }>(
          sql`SELECT private.set_schedule_enabled(${f.atlas}::uuid,true) AS saved`,
        ),
      )
    )[0]?.saved,
  ).toBe(true);
  expect((await create(f.atlasOwner, id(33), shift))[0]?.state).toBe('saved');
  expect((await create(f.atlasOwner, id(33), shift))[0]?.state).toBe('saved');
  expect((await create(f.atlasManager, id(33), shift))[0]?.state).toBe(
    'denied',
  );
  expect((await create(f.atlasOwner, id(35), randomUUID()))[0]?.state).toBe(
    'invalid',
  );
  const [week] = await harness.database.withIdentity(f.atlasManager, (tx) =>
    tx.execute<{ result: { shifts: unknown[] } }>(
      sql`SELECT private.read_staff_schedule_week(${f.atlas}::uuid,${f.atlasOne}::uuid,'2027-01-11') AS result`,
    ),
  );
  expect(week?.result.shifts).toMatchObject([
    { start: '18:00', end: '01:00', day: '2027-01-11' },
  ]);
  expect(
    await harness.database.withIdentity(f.zeroSiteManager, (tx) =>
      tx.execute(sql`SELECT id FROM app.staff_schedule_shifts`),
    ),
  ).toHaveLength(0);
});
