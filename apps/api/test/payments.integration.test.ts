import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { AggregationTemporality, InMemoryMetricExporter } from '@opentelemetry/sdk-metrics';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import { MembershipsController } from '../src/memberships/memberships.controller.js';
import { MembershipsReadService } from '../src/memberships/memberships-read.service.js';
import { MembershipsWriteService } from '../src/memberships/memberships-write.service.js';
import { MembershipPaymentService } from '../src/memberships/membership-payment.service.js';
import { CoverageBatchService } from '../src/memberships/coverage-batch.service.js';
import {
  MembershipPeriodsController,
  PaymentsController,
} from '../src/payments/financial.controller.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { FinancialWriteService } from '../src/payments/financial-write.service.js';
import { readTelemetrySettings } from '../src/telemetry/telemetry.config.js';
import { createTelemetry } from '../src/telemetry/telemetry.js';
import { setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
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
  harness = await startCustomerPostgres({ isolation: 'template' });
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
      MembershipPaymentService,
      CoverageBatchService,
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
  it('preserves the guarded route response before validating payment list input', async () => {
    const issued = new Date(Date.now() - 60_000);
    try {
      await harness.admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before)
        VALUES (${f.atlasOwner}, 1, 'change_required', ${f.atlas}, ${issued}, ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${issued})`;
      const guarded = await api('owner', 'invalid').get('/payments/summary?bad=1');
      const list = await api('owner', 'invalid').get('/payments?bad=1');
      expect(guarded.status).toBe(403);
      expect(list.status).toBe(guarded.status);
      expect(list.body).toEqual(guarded.body);
      expect(list.headers['cache-control']).toBe(guarded.headers['cache-control']);
    } finally {
      await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${f.atlasOwner}`;
    }
  });

  it.each(['stale', 'revoked'])('matches the guarded route for %s credentials', async (state) => {
    const issued = new Date(Date.now() - 60_000);
    const jwt = vi.spyOn(app.get(SupabaseJwtService), 'verify').mockResolvedValue({
      id: f.atlasOwner,
      issuedAt: Math.floor(issued.getTime() / 1000),
      credentialGeneration: 1,
    });
    try {
      await harness.admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, completed_at, revoked_at)
        VALUES (${f.atlasOwner}, 1, ${state === 'stale' ? 'completed' : 'revoked'}, ${f.atlas}, ${issued},
          ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${new Date()},
          ${state === 'stale' ? new Date() : null}, ${state === 'revoked' ? new Date() : null})`;
      const guarded = await api().get('/payments/summary?bad=1');
      const list = await api().get('/payments?bad=1');
      expect(guarded.status).toBe(state === 'stale' ? 401 : 403);
      expect(list.status).toBe(guarded.status);
      expect(list.body).toEqual(guarded.body);
      expect(list.headers['cache-control']).toBe(guarded.headers['cache-control']);
    } finally {
      jwt.mockRestore();
      await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${f.atlasOwner}`;
    }
  });

  it('admits a fresh credential through the real gate', async () => {
    const issued = new Date(Date.now() - 60_000);
    const cutoff = new Date(Date.now() - 30_000);
    const jwt = vi.spyOn(app.get(SupabaseJwtService), 'verify').mockResolvedValue({
      id: f.atlasOwner,
      issuedAt: Math.floor(Date.now() / 1000),
      credentialGeneration: 1,
    });
    try {
      await harness.admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, completed_at)
        VALUES (${f.atlasOwner}, 1, 'completed', ${f.atlas}, ${issued},
          ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${cutoff}, ${cutoff})`;
      await api().get('/payments').expect(200).expect('Cache-Control', 'private, no-store');
      const guarded = await api('owner', 'invalid').get('/payments/summary?bad=1');
      const list = await api('owner', 'invalid').get('/payments?bad=1');
      expect(guarded.status).toBe(400);
      expect(list.status).toBe(guarded.status);
      expect(list.body).toEqual(guarded.body);
    } finally {
      jwt.mockRestore();
      await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${f.atlasOwner}`;
    }
  });

  it('fails closed when the gate becomes unavailable before either route', async () => {
    const failure = vi.spyOn(harness.database, 'withIdentity').mockRejectedValue(new Error('gate unavailable'));
    try {
      const guarded = await api().get('/payments/summary?bad=1');
      const list = await api().get('/payments?bad=1');
      expect(guarded.status).toBe(503);
      expect(list.status).toBe(guarded.status);
      expect(list.body).toEqual(guarded.body);
      expect(list.headers['cache-control']).toBe(guarded.headers['cache-control']);
    } finally {
      failure.mockRestore();
    }
  });

  it('enforces RLS when credentials are revoked after the gate check and before the data read', async () => {
    const gate = app.get(CredentialGateService);
    const original = gate.withAllowedIdentityRead.bind(gate);
    const issued = new Date();
    const intercept = vi.spyOn(gate, 'withAllowedIdentityRead').mockImplementation(
      (user, work) => original(user, async (tx) => {
        await harness.admin`INSERT INTO private.credential_gates
          (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, revoked_at)
          VALUES (${f.atlasOwner}, 1, 'revoked', ${f.atlas}, ${issued},
            ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${issued}, ${issued})`;
        return work(tx);
      }),
    );
    try {
      const response = await api().get('/payments');
      expect(response.status).toBe(403);
    } finally {
      intercept.mockRestore();
      await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${f.atlasOwner}`;
    }
  });

  it('records one transaction and no repeats for the payment list request', async () => {
    const settings = readTelemetrySettings({
      GYMTRACK_TELEMETRY_MODE: 'grafana',
      GRAFANA_LOCAL_OTLP_ENDPOINT: 'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp',
      GRAFANA_LOCAL_OTLP_HEADERS: 'Authorization=Basic synthetic',
    });
    if (!settings.enabled) throw new Error('Expected telemetry to be enabled');
    const logs = new InMemoryLogRecordExporter();
    const telemetry = createTelemetry(settings, {
      exporters: {
        log: logs,
        trace: new InMemorySpanExporter(),
        metric: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
      },
      waitUntil: () => {},
    });
    const telemetryDatabase = new DatabaseService(new ConfigService({
      DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${harness.port}/${harness.databaseName}?max=1`,
    }));
    const module = await Test.createTestingModule({
      controllers: [PaymentsController],
      providers: [
        SupabaseJwtGuard,
        realCredentialGateProvider(telemetryDatabase),
        { provide: SupabaseJwtService, useValue: { verify: verifySyntheticCustomerJwt } },
        { provide: DatabaseService, useValue: telemetryDatabase },
        { provide: RbacRolloutState, useValue: RbacRolloutState.disabled() },
        FinancialReadService,
      ],
    }).compile();
    const instrumented = module.createNestApplication();
    if (!telemetry.middleware) throw new Error('Expected telemetry middleware');
    instrumented.use(telemetry.middleware);
    setActiveTelemetryRuntime(telemetry);
    try {
      await instrumented.init();
      await customerApiClient(instrumented, f.atlas)().get('/payments').expect(200);
      await telemetry.flush();
      const events = logs.getFinishedLogRecords().map(({ body }) => {
        if (typeof body !== 'string') throw new Error('Expected JSON telemetry');
        return JSON.parse(body);
      });
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ route: '/payments', db_transactions: 1, db_repeated_transactions: 0 }),
      ]));
    } finally {
      await instrumented.close();
      await telemetry.shutdown();
      setActiveTelemetryRuntime(undefined);
    }
  });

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

    const otherDatabase = new DatabaseService(
      new ConfigService({
        DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${harness.port}/${harness.databaseName}`,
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
              { membershipId, periodIndex: 0 },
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
    await api('manager').get(`/payments?siteId=${f.atlasOne}`).expect(200);
    await api('manager').get(`/payments?siteId=${f.atlasTwo}`).expect(403);
    await api('manager').get(`/payments?siteId=${f.atlasOne}&view=ledger`).expect(403);
    await api('manager').get('/payments?view=ledger').expect(403);
    await api().get('/payments?view=ledger').expect(200);
    await api().get('/payments?view=journal').expect(400);
    await api('owner', f.rif).get('/payments').expect(403);
    await api('revokedManager').get('/payments').expect(403);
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
      const suspendedDetail = await api()
        .get(`/membership-periods/${created.body.id}`)
        .expect(200);
      expect(suspendedDetail.body.id).toBe(created.body.id);
      await api().get('/payments').expect(200);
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
