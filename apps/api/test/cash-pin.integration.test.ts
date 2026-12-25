import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { CashCommandController } from '../src/payments/cash-command.controller.js';
import { CashCommandService } from '../src/payments/cash-command.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { MeController } from '../src/me/me.controller.js';
import { MeService } from '../src/me/me.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { StaffController } from '../src/staff/staff.controller.js';
import { StaffReadService } from '../src/staff/staff-read.service.js';
import { StaffWriteService } from '../src/staff/staff-write.service.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import { newVerifier } from '../src/payments/cash-code.js';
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

const collectActions = ['payments.collect', 'periods.read', 'memberships.read', 'members.read'] as const;
const rollout = new RbacRolloutState([...collectActions]);

const orgA = f.atlas;
const orgB = f.rif;
const collector = id(80);
const limitedCollector = id(81);
const roleA = id(320);
const roleNoCollect = id(321);
const roleB = id(322);
const membershipA = id(330);
const membershipNoCollect = id(331);
const membershipB = id(332);
const agreementA = id(360);
const agreementATwo = id(361);
const agreementB = id(362);
const periodA = id(310);
const periodATwo = id(311);
const periodB = id(313);

let harness: CustomerPostgresHarness;
let app: INestApplication;
const api = (token = 'owner', org = orgA) => customerApiClient(app, orgA)(token, org);
const patch = (token: string, path: string, org = orgA) =>
  customerApiClient(app, orgA)(token, org).patch(path);

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  await harness.admin`
    INSERT INTO auth.users VALUES (${collector}), (${limitedCollector})`;
  await harness.admin`
    INSERT INTO app.staff_roles(id, organization_id, name) VALUES
      (${roleA}, ${orgA}, 'Caissier'),
      (${roleNoCollect}, ${orgA}, 'Lecteur'),
      (${roleB}, ${orgB}, 'Caissier B')`;
  await harness.admin`
    INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
    SELECT x.role::uuid, x.key FROM (VALUES
      (${roleA}, 'payments.collect'), (${roleA}, 'periods.read'),
      (${roleA}, 'memberships.read'), (${roleA}, 'members.read'),
      (${roleNoCollect}, 'periods.read'),
      (${roleB}, 'payments.collect'), (${roleB}, 'periods.read'),
      (${roleB}, 'memberships.read'), (${roleB}, 'members.read')
    ) AS x(role, key)`;
  await harness.admin`
    INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id) VALUES
      (${membershipA}, ${orgA}, ${collector}, NULL, ${roleA}),
      (${membershipNoCollect}, ${orgA}, ${limitedCollector}, NULL, ${roleNoCollect}),
      (${membershipB}, ${orgB}, ${collector}, NULL, ${roleB})`;
  await harness.admin`
    INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
      (${id(340)}, ${orgA}, ${membershipA}, ${f.atlasOne}),
      (${id(341)}, ${orgB}, ${membershipB}, ${f.rifOnly})`;
  await harness.admin`
    INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date) VALUES
      (${agreementA}, ${orgA}, ${f.atlasOne}, ${id(50)}, ${id(60)}, '2020-01-01', '2029-12-31'),
      (${agreementATwo}, ${orgA}, ${f.atlasTwo}, ${id(51)}, ${id(60)}, '2020-01-01', '2029-12-31'),
      (${agreementB}, ${orgB}, ${f.rifOnly}, ${id(52)}, ${id(61)}, '2020-01-01', '2029-12-31')`;
  await harness.admin`
    INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id, starts_on, ends_on_exclusive, due_date, price_minor) VALUES
      (${periodA}, ${orgA}, ${f.atlasOne}, ${id(50)}, ${agreementA}, '2020-01-01', '2020-02-01', '2020-01-01', 25000),
      (${periodATwo}, ${orgA}, ${f.atlasTwo}, ${id(51)}, ${agreementATwo}, '2020-01-01', '2020-02-01', '2020-01-01', 25000),
      (${periodB}, ${orgB}, ${f.rifOnly}, ${id(52)}, ${agreementB}, '2020-01-01', '2020-02-01', '2020-01-01', 25000)`;
  await harness.admin`
    INSERT INTO app.organization_cash_settings(organization_id, cash_pin_required) VALUES (${orgA}, true)`;

  const module = await Test.createTestingModule({
    controllers: [CashCommandController, StaffController, MeController],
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
      {
        provide: PlatformAdminService,
        useValue: { isEligible: async () => false },
      },
      StaffReadService,
      StaffWriteService,
      MeService,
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

describe('organization cash PIN policy', () => {
  it('stores the Owner toggle and denies every non-Owner write', async () => {
    const result = await patch('owner', '/payments/cash-pin-policy')
      .send({ cashPinRequired: true })
      .expect(200);
    expect(result.body).toEqual({ cashPinRequired: true });
    await patch('manager', '/payments/cash-pin-policy')
      .send({ cashPinRequired: false })
      .expect(403);
    await patch('collector', '/payments/cash-pin-policy')
      .send({ cashPinRequired: false })
      .expect(403);
    expect(
      await harness.admin`SELECT cash_pin_required FROM app.organization_cash_settings
        WHERE organization_id = ${orgA}`,
    ).toEqual([{ cash_pin_required: true }]);
  });

  it('keeps the settings row read-only for staff under the restricted runtime', async () => {
    await harness.database.withIdentityWrite(collector, async (tx) => {
      const updated = await tx.execute(
        sql`UPDATE app.organization_cash_settings SET cash_pin_required = false WHERE organization_id = ${orgA}`,
      );
      expect(updated).toEqual([]);
    });
    const rejection = harness.database
      .withIdentityWrite(collector, async (tx) =>
        tx.execute(
          sql`INSERT INTO app.organization_cash_settings (organization_id, cash_pin_required)
            VALUES (${orgB}, true)`,
        ),
      )
      .then(() => {
        throw new Error('Expected the settings insert to be denied');
      }, (error: unknown) => error);
    expectDatabaseCode(await rejection, '42501');
  });
});

describe('staff cash collection with the 4-digit PIN', () => {
  beforeAll(async () => {
    await harness.admin`
      INSERT INTO private.staff_cash_pins(organization_id, auth_user_id)
      VALUES (${orgA}, ${collector})`;
    await harness.admin`
      INSERT INTO private.staff_cash_pin_verifiers(organization_id, auth_user_id, verifier)
      VALUES (${orgA}, ${collector}, ${await newVerifier('4321')})`;
  });

  it('hides the caller PIN and verifier while their credential gate is closed', async () => {
    const visible = () => harness.database.withIdentity(collector, async (tx) => {
      const [row] = await tx.execute(sql`
        SELECT (SELECT count(*)::int FROM private.staff_cash_pins WHERE organization_id = ${orgA}) AS pins,
          (SELECT count(*)::int FROM private.staff_cash_pin_verifiers WHERE organization_id = ${orgA}) AS verifiers`);
      return row;
    });
    expect(await visible()).toEqual({ pins: 1, verifiers: 1 });
    await harness.admin`
      INSERT INTO private.credential_gates(auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before)
      VALUES (${collector}, 1, 'change_required', ${orgA}, now(), now() + interval '72 hours', now())`;
    try {
      expect(await visible()).toEqual({ pins: 0, verifiers: 0 });
    } finally {
      await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${collector}`;
    }
  });

  it('collects without a PIN while the organization toggle is off', async () => {
    const result = await api('collector', orgB)
      .post('/payments')
      .set('Idempotency-Key', 'cash-ac1-collect-without-pin-1')
      .send({ periodId: periodB, amountMinor: '25000' })
      .expect(201);
    expect(result.body.amountMinor).toBe('25000');
  });

  it('requires the PIN when the toggle is on, and persists every failure', async () => {
    await api('collector')
      .post('/payments')
      .set('Idempotency-Key', 'cash-ac2-collect-no-pin-00001')
      .send({ periodId: periodA, amountMinor: '25000' })
      .expect(409);
    for (let attempt = 1; attempt <= 5; attempt++) {
      await api('collector')
        .post('/payments')
        .set('Idempotency-Key', `cash-ac2-collect-wrong-pin-00${attempt}`)
        .send({ periodId: periodA, amountMinor: '25000', pin: '0000' })
        .expect(attempt === 5 ? 429 : 403);
    }
    const pins = await harness.admin`SELECT failures, blocked_until FROM private.staff_cash_pins
      WHERE organization_id = ${orgA} AND auth_user_id = ${collector}`;
    expect(pins).toHaveLength(1);
    expect(Number(pins[0].failures)).toBe(5);
    expect(pins[0].blocked_until).not.toBeNull();
    expect(
      await harness.admin`SELECT id FROM app.payments WHERE membership_period_id = ${periodA}`,
    ).toEqual([]);
  });

  it('collects with the valid PIN and settles the period', async () => {
    await harness.admin`UPDATE private.staff_cash_pins SET failures=0, blocked_until=NULL
      WHERE organization_id=${orgA} AND auth_user_id=${collector}`;
    const result = await api('collector')
      .post('/payments')
      .set('Idempotency-Key', 'cash-ac2-collect-valid-pin-0001')
      .send({ periodId: periodA, amountMinor: '25000', pin: '4321' })
      .expect(201);
    expect(
      await harness.admin`SELECT id FROM app.period_settlements WHERE membership_period_id = ${periodA}`,
    ).toHaveLength(1);
    const reversal = await api('collector')
      .post(`/payments/${result.body.id as string}/reversals`)
      .set('Idempotency-Key', 'cash-ac4-collect-reversal-001')
      .send({ reason: 'Should not be allowed', pin: '4321' })
      .expect(403);
    expect(reversal.body.code).toBe('FORBIDDEN');
  });

  it('fails closed for unassigned sites, missing grants and suspended organizations', async () => {
    const unassignedSite = await api('collector')
      .post('/payments')
      .set('Idempotency-Key', 'cash-ac5-unassigned-site-000001')
      .send({ periodId: periodATwo, amountMinor: '25000', pin: '4321' });
    expect(unassignedSite.status).toBe(404);
    await api('limitedCollector')
      .post('/payments')
      .set('Idempotency-Key', 'cash-ac5-missing-grant-000001')
      .send({ periodId: periodATwo, amountMinor: '25000' })
      .expect(403);
    await api('revokedManager')
      .post('/payments')
      .set('Idempotency-Key', 'cash-ac5-revoked-membership-01')
      .send({ periodId: periodA, amountMinor: '25000' })
      .expect(403);
    await api('suspendedOwner', f.suspendedOrg)
      .post('/payments')
      .set('Idempotency-Key', 'cash-ac5-suspended-org-00001')
      .send({ periodId: id(312), amountMinor: '25000' })
      .expect(409);
  });

  it('never admits a payments.collect holder to the reversal table', async () => {
    const [payment] = await harness.admin`SELECT id FROM app.payments WHERE organization_id = ${orgA} LIMIT 1`;
    expect(payment?.id).toBeDefined();
    const rejection = harness.database
      .withIdentityWrite(collector, async (tx) =>
        tx.execute(
          sql`INSERT INTO app.payment_reversals (organization_id, payment_id, reversed_by_auth_user_id, reason)
            VALUES (${orgA}, ${payment.id}, ${collector}, 'RLS probe')`,
        ),
      )
      .then(() => {
        throw new Error('Expected the reversal insert to be denied');
      }, (error: unknown) => error);
    expectDatabaseCode(await rejection, '42501');
  });
});

describe('Owner cash PIN reset', () => {
  it('clears only the selected organization PIN and stays Owner-only', async () => {
    await harness.admin`DELETE FROM private.staff_cash_pins WHERE auth_user_id = ${collector}`;
    await harness.admin`
      INSERT INTO private.staff_cash_pins(organization_id, auth_user_id)
      VALUES (${orgA}, ${collector}), (${orgB}, ${collector})`;
    await harness.admin`
      INSERT INTO private.staff_cash_pin_verifiers(organization_id, auth_user_id, verifier)
      VALUES (${orgA}, ${collector}, ${await newVerifier('4321')}),
        (${orgB}, ${collector}, ${await newVerifier('4321')})`;
    const target = await harness.admin`SELECT id FROM app.staff_memberships
      WHERE organization_id = ${orgA} AND auth_user_id = ${collector}`;
    await api('manager')
      .post(`/staff/${target[0].id as string}/cash-pin/reset`)
      .expect(403);
    const result = await api('owner')
      .post(`/staff/${target[0].id as string}/cash-pin/reset`)
      .expect(200);
    expect(result.body).toEqual({ reset: true });
    const remaining = await harness.admin`SELECT organization_id FROM private.staff_cash_pins
      WHERE auth_user_id = ${collector}`;
    expect(remaining).toEqual([{ organization_id: orgB }]);
    await api('owner')
      .post(`/staff/${membershipB}/cash-pin/reset`)
      .expect(404);
  });
});

describe('me context cash PIN state', () => {
  it('reports the toggle and the caller PIN per organization', async () => {
    await harness.admin`DELETE FROM private.staff_cash_pins WHERE auth_user_id = ${collector}`;
    await harness.admin`
      INSERT INTO private.staff_cash_pins(organization_id, auth_user_id)
      VALUES (${orgA}, ${collector}), (${orgB}, ${collector})`;
    await harness.admin`
      INSERT INTO private.staff_cash_pin_verifiers(organization_id, auth_user_id, verifier)
      VALUES (${orgA}, ${collector}, ${await newVerifier('4321')}),
        (${orgB}, ${collector}, ${await newVerifier('4321')})`;
    const context = await customerApiClient(app, orgA)('collector', orgA)
      .get('/v1/me/context')
      .expect(200);
    const organizations = context.body.organizations as Array<Record<string, unknown>>;
    const atlas = organizations.find((organization) => organization.id === orgA);
    const rif = organizations.find((organization) => organization.id === orgB);
    expect(atlas).toMatchObject({ cashPinRequired: true, hasCashPin: true });
    expect(rif).toMatchObject({ cashPinRequired: false, hasCashPin: true });
    expect(organizations.every((organization) =>
      typeof organization.cashPinRequired === 'boolean' && typeof organization.hasCashPin === 'boolean',
    )).toBe(true);
  });
});
