import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerFixture as f, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';

describe('cash sessions', () => {
  let harness: CustomerPostgresHarness;
  beforeAll(async () => { harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 2 }); });
  afterAll(async () => { await harness?.close(); });

  async function collect(price: number, day: string, end: string) {
    const period = randomUUID();
    const payment = randomUUID();
    const member = randomUUID();
    const plan = randomUUID();
    const agreement = randomUUID();
    await harness.admin.begin(async tx => {
      await tx`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,status) VALUES (${member},${f.atlas},${f.atlasOne},'Test','Session','active')`;
      await tx`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES (${plan},${f.atlas},${"Plan "+plan},1,${(BigInt(price)/100n).toString()})`;
      await tx`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date) VALUES (${agreement},${f.atlas},${f.atlasOne},${member},${plan},${day},(${end}::date-1))`;
      await tx`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id, starts_on, ends_on_exclusive, due_date, price_minor)
        VALUES (${period}, ${f.atlas}, ${f.atlasOne}, ${member}, ${agreement}, ${day}, ${end}, ${day}, ${price})`;
      await tx`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at, recorded_by_auth_user_id, collected_site_id)
        VALUES (${payment}, ${f.atlas}, ${period}, ${price}, now(), ${f.atlasManager}, ${f.atlasOne})`;
      await tx`INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id) VALUES (${f.atlas},${period},${payment})`;
    });
  }

  it('links actual cash movements once, freezes a blind count and opens a new session for later cash', async () => {
    const [opening] = await harness.database.withIdentityWrite(f.atlasManager, tx => tx.execute<{ result: { state: string } }>(sql`SELECT private.prepare_cash_opening(${f.atlas}::uuid,${f.atlasOne}::uuid,10000::bigint) AS result`));
    expect(opening?.result.state).toBe('empty');
    await collect(240000, '2026-12-01', '2027-01-01');
    const [open] = await harness.admin`SELECT id, expected_minor, counted_minor FROM app.cash_sessions WHERE organization_id=${f.atlas} AND person_auth_user_id=${f.atlasManager} AND counted_at IS NULL`;
    expect(open).toMatchObject({ expected_minor: null, counted_minor: null });
    const [count] = await harness.database.withIdentityWrite(f.atlasManager, tx => tx.execute<{ result: { state: string; expectedMinor: string; countedMinor: string } }>(sql`
      SELECT private.count_cash_session(${f.atlas}::uuid, ${open.id}::uuid, 240000::bigint) AS result`));
    expect(count?.result).toMatchObject({ state: 'counted', expectedMinor: '250000', countedMinor: '240000' });
    const [duplicate] = await harness.database.withIdentityWrite(f.atlasManager, tx => tx.execute<{ result: { state: string } }>(sql`
      SELECT private.count_cash_session(${f.atlas}::uuid, ${open.id}::uuid, 250000::bigint) AS result`));
    expect(duplicate?.result.state).toBe('conflict');
    await collect(25000, '2027-01-01', '2027-02-01');
    const sessions = await harness.admin`SELECT id, counted_minor::text, expected_minor::text FROM app.cash_sessions WHERE organization_id=${f.atlas} AND person_auth_user_id=${f.atlasManager} ORDER BY opened_at,id`;
    expect(sessions).toHaveLength(2);
    expect(sessions.find(row=>row.id===open.id)).toMatchObject({ counted_minor: '240000', expected_minor: '250000' });
    const [links] = await harness.admin`SELECT count(*)::int AS count FROM app.cash_session_movements WHERE organization_id=${f.atlas}`;
    expect(links.count).toBe(2);
  });
});
