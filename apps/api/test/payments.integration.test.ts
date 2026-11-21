import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import { MembershipsController } from '../src/memberships/memberships.controller.js';
import { MembershipsReadService } from '../src/memberships/memberships-read.service.js';
import { MembershipsWriteService } from '../src/memberships/memberships-write.service.js';
import {
  MembershipPeriodsController,
  PaymentsController,
} from '../src/payments/financial.controller.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { FinancialWriteService } from '../src/payments/financial-write.service.js';
import {
  customerFixture as f,
  id,
  startCustomerPostgres,
  expectDatabaseCode,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import {
  customerApiClient,
  verifySyntheticCustomerJwt,
} from './support/customer-http-test.js';

let harness: CustomerPostgresHarness;
let app: INestApplication;
let sequence = 4000;
const api = (token = 'owner', org = f.atlas) =>
  customerApiClient(app, f.atlas)(token, org);
const key = () => `gym56-integration-${sequence++}`;

beforeAll(async () => {
  harness = await startCustomerPostgres();
  const module = await Test.createTestingModule({
    controllers: [
      MembershipsController,
      MembershipPeriodsController,
      PaymentsController,
    ],
    providers: [
      SupabaseJwtGuard,
      realCredentialGateProvider(harness.database),
      {
        provide: SupabaseJwtService,
        useValue: { verify: verifySyntheticCustomerJwt },
      },
      { provide: DatabaseService, useValue: harness.database },
      // The Membership services take the rollout state as a dependency. This
      // module is built by hand, so it has to provide it: the deployed
      // default, with nothing activated, is what this suite asserts against.
      { provide: RbacRolloutState, useValue: RbacRolloutState.disabled() },
      MembershipsReadService,
      MembershipsWriteService,
      FinancialReadService,
      FinancialWriteService,
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 120000);
afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

async function agreement(
  start = '2028-01-31',
  end = '2029-12-31',
  siteId = f.atlasOne,
  planId = id(60),
) {
  const memberId = id(sequence++);
  await harness.admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name)
    VALUES (${memberId},${f.atlas},${siteId},'Synthetic','Payments')`;
  const result = await api()
    .post('/memberships')
    .send({ siteId, memberId, planId, startDate: start, endDate: end })
    .expect(201);
  return result.body.id as string;
}

function period(membershipId: string, periodIndex = 0, commandKey = key()) {
  return api()
    .post('/membership-periods')
    .set('Idempotency-Key', commandKey)
    .send({ membershipId, periodIndex });
}

describe('period generation through HTTP and restricted PostgreSQL', () => {
  it('reads immutable receipt and reversal fixtures without conflating period and receipt state', async () => {
    const membershipId = await agreement('2020-01-01', '2020-12-31');
    const created = await period(membershipId).expect(201);
    const paymentId = id(sequence++);
    await harness.admin`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
      VALUES (${paymentId},${f.atlas},${created.body.id},25000,now(),${f.atlasOwner},${f.atlasOne})`;
    await harness.admin`INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id)
      VALUES (${f.atlas},${created.body.id},${paymentId})`;
    const before = await api('manager')
      .get(`/payments/${paymentId}`)
      .expect(200)
      .expect('Cache-Control', 'private, no-store');
    expect(before.body).toMatchObject({
      amountMinor: '25000',
      currency: 'MAD',
      method: 'cash',
      periodState: 'paid',
      reversal: null,
    });
    const paid = await api()
      .get(`/membership-periods/${created.body.id}`)
      .expect(200);
    expect(paid.body).toMatchObject({ state: 'paid', paymentId });
    await api('dualManager', f.rif).get(`/payments/${paymentId}`).expect(404);
    await harness.admin`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason)
      VALUES (${f.atlas},${paymentId},${f.atlasOwner},'Synthetic correction')`;
    const after = await api().get(`/payments/${paymentId}`).expect(200);
    expect(after.body).toMatchObject({
      amountMinor: before.body.amountMinor,
      recordedAt: before.body.recordedAt,
      receivedAt: before.body.receivedAt,
      periodState: 'overdue',
      reversal: { reason: 'Synthetic correction' },
    });
    const listing = await api()
      .get(`/payments?periodId=${created.body.id}&state=overdue&limit=1`)
      .expect(200);
    expect(listing.body.items.map((row: { id: string }) => row.id)).toEqual([
      paymentId,
    ]);
    const unpaid = await api()
      .get(`/membership-periods/${created.body.id}`)
      .expect(200);
    expect(unpaid.body).toMatchObject({ state: 'overdue', paymentId: null });
    for (const [command, expectedCode] of [
      [
        () =>
          harness.admin`UPDATE app.payments SET amount_minor=1 WHERE id=${paymentId}`,
        '55000',
      ],
      [
        () => harness.admin`DELETE FROM app.payments WHERE id=${paymentId}`,
        '55000',
      ],
      [
        () =>
          harness.admin`UPDATE app.membership_periods SET due_date=due_date+1 WHERE id=${created.body.id}`,
        '23514',
      ],
    ] as const) {
      await expect(command()).rejects.toSatisfy((error: unknown) => {
        expectDatabaseCode(error, expectedCode);
        return true;
      });
    }
  });

  it('requires a reason for zero-price exempt coverage and creates no fake receipt', async () => {
    const planId = id(sequence++);
    await harness.admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price)
      VALUES (${planId},${f.atlas},'Synthetic complimentary',1,0)`;
    const membershipId = await agreement(
      '2028-01-31',
      '2028-12-31',
      f.atlasOne,
      planId,
    );
    await period(membershipId).expect(409);
    const created = await api()
      .post('/membership-periods')
      .set('Idempotency-Key', key())
      .send({
        membershipId,
        periodIndex: 0,
        exemptReason: 'Synthetic complimentary period',
      })
      .expect(201);
    expect(created.body).toMatchObject({
      priceMinor: '0',
      status: 'exempt',
      state: 'exempt',
      paymentId: null,
    });
    const receipts = await api()
      .get(`/payments?periodId=${created.body.id}`)
      .expect(200);
    expect(receipts.body.items).toEqual([]);
  });

  it('uses immutable snapshots and preserves the original calendar anchor across periods', async () => {
    const membershipId = await agreement();
    const [before] =
      await harness.admin`SELECT price_minor,interval_months,currency FROM app.memberships WHERE id=${membershipId}`;
    expect(before).toMatchObject({
      price_minor: '25000',
      interval_months: 1,
      currency: 'MAD',
    });
    await harness.admin`UPDATE app.membership_plans SET price=300,duration_months=3 WHERE id=${id(60)}`;
    try {
      const first = await period(membershipId).expect(201);
      const second = await period(membershipId, 1).expect(201);
      expect(first.body).toMatchObject({
        startsOn: '2028-01-31',
        endsOnExclusive: '2028-02-29',
        priceMinor: '25000',
        state: 'unpaid',
      });
      expect(second.body).toMatchObject({
        startsOn: '2028-02-29',
        endsOnExclusive: '2028-03-31',
        priceMinor: '25000',
      });
      const [after] =
        await harness.admin`SELECT price_minor,interval_months,currency FROM app.memberships WHERE id=${membershipId}`;
      expect(after).toEqual(before);
      await api()
        .patch(`/memberships/${membershipId}`)
        .send({ endDate: '2030-12-31' })
        .expect(409);
      await api()
        .patch(`/memberships/${membershipId}`)
        .send({ status: 'suspended' })
        .expect(200);
    } finally {
      await harness.admin`UPDATE app.membership_plans SET price=250,duration_months=1 WHERE id=${id(60)}`;
    }
  });

  it('replays a known command and rejects changed payload or another overlapping command', async () => {
    const membershipId = await agreement();
    const commandKey = key();
    const first = await period(membershipId, 0, commandKey).expect(201);
    const retry = await period(membershipId, 0, commandKey).expect(201);
    expect(retry.body.id).toBe(first.body.id);
    await period(membershipId, 1, commandKey).expect(409);
    await period(membershipId).expect(409);
    const [counts] =
      await harness.admin`SELECT count(*)::int AS count FROM app.membership_periods WHERE membership_id=${membershipId}`;
    expect(counts.count).toBe(1);
    const [audits] =
      await harness.admin`SELECT count(*)::int AS count FROM private.audit_events WHERE resource_id=${first.body.id}`;
    expect(audits.count).toBe(1);
  });

  it('serializes independent runtime connections with the same or different retry keys', async () => {
    const [connection] = await harness.admin`SELECT inet_server_port() AS port, current_database() AS database`;
    const otherDatabase = new DatabaseService(
      new ConfigService({
        DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${connection.port}/${connection.database}`,
      }),
    );
    const writes = [
      new FinancialWriteService(harness.database),
      new FinancialWriteService(otherDatabase),
    ];
    try {
      for (const sameKey of [true, false]) {
        const membershipId = await agreement();
        const commandKey = key();
        const results = await Promise.allSettled(
          writes.map((service, index) =>
            service.period(
              { id: f.atlasOwner },
              f.atlas,
              sameKey || index === 0 ? commandKey : key(),
              { membershipId, periodIndex: 0, exemptReason: null },
            ),
          ),
        );
        const successes = results.filter(
          (result) => result.status === 'fulfilled',
        );
        expect(successes).toHaveLength(sameKey ? 2 : 1);
        for (const result of results) {
          if (result.status === 'rejected')
            expect(result.reason.getStatus()).toBe(409);
        }
        if (sameKey) expect(successes[0].value.id).toBe(successes[1].value.id);
        const [count] =
          await harness.admin`SELECT count(*)::int AS count FROM app.membership_periods WHERE membership_id=${membershipId}`;
        expect(count.count).toBe(1);
      }
    } finally {
      await otherDatabase.onModuleDestroy();
    }
  });

  it('rolls back the period and retry record when audit insertion fails', async () => {
    const membershipId = await agreement();
    const commandKey = key();
    await harness.admin
      .unsafe(`CREATE FUNCTION private.gym56_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$;
      CREATE TRIGGER gym56_fail_audit BEFORE INSERT ON private.audit_events
      FOR EACH ROW EXECUTE FUNCTION private.gym56_fail_audit()`);
    try {
      await period(membershipId, 0, commandKey).expect(500);
      const [periods] =
        await harness.admin`SELECT count(*)::int AS count FROM app.membership_periods WHERE membership_id=${membershipId}`;
      const [requests] =
        await harness.admin`SELECT count(*)::int AS count FROM private.idempotency_requests WHERE idempotency_key=${commandKey}`;
      expect(periods.count).toBe(0);
      expect(requests.count).toBe(0);
    } finally {
      await harness.admin.unsafe(
        'DROP TRIGGER gym56_fail_audit ON private.audit_events; DROP FUNCTION private.gym56_fail_audit()',
      );
    }
    await period(membershipId, 0, commandKey).expect(201);
  });

  it('rejects partial coverage and non-MAD agreements without modifying the legacy contract', async () => {
    const membershipId = await agreement('2028-01-31', '2028-02-01');
    await period(membershipId).expect(409);
    const [row] =
      await harness.admin`SELECT start_date::text,end_date::text FROM app.memberships WHERE id=${membershipId}`;
    expect(row).toMatchObject({
      start_date: '2028-01-31',
      end_date: '2028-02-01',
    });
    const planId = id(sequence++);
    await harness.admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price,currency)
      VALUES (${planId},${f.atlas},'Synthetic USD',1,250,'USD')`;
    const foreignCurrency = await agreement(
      '2028-01-31',
      '2028-12-31',
      f.atlasOne,
      planId,
    );
    await period(foreignCurrency).expect(409);
  });

  it('applies site scope and live membership, retaining permitted suspended reads', async () => {
    const membershipId = await agreement();
    const created = await period(membershipId).expect(201);
    await api('manager')
      .get(`/membership-periods/${created.body.id}`)
      .expect(200);
    await api('dualManager', f.rif)
      .get(`/membership-periods/${created.body.id}`)
      .expect(404);
    await api('zeroSiteManager')
      .get(`/membership-periods/${created.body.id}`)
      .expect(404);
    await api('revokedManager').get('/membership-periods').expect(403);
    await api('platformOnly').get('/membership-periods').expect(403);
    const otherSite = await agreement('2028-01-31', '2028-12-31', f.atlasTwo);
    await api('manager')
      .post('/membership-periods')
      .set('Idempotency-Key', key())
      .send({ membershipId: otherSite, periodIndex: 0 })
      .expect(404);
    await harness.admin`UPDATE app.organizations SET status='suspended' WHERE id=${f.atlas}`;
    try {
      await api().get(`/membership-periods/${created.body.id}`).expect(200);
      await api()
        .post('/membership-periods')
        .set('Idempotency-Key', key())
        .send({ membershipId, periodIndex: 1 })
        .expect(409);
    } finally {
      await harness.admin`UPDATE app.organizations SET status='active' WHERE id=${f.atlas}`;
    }
  });

  it('filters the derived state before pagination and denies direct snapshot tampering', async () => {
    const membershipId = await agreement('2020-01-01', '2020-12-31');
    const created = await period(membershipId).expect(201);
    const result = await api()
      .get(
        `/membership-periods?membershipId=${membershipId}&state=overdue&limit=1`,
      )
      .expect(200);
    expect(result.body.items.map((row: { id: string }) => row.id)).toEqual([
      created.body.id,
    ]);
    expect(result.body.hasMore).toBe(false);
    await expect(
      harness.admin`UPDATE app.memberships SET price_minor=1 WHERE id=${membershipId}`,
    ).rejects.toSatisfy((error: unknown) => {
      expectDatabaseCode(error, '23514');
      return true;
    });
  });
});
