import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import {
  customerFixture,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const repoRoot = resolve(import.meta.dirname, '../../..');
const repairSql = readFileSync(
  resolve(repoRoot, 'supabase/migrations/20261223014539_repair_owner_membership_identity.sql'),
  'utf8',
);
const previewSql = readFileSync(
  resolve(repoRoot, 'docs/owner-identity-repair-preview.sql'),
  'utf8',
);
const previewCountsSql = previewSql.split('-- 2. Private operator recovery IDs')[0]!;

const id = (n: number) => `00000000-0000-4000-8615-${String(n).padStart(12, '0')}`;

let harness: CustomerPostgresHarness;

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
});

afterAll(async () => {
  await harness?.close();
});

describe('owner identity repair migration and former+current collector attribution (#615)', () => {
  it('previews and repairs only exact 3-column links, skips unsourced/filled, leaves ambiguous untouched, is idempotent, and blocks duplicate staff emails', async () => {
    const admin = harness.admin;

    const orgExact = id(101);
    const userExact = id(102);
    const memExact = id(103);
    const appExact = id(104);
    const opExact = id(105);

    const orgPartialFill = id(201);
    const userPartialFill = id(202);
    const memPartialFill = id(203);
    const appPartialFill = id(204);
    const opPartialFill = id(205);

    const orgNoSource = id(301);
    const userNoSource = id(302);
    const memNoSource = id(303);

    const orgAmbig = id(401);
    const userAmbig = id(402);
    const memAmbig = id(403);
    const appAmbig = id(404);
    const opAmbig = id(405);

    const orgSecond = id(501);
    const memSecond = id(502);

    await admin`INSERT INTO auth.users (id) VALUES
      (${userExact}), (${userPartialFill}), (${userNoSource}), (${userAmbig})`;

    await admin`INSERT INTO app.organizations (id, name, slug, status) VALUES
      (${orgExact}, 'Exact Repair Gym', 'exact-repair-gym-615', 'active'),
      (${orgPartialFill}, 'Partial Fill Gym', 'partial-fill-gym-615', 'active'),
      (${orgNoSource}, 'No Source Gym', 'no-source-gym-615', 'active'),
      (${orgAmbig}, 'Ambiguous Gym', 'ambiguous-gym-615', 'active'),
      (${orgSecond}, 'Second Gym', 'second-gym-615', 'active')`;

    await admin`INSERT INTO app.staff_memberships
      (id, organization_id, auth_user_id, role, display_name, contact_email) VALUES
      (${memExact}, ${orgExact}, ${userExact}, 'owner', NULL, NULL),
      (${memPartialFill}, ${orgPartialFill}, ${userPartialFill}, 'owner', 'Keep Existing Name', NULL),
      (${memNoSource}, ${orgNoSource}, ${userNoSource}, 'owner', NULL, NULL),
      (${memAmbig}, ${orgAmbig}, ${userAmbig}, 'owner', NULL, NULL),
      (${memSecond}, ${orgSecond}, ${userExact}, 'manager', NULL, NULL)`;

    await admin`INSERT INTO private.demo_requests
      (id, full_name, email, phone, gym_name, status, decision_version, decided_at, decided_by_auth_user_id, idempotency_key_hash, request_fingerprint) VALUES
      (${appExact}, 'Amina Owner', 'amina.owner@example.test', '+212600000615', 'Exact Repair Gym', 'approved', 1, now(), ${customerFixture.platformOnly}, '1111111111111111111111111111111111111111111111111111111111111111', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
      (${appPartialFill}, 'Different App Name', 'partial.owner@example.test', '+212600000616', 'Partial Fill Gym', 'approved', 1, now(), ${customerFixture.platformOnly}, '2222222222222222222222222222222222222222222222222222222222222222', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
      (${appAmbig}, 'Ambiguous Owner', 'ambig.owner@example.test', '+212600000617', 'Ambiguous Gym', 'approved', 1, now(), ${customerFixture.platformOnly}, '3333333333333333333333333333333333333333333333333333333333333333', 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc')`;

    await admin`INSERT INTO private.provisioning_operations
      (id, application_id, claimed_decision_version, organization_id, reserved_principal_id, auth_user_id, membership_id, status, stage, attempt, fence) VALUES
      (${opExact}, ${appExact}, 1, ${orgExact}, ${userExact}, ${userExact}, ${memExact}, 'finalized', 'finalized', 1, 1),
      (${opPartialFill}, ${appPartialFill}, 1, ${orgPartialFill}, ${userPartialFill}, ${userPartialFill}, ${memPartialFill}, 'finalized', 'finalized', 1, 1),
      (${opAmbig}, ${appAmbig}, 1, ${orgAmbig}, ${userAmbig}, ${userAmbig}, ${id(999)}, 'finalized', 'finalized', 1, 1)`;

    const [beforeCounts] = await admin.unsafe(previewCountsSql);
    expect(Number(beforeCounts.to_repair)).toBe(2);
    expect(Number(beforeCounts.ambiguous)).toBeGreaterThanOrEqual(1);
    expect(Number(beforeCounts.skipped)).toBeGreaterThanOrEqual(1);

    await admin.unsafe(repairSql);

    const rows = await admin`SELECT id, display_name, contact_email
      FROM app.staff_memberships
      WHERE id IN (${memExact}, ${memPartialFill}, ${memNoSource}, ${memAmbig}, ${memSecond})`;
    const byId = new Map(rows.map((r) => [r.id as string, r]));

    expect(byId.get(memExact)).toMatchObject({
      display_name: 'Amina Owner',
      contact_email: 'amina.owner@example.test',
    });
    expect(byId.get(memPartialFill)).toMatchObject({
      display_name: 'Keep Existing Name',
      contact_email: 'partial.owner@example.test',
    });
    expect(byId.get(memNoSource)).toMatchObject({ display_name: null, contact_email: null });
    expect(byId.get(memAmbig)).toMatchObject({ display_name: null, contact_email: null });
    expect(byId.get(memSecond)).toMatchObject({ display_name: null, contact_email: null });

    const [afterCounts] = await admin.unsafe(previewCountsSql);
    expect(Number(afterCounts.to_repair)).toBe(0);
    await admin.unsafe(repairSql);
    const [exactAfter] = await admin`SELECT display_name, contact_email FROM app.staff_memberships WHERE id = ${memExact}`;
    expect(exactAfter).toMatchObject({ display_name: 'Amina Owner', contact_email: 'amina.owner@example.test' });

    const [dupCheck] = await harness.database.withIdentity(userExact, async (tx) => {
      await tx.execute(`SELECT set_config('gymtrack.staff_admin_organization_id', '${orgExact}', true)`);
      return tx.execute(`SELECT private.staff_email_has_membership('AMINA.OWNER@EXAMPLE.TEST') AS taken`);
    });
    expect(dupCheck?.taken).toBe(true);
  });

  it('shows a collector with both a revoked and an active membership once with the active identity and exact total (AC-03)', async () => {
    const admin = harness.admin;
    const { atlas, atlasOwner, atlasOne } = customerFixture;
    const rehireUser = id(601);
    const revokedMem = id(602);
    const activeMem = id(603);
    const customerId = id(604);
    const planId = id(605);
    const membershipId = id(606);
    const periodId = id(607);
    const paymentId = id(608);

    await admin`INSERT INTO auth.users (id) VALUES (${rehireUser})`;
    await admin`INSERT INTO app.staff_memberships
      (id, organization_id, auth_user_id, role, display_name, contact_email, created_at, revoked_at) VALUES
      (${revokedMem}, ${atlas}, ${rehireUser}, 'manager', 'Old Name', 'old.rehire@atlas.test', now() - interval '30 days', now() - interval '10 days'),
      (${activeMem}, ${atlas}, ${rehireUser}, 'manager', 'Current Name', 'current.rehire@atlas.test', now() - interval '1 day', NULL)`;

    await admin`INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, status)
      VALUES (${customerId}, ${atlas}, ${atlasOne}, 'Rehire', 'Member', 'active')`;
    await admin`INSERT INTO app.membership_plans (id, organization_id, name, duration_months, price, currency, is_active)
      VALUES (${planId}, ${atlas}, 'Plan 615', 1, 500.00, 'MAD', true)`;
    await admin`INSERT INTO app.memberships (id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status, price_minor, interval_months, currency, calendar_rule_id)
      VALUES (${membershipId}, ${atlas}, ${atlasOne}, ${customerId}, ${planId}, '2026-01-01', '2030-01-01', 'active', 50000, 1, 'MAD', 'calendar_anniversary_v1')`;
    await admin`INSERT INTO app.membership_periods (id, organization_id, site_id, customer_id, membership_id, starts_on, ends_on_exclusive, due_date, price_minor, status)
      VALUES (${periodId}, ${atlas}, ${atlasOne}, ${customerId}, ${membershipId}, '2026-01-01', '2026-02-01', '2026-01-01', 50000, 'expected')`;
    await admin`INSERT INTO app.payments (id, organization_id, membership_period_id, collected_site_id, amount_minor, recorded_by_auth_user_id, received_at, recorded_at)
      VALUES (${paymentId}, ${atlas}, ${periodId}, ${atlasOne}, 50000, ${rehireUser}, now(), now())`;

    const summary = await new FinancialReadService(harness.database, RbacRolloutState.disabled())
      .summary({ id: atlasOwner }, atlas);

    const matching = summary.collectors.filter(
      (c) => 'collectorId' in c && c.collectorId === rehireUser,
    );
    expect(matching).toHaveLength(1);
    expect(matching[0]).toMatchObject({
      kind: 'staff',
      collectorId: rehireUser,
      displayName: 'Current Name',
      email: 'current.rehire@atlas.test',
      role: 'manager',
      deactivated: false,
      today: { count: 1, netAmountMinor: '50000', reversedCount: 0, reversedAmountMinor: '0' },
    });
  });
});
