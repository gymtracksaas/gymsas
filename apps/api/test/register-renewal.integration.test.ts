import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { addCalendarDays, calendarAnniversary } from '../src/payments/calendar.js';
import { CashCommandController } from '../src/payments/cash-command.controller.js';
import { CashCommandService } from '../src/payments/cash-command.service.js';
import { MembersController } from '../src/members/members.controller.js';
import { MembersReadService } from '../src/members/members-read.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { RegisterAndCollectService } from '../src/members/register-and-collect.service.js';
import { MembershipDeadlinesController } from '../src/membership-deadlines/membership-deadlines.controller.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { RenewalService } from '../src/membership-deadlines/renewal.service.js';
import { newVerifier } from '../src/payments/cash-code.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime, type DatabaseOperationName } from '../src/telemetry/telemetry.runtime.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import {
  customerFixture as f,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import {
  customerApiClient,
  verifySyntheticCustomerJwt,
} from './support/customer-http-test.js';

const registerActions = [
  'members.read', 'members.create',
  'memberships.read', 'memberships.create',
  'periods.read', 'periods.generate',
  'payments.collect', 'plans.read',
] as const;
const rollout = new RbacRolloutState([...registerActions]);

const orgA = f.atlas;
const suspendedOrg = f.suspendedOrg;
const siteOne = f.atlasOne;
const siteTwo = f.atlasTwo;
const collector = id(80);
const limitedCollector = id(81);
const noPlansCollector = id(82);
const roleA = id(320);
const roleNoCollect = id(321);
const roleNoPlans = id(322);
const membershipA = id(330);
const membershipNoCollect = id(331);
const membershipNoPlans = id(332);
const paidPlan = id(63);
const quarterPlan = id(64);
const freePlan = id(65);
const inactivePlan = id(66);
const earlyAgreement = id(75);
const lateAgreementTwo = id(76);
const lateAgreementThree = id(79);
const overlappingAgreement = id(77);
const overlapSource = id(78);
const keyAgreementOne = id(83);
const keyAgreementTwo = id(84);
const denialAgreement = id(85);
const keyCustomer = id(57);
const earlyCustomer = id(55);
const overlapCustomer = id(56);

let harness: CustomerPostgresHarness;
let app: INestApplication;
const api = (token = 'owner', org = orgA) => customerApiClient(app, orgA)(token, org);

async function traceRegistration(register: () => Promise<unknown>) {
  const previous = getActiveTelemetryRuntime();
  const stack: DatabaseOperationName[] = [];
  const started: DatabaseOperationName[] = [];
  const statements: Record<string, number> = {};
  setActiveTelemetryRuntime({
    reportUnexpectedError: () => undefined,
    countDatabaseStatement: () => {
      const current = stack.at(-1) ?? 'untraced';
      statements[current] = (statements[current] ?? 0) + 1;
    },
    async traceDatabaseOperation(operation, work) {
      started.push(operation);
      stack.push(operation);
      try {
        return await work(() => undefined);
      } finally {
        stack.pop();
      }
    },
  });
  try {
    await register();
  } finally {
    setActiveTelemetryRuntime(previous);
  }
  return { started, statements };
}

async function businessRowCounts(org: string) {
  const [customers, memberships, periods, payments] = await Promise.all([
    harness.admin`SELECT count(*)::int AS n FROM app.customers WHERE organization_id = ${org}`,
    harness.admin`SELECT count(*)::int AS n FROM app.memberships WHERE organization_id = ${org}`,
    harness.admin`SELECT count(*)::int AS n FROM app.membership_periods WHERE organization_id = ${org}`,
    harness.admin`SELECT count(*)::int AS n FROM app.payments WHERE organization_id = ${org}`,
  ]);
  return { customers: customers[0].n as number, memberships: memberships[0].n as number,
    periods: periods[0].n as number, payments: payments[0].n as number };
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template', observer: true });
  await harness.admin`UPDATE app.sites SET timezone = 'America/Sao_Paulo' WHERE id = ${siteOne}`;
  await harness.admin`
    INSERT INTO auth.users VALUES (${collector}), (${limitedCollector}), (${noPlansCollector})`;
  await harness.admin`
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status) VALUES
      (${earlyCustomer}, ${orgA}, ${siteOne}, 'Early', 'Member', 'active'),
      (${overlapCustomer}, ${orgA}, ${siteOne}, 'Overlap', 'Member', 'active'),
      (${keyCustomer}, ${orgA}, ${siteOne}, 'Cle', 'Client', 'active')`;
  await harness.admin`
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price, is_active) VALUES
      (${paidPlan}, ${orgA}, 'Mensuel', 1, 250, true),
      (${quarterPlan}, ${orgA}, 'Trimestriel', 3, 700, true),
      (${freePlan}, ${orgA}, 'Gratuit', 1, 0, true),
      (${inactivePlan}, ${orgA}, 'Retiré', 1, 250, false)`;
  await harness.admin`
    INSERT INTO app.staff_roles(id, organization_id, name) VALUES
      (${roleA}, ${orgA}, 'Caissier complet'),
      (${roleNoCollect}, ${orgA}, 'Lecteur'),
      (${roleNoPlans}, ${orgA}, 'Sans plans')`;
  await harness.admin`
    INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
    SELECT x.role::uuid, x.key FROM (VALUES
      (${roleA}, 'members.read'), (${roleA}, 'members.create'),
      (${roleA}, 'memberships.read'), (${roleA}, 'memberships.create'),
      (${roleA}, 'periods.read'), (${roleA}, 'periods.generate'),
      (${roleA}, 'payments.collect'), (${roleA}, 'plans.read'),
      (${roleNoCollect}, 'members.read'), (${roleNoCollect}, 'members.create'),
      (${roleNoCollect}, 'memberships.read'), (${roleNoCollect}, 'memberships.create'),
      (${roleNoCollect}, 'periods.read'), (${roleNoCollect}, 'periods.generate'),
      (${roleNoCollect}, 'plans.read'),
      (${roleNoPlans}, 'members.read'), (${roleNoPlans}, 'members.create'),
      (${roleNoPlans}, 'memberships.read'), (${roleNoPlans}, 'memberships.create'),
      (${roleNoPlans}, 'periods.read'), (${roleNoPlans}, 'periods.generate'),
      (${roleNoPlans}, 'payments.collect')
    ) AS x(role, key)`;
  await harness.admin`
    INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id) VALUES
      (${membershipA}, ${orgA}, ${collector}, NULL, ${roleA}),
      (${membershipNoCollect}, ${orgA}, ${limitedCollector}, NULL, ${roleNoCollect}),
      (${membershipNoPlans}, ${orgA}, ${noPlansCollector}, NULL, ${roleNoPlans})`;
  await harness.admin`
    INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
      (${id(340)}, ${orgA}, ${membershipA}, ${siteOne}),
      (${id(342)}, ${orgA}, ${membershipNoPlans}, ${siteOne})`;
  await harness.admin`
    INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date) VALUES
      (${earlyAgreement}, ${orgA}, ${siteOne}, ${earlyCustomer}, ${paidPlan}, '2099-01-01', '2099-01-31'),
      (${lateAgreementTwo}, ${orgA}, ${siteOne}, ${earlyCustomer}, ${paidPlan}, '2026-10-01', '2026-11-01'),
      (${lateAgreementThree}, ${orgA}, ${siteOne}, ${earlyCustomer}, ${paidPlan}, '2026-09-01', '2026-10-01'),
      (${overlappingAgreement}, ${orgA}, ${siteOne}, ${overlapCustomer}, ${paidPlan}, '2026-11-19', '2026-12-09'),
      (${overlapSource}, ${orgA}, ${siteOne}, ${overlapCustomer}, ${paidPlan}, '2026-10-01', '2026-11-09'),
      (${keyAgreementOne}, ${orgA}, ${siteOne}, ${keyCustomer}, ${paidPlan}, '2026-08-01', '2026-09-01'),
      (${keyAgreementTwo}, ${orgA}, ${siteOne}, ${keyCustomer}, ${paidPlan}, '2026-09-02', '2026-10-01'),
      (${denialAgreement}, ${orgA}, ${siteOne}, ${keyCustomer}, ${paidPlan}, '2026-10-02', '2026-11-01')`;

  const module = await Test.createTestingModule({
    controllers: [MembersController, MembershipDeadlinesController, CashCommandController],
    providers: [
      SupabaseJwtGuard,
      realCredentialGateProvider(harness.database),
      { provide: SupabaseJwtService, useValue: { verify: verifySyntheticCustomerJwt } },
      { provide: DatabaseService, useValue: harness.database },
      { provide: RbacRolloutState, useValue: rollout },
      {
        provide: ConfigService,
        useValue: new ConfigService({
          SUPABASE_URL: 'https://auth.example.test',
          SUPABASE_PUBLISHABLE_KEY: 'test-key',
        }),
      },
      MembersReadService,
      MembersWriteService,
      RegisterAndCollectService,
      MembershipDeadlinesService,
      RenewalService,
      CashCommandService,
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 120000);

afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

describe('AC1 atomic register-and-collect for a paid plan', () => {
  it('creates member, membership, period 0, payment and settlement with the exact receipt', async () => {    const before = await businessRowCounts(orgA);
    const result = await api('owner')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac1-register-collect-0000001')
      .send({ siteId: siteOne, firstName: 'Salma', lastName: 'Bennis', phone: '0601020304',
        planId: paidPlan, startDate: '2026-01-31' })
      .expect(201);

    const body = result.body as Record<string, unknown>;
    const member = body.member as { id: string; memberNumber: string; memberCode: string };
    const receipt = body.receipt as Record<string, Record<string, unknown> | string | boolean>;
    expect(Object.keys(body).sort()).toEqual(['member', 'membership', 'periodId', 'receipt']);
    const membership = body.membership as Record<string, unknown>;
    expect(membership).toMatchObject({ startDate: '2026-01-31', endDate: '2026-02-27', status: 'active' });
    expect(receipt).toEqual({
      membershipId: membership.id,
      paymentId: receipt.paymentId,
      exempt: false,
      member: {
        id: member.id,
        fullName: 'Salma Bennis',
        firstName: 'Salma',
        lastName: 'Bennis',
        phone: '+212601020304',
        memberNumber: member.memberNumber,
        memberCode: member.memberCode,
      },
      site: { id: siteOne, name: 'Atlas One' },
      plan: { id: paidPlan, name: 'Mensuel', durationMonths: 1 },
      startDate: '2026-01-31',
      endDate: '2026-02-27',
      nextPaymentDate: '2026-02-27',
      amountMinor: '25000',
      currency: 'MAD',
      recordedAt: receipt.recordedAt,
    });
    expect(receipt.member).toMatchObject({
      memberNumber: expect.stringMatching(/^GT-\d{6,}$/) as string,
      memberCode: expect.stringMatching(/^[1-9]\d{2,}$/) as string,
    });
    expect(receipt.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    const memberships = await harness.admin`
      SELECT id, price_minor::text AS price_minor, interval_months, calendar_rule_id, currency FROM app.memberships
      WHERE organization_id = ${orgA} AND customer_id = ${member.id}`;
    expect(memberships).toHaveLength(1);
    expect(Number(memberships[0].price_minor)).toBe(25000);
    const periods = await harness.admin`
      SELECT id, starts_on::text AS starts_on, ends_on_exclusive::text AS ends_on_exclusive,
        due_date::text AS due_date, price_minor::text AS price_minor, status FROM app.membership_periods
      WHERE organization_id = ${orgA} AND membership_id = ${memberships[0].id}`;
    expect(periods).toEqual([{
      id: periods[0].id,
      starts_on: '2026-01-31', ends_on_exclusive: '2026-02-28', due_date: '2026-01-31',
      price_minor: '25000', status: 'expected',
    }]);
    const payments = await harness.admin`
      SELECT p.amount_minor::text AS amount_minor, p.currency, s.id IS NOT NULL AS settled FROM app.payments p
      LEFT JOIN app.period_settlements s ON s.organization_id = p.organization_id
        AND s.payment_id = p.id
      WHERE p.organization_id = ${orgA} AND p.membership_period_id = ${periods[0].id}`;
    expect(payments).toEqual([{ amount_minor: '25000', currency: 'MAD', settled: true }]);
    const after = await businessRowCounts(orgA);
    expect(after).toEqual({
      customers: before.customers + 1, memberships: before.memberships + 1,
      periods: before.periods + 1, payments: before.payments + 1,
    });
  });

  it('defaults a missing start date to the site-local day and supports other durations', async () => {
    const [today] = await harness.admin`
      SELECT (now() AT TIME ZONE (SELECT timezone FROM app.sites WHERE id = ${siteOne}))::date::text AS d`;
    const expectedEnd = addCalendarDays(calendarAnniversary(today.d, 3), -1);
    const result = await api('owner')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac1-register-collect-0000002')
      .send({ siteId: siteOne, firstName: 'Omar', lastName: 'Alaoui', planId: quarterPlan })
      .expect(201);
    expect(result.body.membership).toMatchObject({ startDate: today.d, endDate: expectedEnd });
    expect(result.body.receipt).toMatchObject({
      amountMinor: '70000', startDate: today.d, endDate: expectedEnd, nextPaymentDate: expectedEnd,
    });
  });

  it('reads the selection and the replay record in one statement and records both commands with the period', async () => {
    const { started, statements } = await traceRegistration(() => api('owner')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac1-register-statements-00001')
      .send({ siteId: siteOne, firstName: 'Ilyas', lastName: 'Tazi', planId: paidPlan, startDate: '2026-01-31' })
      .expect(201));
    expect(started).toEqual([
      'identity_write', 'identity_bind', 'credential_gate', 'organization_mutex',
      'customer_scope', 'cash_gate_selection', 'member_insert', 'membership_insert',
      'period_insert', 'payment_insert', 'settlement_insert',
    ]);
    expect(statements).toEqual({
      credential_gate: 1, organization_mutex: 1, customer_scope: 1, cash_gate_selection: 1,
      member_insert: 1, membership_insert: 1, period_insert: 2, payment_insert: 1, settlement_insert: 1,
    });
    const recorded = await harness.admin`
      SELECT i.operation, i.resource_type, count(a.id)::int AS audits
      FROM private.idempotency_requests i
      LEFT JOIN private.audit_events a
        ON a.organization_id = i.organization_id AND a.resource_id = i.resource_id AND a.event_type = i.operation
      WHERE i.organization_id = ${orgA} AND (i.idempotency_key = 'ac1-register-statements-00001'
        OR i.idempotency_key = (SELECT resource_id::text FROM private.idempotency_requests
          WHERE organization_id = ${orgA} AND idempotency_key = 'ac1-register-statements-00001'))
      GROUP BY i.operation, i.resource_type ORDER BY i.operation`;
    expect(recorded).toEqual([
      { operation: 'member.register', resource_type: 'membership', audits: 1 },
      { operation: 'membership-period.create', resource_type: 'membership_period', audits: 1 },
    ]);
    expect(statements).not.toHaveProperty('identity_bind');
    expect(statements).not.toHaveProperty('identity_write');
    expect(statements).not.toHaveProperty('untraced');
  });

  it('replays a same-key registration from the selection without a replay statement or a write', async () => {
    const send = () => api('owner')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac1-register-replay-stmt-0001')
      .send({ siteId: siteOne, firstName: 'Replay', lastName: 'Statements', planId: paidPlan, startDate: '2026-01-31' })
      .expect(201);
    const first = await send();
    const before = await businessRowCounts(orgA);
    const { started } = await traceRegistration(async () => {
      const replayed = await send();
      expect(replayed.body).toEqual(first.body);
    });
    expect(started).toContain('cash_gate_selection');
    for (const absent of ['idempotency_replay', 'member_insert', 'membership_insert', 'period_insert', 'payment_insert'] as const) {
      expect(started).not.toContain(absent);
    }
    expect(await businessRowCounts(orgA)).toEqual(before);
  });

  it('denies a registration whose staff membership is revoked while it waits on the organization mutex', async () => {
    const before = await businessRowCounts(orgA);
    let announceLocked: () => void = () => {};
    let releaseLock: () => void = () => {};
    const locked = new Promise<void>((resolve) => { announceLocked = resolve; });
    const released = new Promise<void>((resolve) => { releaseLock = resolve; });
    const revocation = harness.admin.begin(async (tx) => {
      await tx.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 230026))', [orgA]);
      await tx.unsafe('UPDATE app.staff_memberships SET revoked_at = now() WHERE id = $1', [membershipA]);
      announceLocked();
      await released;
    });
    try {
      await locked;
      const pending = api('collector')
        .post('/members/register-and-collect')
        .set('Idempotency-Key', 'ac1-register-revoked-wait-001')
        .send({ siteId: siteOne, firstName: 'Revoked', lastName: 'Wait', planId: paidPlan })
        .then((response) => response);
      let waiting = false;
      try {
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const rows = await harness.observer!.unsafe("SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND usename = 'gymtrack_runtime' AND wait_event_type = 'Lock' AND wait_event = 'advisory'");
          if (Number(rows[0]?.count) > 0) { waiting = true; break; }
          // quarantine: #109 existing real-time sleep in test
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      } finally {
        releaseLock();
      }
      const response = await pending;
      await revocation;
      expect(waiting).toBe(true);
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('FORBIDDEN');
      expect(await businessRowCounts(orgA)).toEqual(before);
    } finally {
      releaseLock();
      await revocation.catch(() => undefined);
      await harness.admin`UPDATE app.staff_memberships SET revoked_at = NULL WHERE id = ${membershipA}`;
    }
  });

  it('isolates concurrent registrations by assigned staff using the same request key', async () => {
    const register = (token: string, firstName: string, lastName: string) => api(token)
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac1-register-collect-0000003')
      .send({ siteId: siteOne, firstName, lastName, planId: paidPlan })
      .expect(201);
    const [manager, collector] = await Promise.all([
      register('manager', 'Yasmine', 'Idrissi'),
      register('collector', 'Karim', 'Haddad'),
    ]);
    expect(manager.body.receipt).toMatchObject({ member: { firstName: 'Yasmine' }, amountMinor: '25000', exempt: false });
    expect(collector.body.receipt).toMatchObject({ member: { firstName: 'Karim' }, amountMinor: '25000', exempt: false });
    expect(manager.body.receipt.paymentId).not.toBe(collector.body.receipt.paymentId);
  });
});

describe('registration receipt lookup', () => {
  const receiptPath = '/members/register-and-collect/receipt';
  const readReceipt = (token: string, key: string, org = orgA) =>
    api(token, org).get(receiptPath).set('Idempotency-Key', key);
  const registerReceipt = (token: string, key: string, planId: string, firstName: string) =>
    api(token).post('/members/register-and-collect')
      .set('Idempotency-Key', key)
      .send({ siteId: siteOne, firstName, lastName: 'Reçu', planId }).expect(201);

  it.each([
    { kind: 'paid', planId: paidPlan, firstName: 'Amina', exempt: false },
    { kind: 'free', planId: freePlan, firstName: 'Yasmine', exempt: true },
  ])('returns the same $kind receipt and observes only the GET lookup', async ({ kind, planId, firstName, exempt }) => {
    const key = `receipt-get-${kind}-0000000001`;
    const previous = getActiveTelemetryRuntime();
    const observed: DatabaseOperationName[] = [];
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      async traceDatabaseOperation(operation, work) {
        observed.push(operation);
        return work(() => undefined);
      },
    });
    try {
      const created = await registerReceipt('owner', key, planId, firstName);
      const replayed = await registerReceipt('owner', key, planId, firstName);
      expect(replayed.body.receipt).toEqual(created.body.receipt);
      expect(created.body.receipt.exempt).toBe(exempt);
      expect(observed).not.toContain('registration_receipt_lookup');

      const before = await businessRowCounts(orgA);
      const found = await readReceipt('owner', key).expect(200);
      expect(found.body).toEqual({ status: 'found', receipt: created.body.receipt });
      expect(observed.filter(operation => operation === 'registration_receipt_lookup')).toHaveLength(1);
      const missing = await readReceipt('owner', 'receipt-get-unknown-00000001').expect(200);
      expect(missing.body).toEqual({ status: 'unconfirmed' });
      expect(observed.filter(operation => operation === 'registration_receipt_lookup')).toHaveLength(2);
      expect(await businessRowCounts(orgA)).toEqual(before);
    } finally {
      setActiveTelemetryRuntime(previous);
    }
  });

  it('returns unconfirmed for an existing paid registration with no payment', async () => {
    const key = 'receipt-get-existing-unpaid-0001';
    const memberId = id(8430);
    const membershipId = id(8431);
    const periodId = id(8432);
    await harness.admin.begin(async tx => {
      await tx`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
        VALUES (${memberId}, ${orgA}, ${siteOne}, 'Membre', 'Sans paiement', 'active')`;
      await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date)
        VALUES (${membershipId}, ${orgA}, ${siteOne}, ${memberId}, ${paidPlan}, '2026-01-01', '2026-01-31')`;
      await tx`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
          starts_on, ends_on_exclusive, due_date, price_minor, status)
        VALUES (${periodId}, ${orgA}, ${siteOne}, ${memberId}, ${membershipId},
          '2026-01-01', '2026-02-01', '2026-01-01', 25000, 'expected')`;
      await tx`INSERT INTO private.idempotency_requests(organization_id, actor_auth_user_id, operation,
          idempotency_key, request_hash, resource_type, resource_id)
        VALUES (${orgA}, ${f.atlasOwner}, 'member.register', ${key}, ${'0'.repeat(64)}, 'membership', ${membershipId})`;
    });
    const before = await businessRowCounts(orgA);
    const previous = getActiveTelemetryRuntime();
    const lookupCounts: number[] = [];
    let statements = 0;
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      countDatabaseStatement: () => { statements += 1; },
      async traceDatabaseOperation(operation, work) {
        const start = statements;
        const result = await work(() => undefined);
        if (operation === 'registration_receipt_lookup') lookupCounts.push(statements - start);
        return result;
      },
    });
    try {
      expect((await readReceipt('owner', key).expect(200)).body).toEqual({ status: 'unconfirmed' });
      expect((await readReceipt('owner', 'receipt-get-unpaid-missing-0001').expect(200)).body)
        .toEqual({ status: 'unconfirmed' });
      expect(lookupCounts).toEqual([2, 1]);
      expect(await businessRowCounts(orgA)).toEqual(before);
    } finally {
      setActiveTelemetryRuntime(previous);
    }
  });

  it('does not disclose the receipt to another actor or after the current site is removed', async () => {
    const key = 'receipt-get-collector-00000001';
    const created = await registerReceipt('collector', key, paidPlan, 'Karim');
    expect((await readReceipt('collector', key).expect(200)).body)
      .toEqual({ status: 'found', receipt: created.body.receipt });
    expect((await readReceipt('owner', key).expect(200)).body).toEqual({ status: 'unconfirmed' });
    await readReceipt('collector', key, f.rif).expect(403);
    await harness.admin`UPDATE app.site_assignments SET site_id = ${siteTwo} WHERE id = ${id(340)}`;
    try {
      expect((await readReceipt('collector', key).expect(404)).body).toEqual({
        statusCode: 404, error: 'Not Found', code: 'NOT_FOUND', message: 'Resource not found',
      });
      expect((await readReceipt('collector', 'receipt-get-unknown-00000002').expect(200)).body)
        .toEqual({ status: 'unconfirmed' });
    } finally {
      await harness.admin`UPDATE app.site_assignments SET site_id = ${siteOne} WHERE id = ${id(340)}`;
    }
  });
});

describe('receipt check before WhatsApp opens', () => {
  type Receipt = {
    membershipId: string; paymentId: string | null; member: { phone: string | null }; startDate: string; endDate: string;
  };
  let sequence = 0;
  const register = async (planId: string) => {
    sequence += 1;
    const created = await api('collector').post('/members/register-and-collect')
      .set('Idempotency-Key', `message-check-receipt-${String(sequence).padStart(4, '0')}`)
      .send({ siteId: siteOne, firstName: 'Imane', lastName: 'Recu', phone: '0601020377', planId, startDate: '2026-01-31' })
      .expect(201);
    return created.body.receipt as Receipt;
  };
  const shown = (receipt: Receipt, changes: Record<string, unknown> = {}) => ({
    purpose: 'receipt', phone: receipt.member.phone, paymentId: receipt.paymentId,
    startDate: receipt.startDate, endDate: receipt.endDate, ...changes,
  });
  const check = (token: string, receipt: Receipt, changes?: Record<string, unknown>, org = orgA) =>
    api(token, org).post(`/membership-deadlines/${receipt.membershipId}/message-check`).send(shown(receipt, changes));
  const expectNothingRead = (text: string) => {
    for (const value of ['601020377', '25000', '2026-01-31', '2026-02-27', 'cancelled', 'valid']) {
      expect(text).not.toContain(value);
    }
  };

  it('is ready for a paid and an exempt receipt and shows changed dates to a cashier', async () => {
    const paid = await register(paidPlan);
    const exempt = await register(freePlan);
    const before = await businessRowCounts(orgA);
    const ready = await check('collector', paid).expect(200);
    expect(ready.body).toEqual({ result: 'ready', phone: '+212601020377' });
    expect(ready.headers['cache-control']).toBe('private, no-store');
    expect(exempt.paymentId).toBeNull();
    expect((await check('collector', exempt).expect(200)).body).toEqual({ result: 'ready', phone: '+212601020377' });
    expect((await check('collector', paid, { phone: '+212601020300' }).expect(200)).body)
      .toEqual({ result: 'phone-changed', phone: '+212601020377' });
    expect((await check('collector', paid, { endDate: '2026-03-31' }).expect(200)).body).toEqual({
      result: 'details-changed', phone: '+212601020377',
      details: { purpose: 'receipt', status: 'valid', startDate: '2026-01-31', endDate: '2026-02-27' },
    });
    expect((await check('collector', paid, { paymentId: null }).expect(200)).body).toEqual({ result: 'details-hidden' });
    expect(await businessRowCounts(orgA)).toEqual(before);
  });

  it('tells a cashier only that something changed after the owner cancels the payment', async () => {
    const receipt = await register(paidPlan);
    const other = await register(paidPlan);
    expect((await check('collector', receipt, { paymentId: other.paymentId }).expect(200)).body)
      .toEqual({ result: 'details-hidden' });
    await harness.admin`INSERT INTO app.payment_reversals(organization_id, payment_id, reversed_by_auth_user_id, reason)
      VALUES (${orgA}, ${receipt.paymentId}, ${f.atlasOwner}, 'Synthetic correction')`;
    const cashier = await check('collector', receipt).expect(200);
    expect(cashier.body).toEqual({ result: 'details-hidden' });
    expectNothingRead(cashier.text);
    expect((await check('owner', receipt).expect(200)).body).toEqual({
      result: 'details-changed', phone: '+212601020377',
      details: { purpose: 'receipt', status: 'cancelled', startDate: '2026-01-31', endDate: '2026-02-27' },
    });
  });

  it('returns no phone, amount, date or state after the site, the right or the gym is lost', async () => {
    const receipt = await register(paidPlan);
    const denied = [
      await check('collector', receipt, {}, f.rif).expect(403),
      await check('revokedManager', receipt).expect(403),
      await check('limitedCollector', receipt).expect(404),
    ];
    await harness.admin`UPDATE app.site_assignments SET site_id = ${siteTwo} WHERE id = ${id(340)}`;
    try {
      denied.push(await check('collector', receipt).expect(404));
    } finally {
      await harness.admin`UPDATE app.site_assignments SET site_id = ${siteOne} WHERE id = ${id(340)}`;
    }
    for (const response of denied) expectNothingRead(response.text);
  });
});

describe('AC2 the PIN gate precedes every business write', () => {
  beforeAll(async () => {
    await harness.admin`
      INSERT INTO app.organization_cash_settings(organization_id, cash_pin_required) VALUES (${orgA}, true)`;
    await harness.admin`
      INSERT INTO private.staff_cash_pins(organization_id, auth_user_id) VALUES (${orgA}, ${id(11)})`;
    await harness.admin`
      INSERT INTO private.staff_cash_pin_verifiers(organization_id, auth_user_id, verifier)
      VALUES (${orgA}, ${id(11)}, ${await newVerifier('4321')})`;
  });

  it('demands a configured PIN before any business write', async () => {
    const before = await businessRowCounts(orgA);
    const result = await api('manager')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac2-register-no-pin-0000001')
      .send({ siteId: siteOne, firstName: 'Nadia', lastName: 'Cherkaoui', planId: paidPlan })
      .expect(409);
    expect(result.body.code).toBe('CASH_CODE_REQUIRED');
    expect(await businessRowCounts(orgA)).toEqual(before);
  });

  it('persists a wrong PIN failure while zero member, membership, period or payment rows exist', async () => {
    const before = await businessRowCounts(orgA);
    await api('owner')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac2-register-wrong-pin-000001')
      .send({ siteId: siteOne, firstName: 'Nadia', lastName: 'Cherkaoui', planId: paidPlan, pin: '9999' })
      .expect(403);
    const pins = await harness.admin`
      SELECT failures FROM private.staff_cash_pins
      WHERE organization_id = ${orgA} AND auth_user_id = ${id(11)}`;
    expect(Number(pins[0].failures)).toBe(1);
    expect(await businessRowCounts(orgA)).toEqual(before);
  });

  it('collects after the correct PIN and resets the failure counter', async () => {
    const result = await api('owner')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac2-register-good-pin-000001')
      .send({ siteId: siteOne, firstName: 'Nadia', lastName: 'Cherkaoui', planId: paidPlan, pin: '4321' })
      .expect(201);
    expect(result.body.receipt).toMatchObject({ amountMinor: '25000', exempt: false });
    const pins = await harness.admin`
      SELECT failures, blocked_until FROM private.staff_cash_pins
      WHERE organization_id = ${orgA} AND auth_user_id = ${id(11)}`;
    expect(Number(pins[0].failures)).toBe(0);
    expect(pins[0].blocked_until).toBeNull();
  });

  it('reads the PIN policy with the selection and locks the PIN before replay and insert', async () => {
    const { started, statements } = await traceRegistration(() => api('owner')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac2-register-statements-00001')
      .send({ siteId: siteOne, firstName: 'Nadia', lastName: 'Statements', planId: paidPlan, pin: '4321' })
      .expect(201));
    expect(started.slice(0, 8)).toEqual([
      'identity_write', 'identity_bind', 'credential_gate', 'organization_mutex',
      'customer_scope', 'cash_gate_selection', 'cash_pin_lock', 'member_insert',
    ]);
    expect(started).not.toContain('cash_pin_policy');
    expect(started).not.toContain('idempotency_replay');
    expect(statements).toMatchObject({ credential_gate: 1, cash_gate_selection: 1, cash_pin_lock: 1, period_insert: 2 });
  });

  it('persists a failed PIN on an atomic renewal with zero business rows', async () => {
    const before = await businessRowCounts(orgA);
    await api('owner')
      .post(`/membership-deadlines/${denialAgreement}/renewal`)
      .set('Idempotency-Key', 'ac2-renewal-wrong-pin-00001')
      .send({ planId: paidPlan, startDate: '2027-03-01', endDate: '2027-03-31', price: '250.00',
        collectCash: true, pin: '9999' })
      .expect(403);
    const pins = await harness.admin`
      SELECT failures FROM private.staff_cash_pins
      WHERE organization_id = ${orgA} AND auth_user_id = ${id(11)}`;
    expect(Number(pins[0].failures)).toBe(1);
    expect(await businessRowCounts(orgA)).toEqual(before);
  });

  it('counts concurrent wrong PINs exactly and locks on the fifth', async () => {
    await harness.admin`
      UPDATE private.staff_cash_pins SET failures = 0, blocked_until = NULL
      WHERE organization_id = ${orgA} AND auth_user_id = ${id(11)}`;
    const before = await businessRowCounts(orgA);
    const results = await Promise.all(Array.from({ length: 6 }, (_, index) => api('owner')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', `ac2-concurrent-wrong-pin-0000${index}`)
      .send({ siteId: siteOne, firstName: 'Nadia', lastName: 'Cherkaoui', planId: paidPlan, pin: '9999' })));
    const codes = results.map((result) => String(result.body.code)).sort((left, right) => left.localeCompare(right));
    expect(codes).toEqual(['CASH_CODE_INVALID', 'CASH_CODE_INVALID', 'CASH_CODE_INVALID', 'CASH_CODE_INVALID',
      'CASH_CODE_LOCKED', 'CASH_CODE_LOCKED']);
    const pins = await harness.admin`
      SELECT failures, blocked_until FROM private.staff_cash_pins
      WHERE organization_id = ${orgA} AND auth_user_id = ${id(11)}`;
    expect(pins[0].blocked_until).not.toBeNull();
    expect(await businessRowCounts(orgA)).toEqual(before);
    await harness.admin`
      UPDATE private.staff_cash_pins SET failures = 0, blocked_until = NULL
      WHERE organization_id = ${orgA} AND auth_user_id = ${id(11)}`;
  });
});

describe('register-and-collect replay and rollback on the real ledger', () => {
  const rifPlan = id(61);
  async function ledgerCounts(org: string) {
    const [settlements, commands, audits] = await Promise.all([
      harness.admin`SELECT count(*)::int AS n FROM app.period_settlements WHERE organization_id = ${org}`,
      harness.admin`SELECT count(*)::int AS n FROM private.idempotency_requests WHERE organization_id = ${org}`,
      harness.admin`SELECT count(*)::int AS n FROM private.audit_events WHERE organization_id = ${org}`,
    ]);
    return { ...await businessRowCounts(org), settlements: settlements[0].n as number,
      commands: commands[0].n as number, audits: audits[0].n as number };
  }
  const oneMore = (before: Awaited<ReturnType<typeof ledgerCounts>>) => ({
    customers: before.customers + 1, memberships: before.memberships + 1, periods: before.periods + 1,
    payments: before.payments + 1, settlements: before.settlements + 1,
    commands: before.commands + 2, audits: before.audits + 2,
  });

  it('replays concurrent same-key retries once, refuses a changed payload and keeps a second tenant apart', async () => {
    const key = 'ledger-replay-concurrent-0001';
    const atlasBefore = await ledgerCounts(orgA);
    const rifBefore = await ledgerCounts(f.rif);
    const retry = () => api('owner')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', key)
      .send({ siteId: siteOne, firstName: 'Rachid', lastName: 'Tazi', planId: paidPlan, pin: '4321' });
    const [first, second, third, rif] = await Promise.all([
      retry(), retry(), retry(),
      api('dualManager', f.rif)
        .post('/members/register-and-collect')
        .set('Idempotency-Key', key)
        .send({ siteId: f.rifOnly, firstName: 'Rachid', lastName: 'Tazi', planId: rifPlan }),
    ]);
    expect([first.status, second.status, third.status, rif.status]).toEqual([201, 201, 201, 201]);
    expect(second.body).toEqual(first.body);
    expect(third.body).toEqual(first.body);
    expect(await harness.admin`SELECT member_code::text AS code FROM app.customers
      WHERE organization_id = ${orgA} AND first_name = 'Rachid' AND last_name = 'Tazi'`)
      .toEqual([{ code: first.body.member.memberCode }]);
    expect(first.body.receipt.member.memberCode).toBe(first.body.member.memberCode);
    expect(first.body.receipt).toMatchObject({ amountMinor: '25000', exempt: false, site: { id: siteOne } });
    expect(rif.body.receipt).toMatchObject({ amountMinor: '25000', exempt: false, site: { id: f.rifOnly } });
    expect(rif.body.receipt.paymentId).not.toBe(first.body.receipt.paymentId);
    expect(await ledgerCounts(orgA)).toEqual(oneMore(atlasBefore));
    expect(await ledgerCounts(f.rif)).toEqual(oneMore(rifBefore));

    const changed = await api('owner')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', key)
      .send({ siteId: siteOne, firstName: 'Rachid', lastName: 'Tazi', planId: quarterPlan, pin: '4321' })
      .expect(409);
    expect(changed.body.code).toBe('BUSINESS_CONFLICT');
    expect(await ledgerCounts(orgA)).toEqual(oneMore(atlasBefore));
  });

  it('leaves no partial registration when any write fails and lets the same key succeed once afterwards', async () => {
    const key = 'ledger-rollback-every-write-01';
    const body = { siteId: siteOne, firstName: 'Imane', lastName: 'Fassi', planId: paidPlan, pin: '4321' };
    const before = await ledgerCounts(orgA);
    await harness.admin`CREATE FUNCTION private.fail_registration_write()
      RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
      BEGIN
        RAISE EXCEPTION 'injected registration failure';
      END; $$`;
    const writes = [
      ['app.customers', 'true'],
      ['app.memberships', 'true'],
      ['app.membership_periods', 'true'],
      ['private.idempotency_requests', `NEW.operation = 'membership-period.create'`],
      ['app.payments', 'true'],
      ['app.period_settlements', 'true'],
      ['private.idempotency_requests', `NEW.operation = 'member.register'`],
    ] as const;
    try {
      for (const [table, condition] of writes) {
        await harness.admin.unsafe(`CREATE TRIGGER fail_registration_write AFTER INSERT ON ${table}
          FOR EACH ROW WHEN (${condition}) EXECUTE FUNCTION private.fail_registration_write()`);
        try {
          const failed = await api('owner').post('/members/register-and-collect')
            .set('Idempotency-Key', key).send(body).expect(500);
          expect(failed.body.code).toBe('INTERNAL_ERROR');
        } finally {
          await harness.admin.unsafe(`DROP TRIGGER fail_registration_write ON ${table}`);
        }
        expect({ table, counts: await ledgerCounts(orgA) }).toEqual({ table, counts: before });
      }
    } finally {
      await harness.admin`DROP FUNCTION private.fail_registration_write()`;
    }
    const recovered = await api('owner').post('/members/register-and-collect')
      .set('Idempotency-Key', key).send(body).expect(201);
    const replayed = await api('owner').post('/members/register-and-collect')
      .set('Idempotency-Key', key).send(body).expect(201);
    expect(replayed.body).toEqual(recovered.body);
    expect(await ledgerCounts(orgA)).toEqual(oneMore(before));
  });
});

describe('AC3 free plans never write a payment', () => {
  it('registers a free member with an exempt period and a zero receipt', async () => {
    const before = await businessRowCounts(orgA);
    const result = await api('owner')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac3-register-free-00000001')
      .send({ siteId: siteOne, firstName: 'Gratuit', lastName: 'Membre', planId: freePlan, pin: '9999' })
      .expect(201);
    expect(result.body.receipt).toMatchObject({
      paymentId: null, exempt: true, amountMinor: '0', plan: { id: freePlan },
    });
    const after = await businessRowCounts(orgA);
    expect(after).toEqual({
      customers: before.customers + 1, memberships: before.memberships + 1,
      periods: before.periods + 1, payments: before.payments,
    });
    const periods = await harness.admin`
      SELECT status, exempt_reason, price_minor::text AS price_minor FROM app.membership_periods
      WHERE organization_id = ${orgA} AND membership_id = ${result.body.membership.id}`;
    expect(periods).toEqual([{ status: 'exempt', exempt_reason: 'Free plan', price_minor: '0' }]);
  });
});

describe('AC4 renewal options and atomic renewal', () => {
  it('reports a late renewal anchored on the site-local day', async () => {
    const [today] = await harness.admin`
      SELECT (now() AT TIME ZONE (SELECT timezone FROM app.sites WHERE id = ${siteOne}))::date::text AS d`;
    const result = await api('owner').get(`/membership-deadlines/${lateAgreementTwo}/renewal`).expect(200);
    expect(result.body).toMatchObject({
      start: today.d, isLate: true, expiredOn: '2026-11-01', defaultStart: today.d,
      contiguousStart: '2026-11-02', todayStart: today.d, planId: paidPlan,
    });
    expect(Array.isArray(result.body.plans)).toBe(true);
    const mensuel = (result.body.plans as Array<Record<string, unknown>>).find((plan) => plan.id === paidPlan);
    expect(mensuel).toMatchObject({ months: 1, price: '250.00' });
    const collectorOptions = await api('collector').get(`/membership-deadlines/${lateAgreementTwo}/renewal`).expect(200);
    expect(collectorOptions.body).toMatchObject({ start: today.d, isLate: true });
  });

  it('reports an early renewal anchored on the day after coverage', async () => {
    const result = await api('owner').get(`/membership-deadlines/${earlyAgreement}/renewal`).expect(200);
    expect(result.body).toMatchObject({
      start: '2099-02-01', isLate: false, expiredOn: null, defaultStart: '2099-02-01',
      contiguousStart: '2099-02-01', planId: paidPlan,
    });
  });

  it('keeps the legacy renewal contract without an Idempotency-Key', async () => {
    const before = await businessRowCounts(orgA);
    const [today] = await harness.admin`
      SELECT (now() AT TIME ZONE (SELECT timezone FROM app.sites WHERE id = ${siteOne}))::date::text AS d`;
    const expectedEnd = addCalendarDays(calendarAnniversary(today.d, 1), -1);
    const result = await api('owner')
      .post(`/membership-deadlines/${lateAgreementTwo}/renewal`)
      .send({ planId: paidPlan, startDate: today.d, endDate: expectedEnd, price: '250.00' })
      .expect(201);
    expect(Object.keys(result.body).sort()).toEqual(['id', 'periodId']);
    expect(await businessRowCounts(orgA)).toEqual({
      customers: before.customers, memberships: before.memberships + 1,
      periods: before.periods + 1, payments: before.payments,
    });
    const periods = await harness.admin`
      SELECT status, exempt_reason FROM app.membership_periods
      WHERE organization_id = ${orgA} AND membership_id = ${result.body.id}`;
    expect(periods).toEqual([{ status: 'expected', exempt_reason: null }]);

    const replay = await api('owner')
      .post(`/membership-deadlines/${lateAgreementTwo}/renewal`)
      .send({ planId: paidPlan, startDate: today.d, endDate: expectedEnd, price: '250.00' })
      .expect(201);
    expect(replay.body).toEqual(result.body);
    expect(await businessRowCounts(orgA)).toEqual({
      customers: before.customers, memberships: before.memberships + 1,
      periods: before.periods + 1, payments: before.payments,
    });
  });

  it('collects an atomic renewal with a PIN and replays the same receipt', async () => {
    await harness.admin`
      INSERT INTO private.staff_cash_pins(organization_id, auth_user_id) VALUES (${orgA}, ${collector})`;
    await harness.admin`
      INSERT INTO private.staff_cash_pin_verifiers(organization_id, auth_user_id, verifier)
      VALUES (${orgA}, ${collector}, ${await newVerifier('4321')})`;

    const before = await businessRowCounts(orgA);
    const body = { planId: paidPlan, startDate: '2099-02-01', endDate: '2099-02-28', price: '250.00', collectCash: true, pin: '4321' };
    const first = await api('collector')
      .post(`/membership-deadlines/${earlyAgreement}/renewal`)
      .set('Idempotency-Key', 'ac4-renewal-collect-0000001')
      .send(body)
      .expect(201);
    expect(Object.keys(first.body).sort()).toEqual(['id', 'periodId', 'receipt']);
    expect(first.body.receipt).toMatchObject({
      membershipId: first.body.id,
      exempt: false, amountMinor: '25000', currency: 'MAD', nextPaymentDate: '2099-02-28',
      member: { id: earlyCustomer }, startDate: '2099-02-01', endDate: '2099-02-28',
    });
    expect(await businessRowCounts(orgA)).toEqual({
      customers: before.customers, memberships: before.memberships + 1,
      periods: before.periods + 1, payments: before.payments + 1,
    });

    const retry = await api('collector')
      .post(`/membership-deadlines/${earlyAgreement}/renewal`)
      .set('Idempotency-Key', 'ac4-renewal-collect-0000001')
      .send(body)
      .expect(201);
    expect(retry.body).toEqual(first.body);
    const otherKey = await api('collector')
      .post(`/membership-deadlines/${earlyAgreement}/renewal`)
      .set('Idempotency-Key', 'ac4-renewal-collect-0000002')
      .send(body)
      .expect(201);
    expect(otherKey.body.id).toBe(first.body.id);
    expect(await businessRowCounts(orgA)).toEqual({
      customers: before.customers, memberships: before.memberships + 1,
      periods: before.periods + 1, payments: before.payments + 1,
    });
  });

  it('renews onto a free plan with an exempt period and no payment', async () => {
    const before = await businessRowCounts(orgA);
    const result = await api('owner')
      .post(`/membership-deadlines/${lateAgreementThree}/renewal`)
      .set('Idempotency-Key', 'ac4-renewal-free-00000001')
      .send({ planId: freePlan, startDate: '2099-03-02', endDate: '2099-04-01', price: '0.00', collectCash: true })
      .expect(201);
    expect(result.body.receipt).toMatchObject({ paymentId: null, exempt: true, amountMinor: '0' });
    const periods = await harness.admin`
      SELECT status, exempt_reason FROM app.membership_periods
      WHERE organization_id = ${orgA} AND membership_id = ${result.body.id}`;
    expect(periods).toEqual([{ status: 'exempt', exempt_reason: 'Free plan' }]);
    expect(await businessRowCounts(orgA)).toEqual({
      customers: before.customers, memberships: before.memberships + 1,
      periods: before.periods + 1, payments: before.payments,
    });
  });

  it('keeps the request key distinct from the one-renewal guard', async () => {
    const before = await businessRowCounts(orgA);
    const firstBody = { planId: paidPlan, startDate: '2026-12-01', endDate: '2026-12-31', price: '250.00',
      collectCash: true, pin: '4321' };
    const first = await api('owner')
      .post(`/membership-deadlines/${keyAgreementOne}/renewal`)
      .set('Idempotency-Key', 'ac4-key-shared-00000001')
      .send(firstBody)
      .expect(201);
    expect(first.body.receipt).toMatchObject({ amountMinor: '25000', exempt: false });
    const originalPaymentId = first.body.receipt.paymentId as string;
    expect(await businessRowCounts(orgA)).toEqual({
      customers: before.customers, memberships: before.memberships + 1,
      periods: before.periods + 1, payments: before.payments + 1,
    });

    const sameKeyOtherMembership = await api('owner')
      .post(`/membership-deadlines/${keyAgreementTwo}/renewal`)
      .set('Idempotency-Key', 'ac4-key-shared-00000001')
      .send(firstBody)
      .expect(409);
    expect(sameKeyOtherMembership.body.code).toBe('BUSINESS_CONFLICT');

    const sameKeyOtherBody = await api('owner')
      .post(`/membership-deadlines/${keyAgreementOne}/renewal`)
      .set('Idempotency-Key', 'ac4-key-shared-00000001')
      .send({ ...firstBody, startDate: '2027-01-01', endDate: '2027-01-31' })
      .expect(409);
    expect(sameKeyOtherBody.body.code).toBe('BUSINESS_CONFLICT');

    const otherKeySameMembership = await api('owner')
      .post(`/membership-deadlines/${keyAgreementOne}/renewal`)
      .set('Idempotency-Key', 'ac4-key-shared-00000003')
      .send(firstBody)
      .expect(201);
    expect(otherKeySameMembership.body.id).toBe(first.body.id);
    expect(otherKeySameMembership.body.receipt).toEqual(first.body.receipt);
    expect(await businessRowCounts(orgA)).toEqual({
      customers: before.customers, memberships: before.memberships + 1,
      periods: before.periods + 1, payments: before.payments + 1,
    });

    const [concurrentOne, concurrentTwo] = await Promise.all([
      api('owner')
        .post(`/membership-deadlines/${keyAgreementTwo}/renewal`)
        .set('Idempotency-Key', 'ac4-key-shared-00000004')
        .send({ planId: paidPlan, startDate: '2027-02-01', endDate: '2027-02-28', price: '250.00',
          collectCash: true, pin: '4321' }),
      api('owner')
        .post(`/membership-deadlines/${keyAgreementTwo}/renewal`)
        .set('Idempotency-Key', 'ac4-key-shared-00000004')
        .send({ planId: paidPlan, startDate: '2027-02-01', endDate: '2027-02-28', price: '250.00',
          collectCash: true, pin: '4321' }),
    ]);
    expect(concurrentOne.status).toBe(201);
    expect(concurrentTwo.status).toBe(201);
    expect(concurrentTwo.body).toEqual(concurrentOne.body);
    expect(await businessRowCounts(orgA)).toEqual({
      customers: before.customers, memberships: before.memberships + 2,
      periods: before.periods + 2, payments: before.payments + 2,
    });

    await api('owner')
      .post(`/payments/${originalPaymentId}/reversals`)
      .set('Idempotency-Key', 'ac4-key-reverse-0000001')
      .send({ reason: 'Erreur de saisie', pin: '4321' })
      .expect(201);
    const settlements = await harness.admin`
      SELECT id FROM app.period_settlements WHERE payment_id = ${originalPaymentId}`;
    expect(settlements).toEqual([]);

    const afterReversal = await api('owner')
      .post(`/membership-deadlines/${keyAgreementOne}/renewal`)
      .set('Idempotency-Key', 'ac4-key-shared-00000001')
      .send(firstBody)
      .expect(201);
    expect(afterReversal.body.receipt).toMatchObject({
      paymentId: originalPaymentId, exempt: false, amountMinor: '25000',
    });

    await api('owner')
      .post('/payments')
      .set('Idempotency-Key', 'ac4-key-recollect-000001')
      .send({ periodId: first.body.periodId, amountMinor: '25000', pin: '4321' })
      .expect(201);
    const afterRecollection = await api('owner')
      .post(`/membership-deadlines/${keyAgreementOne}/renewal`)
      .set('Idempotency-Key', 'ac4-key-shared-00000001')
      .send(firstBody)
      .expect(201);
    expect(afterRecollection.body.receipt).toMatchObject({
      paymentId: originalPaymentId, exempt: false, amountMinor: '25000',
    });
    expect(await businessRowCounts(orgA)).toEqual({
      customers: before.customers, memberships: before.memberships + 2,
      periods: before.periods + 2, payments: before.payments + 3,
    });
  });

  it('does not let a bound key renew a second membership through its guard', async () => {
    const before = await businessRowCounts(orgA);
    const secondBody = { planId: paidPlan, startDate: '2027-02-01', endDate: '2027-02-28', price: '250.00',
      collectCash: true, pin: '4321' };
    const result = await api('owner')
      .post(`/membership-deadlines/${keyAgreementTwo}/renewal`)
      .set('Idempotency-Key', 'ac4-key-shared-00000001')
      .send(secondBody)
      .expect(409);
    expect(result.body.code).toBe('BUSINESS_CONFLICT');
    expect(await businessRowCounts(orgA)).toEqual(before);
  });

  it('binds a fresh key resolved through the guard and blocks its reuse', async () => {
    const before = await businessRowCounts(orgA);
    const firstBody = { planId: paidPlan, startDate: '2026-12-01', endDate: '2026-12-31', price: '250.00',
      collectCash: true, pin: '4321' };
    const replayed = await api('owner')
      .post(`/membership-deadlines/${keyAgreementOne}/renewal`)
      .set('Idempotency-Key', 'ac4-key-fresh-00000001')
      .send(firstBody)
      .expect(201);
    expect(replayed.body.receipt).toMatchObject({ amountMinor: '25000', exempt: false });
    const bindings = await harness.admin`
      SELECT resource_id FROM private.idempotency_requests
      WHERE organization_id = ${orgA} AND operation = 'membership-renew.request'
        AND idempotency_key = 'ac4-key-fresh-00000001'`;
    expect(bindings.map((row) => row.resource_id)).toEqual([replayed.body.id]);
    await api('owner')
      .post(`/membership-deadlines/${keyAgreementTwo}/renewal`)
      .set('Idempotency-Key', 'ac4-key-fresh-00000001')
      .send({ planId: paidPlan, startDate: '2027-02-01', endDate: '2027-02-28', price: '250.00',
        collectCash: true, pin: '4321' })
      .expect(409);
    expect(await businessRowCounts(orgA)).toEqual(before);
  });
});

describe('AC5 conflicts, denials and clean rollbacks', () => {
  it('refuses an inactive or foreign plan with zero rows written', async () => {
    const before = await businessRowCounts(orgA);
    await api('owner')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac5-register-inactive-000001')
      .send({ siteId: siteOne, firstName: 'Rejeté', lastName: 'Plan', planId: inactivePlan, pin: '4321' })
      .expect(409);
    await api('owner')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac5-register-foreign-000001')
      .send({ siteId: siteOne, firstName: 'Rejeté', lastName: 'Plan', planId: id(61), pin: '4321' })
      .expect(409);
    expect(await businessRowCounts(orgA)).toEqual(before);
  });

  it('refuses an overlapping renewal with zero orphan rows', async () => {
    const before = await businessRowCounts(orgA);
    const result = await api('owner')
      .post(`/membership-deadlines/${overlapSource}/renewal`)
      .set('Idempotency-Key', 'ac5-renewal-overlap-000001')
      .send({ planId: paidPlan, startDate: '2026-11-20', endDate: '2026-12-19', price: '250.00' })
      .expect(409);
    expect(result.body.code).toBe('BUSINESS_CONFLICT');
    const memberships = await harness.admin`
      SELECT count(*)::int AS n FROM app.memberships WHERE customer_id = ${overlapCustomer}`;
    expect(memberships[0].n).toBe(2);
    expect(await businessRowCounts(orgA)).toEqual(before);
  });

  it('denies revoked staff, unassigned sites, missing grants and suspended organizations', async () => {
    const before = await businessRowCounts(orgA);
    await api('revokedManager')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac5-register-revoked-0000001')
      .send({ siteId: siteOne, firstName: 'Revoque', lastName: 'Staff', planId: paidPlan })
      .expect(403);
    await api('manager')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac5-register-unassigned-00001')
      .send({ siteId: siteTwo, firstName: 'Hors', lastName: 'Site', planId: paidPlan, pin: '4321' })
      .expect(403);
    await api('limitedCollector')
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac5-register-nogrant-0000001')
      .send({ siteId: siteOne, firstName: 'Sans', lastName: 'Grant', planId: paidPlan })
      .expect(403);
    await customerApiClient(app, orgA)('suspendedOwner', suspendedOrg)
      .post('/members/register-and-collect')
      .set('Idempotency-Key', 'ac5-register-suspended-00001')
      .send({ siteId: f.suspendedSite, firstName: 'Suspendu', lastName: 'Org', planId: id(62), pin: '4321' })
      .expect(409);
    await api('collector')
      .post(`/membership-deadlines/${id(72)}/renewal`)
      .set('Idempotency-Key', 'ac5-renewal-foreign-0000001')
      .send({ planId: paidPlan, startDate: '2026-12-01', endDate: '2027-01-01', price: '250.00', collectCash: true, pin: '4321' })
      .expect(404);
    expect(await businessRowCounts(orgA)).toEqual(before);
  });

  it('denies renewals for revoked staff, unassigned sites and a missing plans.read grant', async () => {
    const before = await businessRowCounts(orgA);
    const body = { planId: paidPlan, startDate: '2027-03-01', endDate: '2027-03-31', price: '250.00' };
    await api('revokedManager')
      .post(`/membership-deadlines/${denialAgreement}/renewal`)
      .set('Idempotency-Key', 'ac5-renewal-revoked-0000001')
      .send(body)
      .expect(403);
    await api('revokedManager')
      .post(`/membership-deadlines/${denialAgreement}/renewal`)
      .set('Idempotency-Key', 'ac5-renewal-revoked-0000002')
      .send({ ...body, collectCash: true, pin: '4321' })
      .expect(403);
    await api('manager')
      .post(`/membership-deadlines/${id(71)}/renewal`)
      .set('Idempotency-Key', 'ac5-renewal-unassigned-0001')
      .send(body)
      .expect(404);
    await api('noPlansCollector')
      .post(`/membership-deadlines/${denialAgreement}/renewal`)
      .set('Idempotency-Key', 'ac5-renewal-noplans-000001')
      .send({ ...body, collectCash: true, pin: '4321' })
      .expect(403);
    await api('noPlansCollector')
      .get(`/membership-deadlines/${denialAgreement}/renewal`)
      .expect(403);
    expect(await businessRowCounts(orgA)).toEqual(before);
  });
});

describe('registration default start date', () => {
  it('starts a Casablanca membership on the current day at 23:30, not the next one', async () => {
    await harness.admin`UPDATE app.sites SET timezone = 'Africa/Casablanca' WHERE id = ${siteOne}`;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime('2026-12-31T23:30:00.000Z');
    try {
      const result = await api('owner')
        .post('/members/register-and-collect')
        .set('Idempotency-Key', 'clock-register-free-00000001')
        .send({ siteId: siteOne, firstName: 'Minuit', lastName: 'Membre', planId: freePlan })
        .expect(201);
      expect(result.body.membership.startDate).toBe('2026-12-31');
    } finally {
      vi.useRealTimers();
      await harness.admin`UPDATE app.sites SET timezone = 'America/Sao_Paulo' WHERE id = ${siteOne}`;
    }
  });
});

describe('deadline lateness at the site local midnight', () => {
  it('lists an amount as late only once its due date has ended, in the list and in the CSV export', async () => {
    const [site, customer, membership, period] = [id(9600), id(9601), id(9602), id(9603)];
    const [{ minutes }] = await harness.admin<{ minutes: number }[]>`
      SELECT (extract(hour FROM now() AT TIME ZONE 'UTC') * 60
        + extract(minute FROM now() AT TIME ZONE 'UTC'))::int AS minutes`;
    const zone = (offset: number) => `TST${offset < 0 ? '+' : '-'}${[Math.floor(Math.abs(offset) / 60), Math.abs(offset) % 60]
      .map((part) => String(part).padStart(2, '0')).join(':')}`;
    const beforeOffset = ((1435 - minutes + 720) % 1440) - 720;
    const beforeMidnight = zone(beforeOffset);
    const afterMidnight = zone(beforeOffset + 10);
    const localClock = async (timezone: string) => (await harness.admin<{ day: string; time: string }[]>`
      SELECT (now() AT TIME ZONE ${timezone})::date::text AS day,
        to_char(now() AT TIME ZONE ${timezone}, 'HH24:MI') AS time`)[0];
    const dueClock = await localClock(beforeMidnight);
    expect(dueClock.time).toMatch(/^23:5/);
    expect((await localClock(afterMidnight)).time).toMatch(/^00:0/);

    await harness.admin`INSERT INTO app.sites(id, organization_id, name, timezone)
      VALUES (${site}, ${orgA}, 'Minuit', ${beforeMidnight})`;
    await harness.admin`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
      VALUES (${customer}, ${orgA}, ${site}, 'Minuit', 'Echeance', 'active')`;
    await harness.admin`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date)
      VALUES (${membership}, ${orgA}, ${site}, ${customer}, ${paidPlan}, ${dueClock.day}::date,
        (${dueClock.day}::date + interval '1 month' - interval '1 day')::date)`;
    await harness.admin`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor)
      VALUES (${period}, ${orgA}, ${site}, ${customer}, ${membership}, ${dueClock.day}::date,
        (${dueClock.day}::date + interval '1 month')::date, ${dueClock.day}::date, 25000)`;
    const [member] = await harness.admin`SELECT member_code::text AS code FROM app.customers WHERE id = ${customer}`;
    const overdue = () => api('owner').get(`/membership-deadlines?view=overdue&siteId=${site}`).expect(200);
    const exported = () => api('owner').get(`/membership-deadlines/export?view=overdue&siteId=${site}`).expect(200);

    expect((await overdue()).body.items).toEqual([]);
    expect((await exported()).text).not.toContain('Minuit Echeance');

    await harness.admin`UPDATE app.sites SET timezone = ${afterMidnight} WHERE id = ${site}`;
    expect((await overdue()).body.items).toEqual([
      expect.objectContaining({
        periodId: period, date: dueClock.day, paymentState: 'overdue',
        memberNumber: expect.stringMatching(/^GT-\d{6,}$/) as string, memberCode: member.code,
      }),
    ]);
    const csv = (await exported()).text;
    expect(csv).toContain(`"Minuit Echeance";"${member.code}";`);
    expect(csv).not.toContain('GT-');
    expect(csv).toContain(`"${dueClock.day}";"En retard"`);
  });
});

describe('stored but unactivated plans.read on the renewal routes', () => {
  let partialApp: INestApplication;

  beforeAll(async () => {
    const partialRollout = new RbacRolloutState(
      registerActions.filter((action) => action !== 'plans.read'),
    );
    const module = await Test.createTestingModule({
      controllers: [MembersController, MembershipDeadlinesController, CashCommandController],
      providers: [
        SupabaseJwtGuard,
        realCredentialGateProvider(harness.database),
        { provide: SupabaseJwtService, useValue: { verify: verifySyntheticCustomerJwt } },
        { provide: DatabaseService, useValue: harness.database },
        { provide: RbacRolloutState, useValue: partialRollout },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            SUPABASE_URL: 'https://auth.example.test',
            SUPABASE_PUBLISHABLE_KEY: 'test-key',
          }),
        },
        MembersReadService,
        MembersWriteService,
        RegisterAndCollectService,
        MembershipDeadlinesService,
        RenewalService,
        CashCommandService,
      ],
    }).compile();
    partialApp = module.createNestApplication();
    await partialApp.init();
  }, 120000);

  afterAll(async () => {
    if (partialApp) await partialApp.close();
  });

  it('denies a custom role whose stored plans.read the deployment never activated', async () => {
    const before = await businessRowCounts(orgA);
    await customerApiClient(partialApp, orgA)('collector', orgA)
      .post(`/membership-deadlines/${denialAgreement}/renewal`)
      .set('Idempotency-Key', 'ac5-renewal-unactivated-01')
      .send({ planId: paidPlan, startDate: '2027-03-01', endDate: '2027-03-31', price: '250.00',
        collectCash: true, pin: '4321' })
      .expect(403);
    await customerApiClient(partialApp, orgA)('collector', orgA)
      .get(`/membership-deadlines/${denialAgreement}/renewal`)
      .expect(403);
    expect(await businessRowCounts(orgA)).toEqual(before);
  });
});
