import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claimArchiveRun } from '../src/database/archive-transactions.js';
import { customerFixture, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';

describe('automatic archive storage', () => {
  const { atlas, atlasOne, rif, atlasOwner } = customerFixture;
  let harness: CustomerPostgresHarness;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template' });
  });
  afterAll(async () => { await harness?.close(); });

  it('renews only the current run until expiry and rolls back failed takeovers', async () => {
    const { admin } = harness;
    const owner = randomUUID();
    const other = randomUUID();
    const claim = (id: string) => admin.begin((tx) => claimArchiveRun(tx, id));
    expect(await claim(owner)).toBe(true);
    const [lease] = await admin`SELECT expires_at > now() + interval '60 seconds' AS covers_run
      FROM private.member_auto_archive_lease WHERE owner_id = ${owner}`;
    expect(lease.covers_run).toBe(true);
    expect(await claim(owner)).toBe(true);
    expect(await claim(other)).toBe(false);
    await admin`UPDATE private.member_auto_archive_lease SET expires_at = now() - interval '1 second'`;
    await expect(admin.begin(async (tx) => {
      expect(await claimArchiveRun(tx, other)).toBe(true);
      throw new Error('batch failed');
    })).rejects.toThrow('batch failed');
    expect(await claim(owner)).toBe(true);
    expect(await claim(other)).toBe(false);
  });

  it('rejects wrong gyms, stale notices and scheduling less than seven days after delivery', async () => {
    const { admin } = harness;
    const member = randomUUID();
    await admin`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
      VALUES (${member}, ${atlas}, ${atlasOne}, 'Test', 'Archive', 'active')`;
    const queue = (gym: string) => admin`INSERT INTO private.member_auto_archive_work(organization_id, customer_id)
      VALUES (${gym}, ${member})`;
    await expect(queue(rif)).rejects.toMatchObject({ code: '23503' });
    await queue(atlas);
    const schedule = (hours: number) => admin`UPDATE private.member_auto_archive_work
      SET notice_revision = revision, notice_delivered_at = now(),
          next_action_at = now() + ${hours} * interval '1 hour'
      WHERE customer_id = ${member} RETURNING customer_id`;
    await expect(schedule(167)).rejects.toMatchObject({ code: '23514' });
    expect(await schedule(168)).toHaveLength(1);
    await expect(admin`UPDATE private.member_auto_archive_work SET revision = gen_random_uuid()
      WHERE customer_id = ${member}`).rejects.toMatchObject({ code: '23514' });
  });

  it('keeps work and coordination private even from the gym owner', async () => {
    const { database } = harness;
    for (const query of [
      sql`SELECT * FROM private.member_auto_archive_work`,
      sql`DELETE FROM private.member_auto_archive_work`,
      sql`SELECT * FROM private.member_auto_archive_lease`,
      sql`DELETE FROM private.member_auto_archive_lease`,
    ]) {
      await expect(database.withIdentityWrite(atlasOwner, (tx) => tx.execute(query)))
        .rejects.toMatchObject({ cause: { code: '42501' } });
    }
  });
});
