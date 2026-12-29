import { ConfigService } from '@nestjs/config';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import {
  MembershipPeriodsController,
  PaymentsController,
} from '../src/payments/financial.controller.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { FinancialWriteService } from '../src/payments/financial-write.service.js';
import { cashierRolePreset } from '../src/staff-roles/cashier-role-preset.js';
import {
  customerFixture,
  expectDatabaseCode,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import {
  buildRbacTestApp,
  forbiddenBody,
  inactiveBody,
  memberApi,
  notFoundBody,
} from './support/member-rbac-support.js';

/**
 * GYM-93 — action-specific custom-role enforcement on the five financial
 * routes.
 *
 * The five financial operations are bound to the canonical catalogue actions:
 * the period reads to `periods.read`, the receipt reads to `payments.read`
 * with the `periods.read` co-grant, and the period generation to
 * `periods.generate` with the `periods.read`, `memberships.read` and
 * `members.read` co-grants (apps/api/src/payments/financial-read.service.ts,
 * apps/api/src/payments/financial-write.service.ts and
 * docs/payment-periods.md). The database half is the forward RLS branch in
 * supabase/migrations/20261019220000_financial_permissions.sql, which admits a
 * live custom membership that holds the exact grant at a live site assignment.
 *
 * The co-grants are not decoration. A receipt is read through the membership
 * period it settles, the reported state is derived from that period's
 * settlement, and a reversal is reported through the receipt. A missing grant
 * must therefore never degrade into an empty list, a false "unpaid" state, a
 * false absent reversal or a 404: it is a 403 FORBIDDEN, and a denied write
 * persists no period, no idempotency receipt and no audit event.
 *
 * The suite covers the three remaining groups of the issue's definition of
 * done, each in the custom-role context of this slice:
 *
 *   - Concurrency. Two different idempotency keys generate the same coverage of
 *     the same agreement under one custom role holding `periods.generate`,
 *     `periods.read`, `memberships.read` and `members.read`. Exactly one
 *     succeeds; the other is refused by the coverage exclusion with a 409
 *     BUSINESS_CONFLICT, the coverage is not duplicated, and the losing call
 *     leaves no second period, no idempotency receipt and no audit row.
 *   - The financial snapshot. The created period carries the agreement's
 *     captured price, interval, calendar rule and currency, never the current
 *     plan's terms. A later change of the plan's price or duration reprices
 *     neither the agreement nor the period it already produced.
 *   - The trigger invariants. The coverage validation
 *     (`private.validate_membership_period`) and the agreement snapshot
 *     (`private.sync_membership_payment_snapshot`) triggers still hold for a
 *     custom role: a coverage that conflicts with the agreement is refused with
 *     23514, and once a period exists an attempt to change the agreement's
 *     plan, dates, price, interval or calendar rule is refused by the
 *     immutable-coverage trigger. Both refusals are integrity refusals, never a
 *     permission refusal (42501) and never a silent success.
 *
 * This is the restricted PostgreSQL acceptance of the coordinated GYM-93
 * revision. It runs in the isolated PostgreSQL job (`pnpm test:database`, the
 * database-validation CircleCI job), which starts a disposable loopback
 * cluster inside the job container; it never touches a shared database. It
 * requires that revision to contain, together:
 *   - the API route bindings of GYM-93 (financial-read.service.ts and
 *     financial-write.service.ts),
 *   - GYM-92's `memberships.read` and `memberships.update` branches
 *     (supabase/migrations/20261019200000_membership_permissions.sql), because
 *     the trigger `private.validate_membership_period` reads app.memberships
 *     under the caller's RLS context, and because the immutable-coverage
 *     trigger is only reachable by a caller the memberships UPDATE policy
 *     admits, and
 *   - GYM-93's forward RLS branch
 *     (supabase/migrations/20261019220000_financial_permissions.sql).
 */
const {
  atlas,
  rif,
  suspendedOrg,
  atlasOne,
  atlasTwo,
  rifOnly,
  suspendedSite,
  atlasOwner,
  atlasManager,
} = customerFixture;

// Dedicated synthetic identities for this suite, outside the shared fixture.
const uPeriodsRead = id(300);
const uPaymentsRead = id(301);
const uPaymentsOnly = id(302);
const uGenerate = id(303);
const uGeneratePartial = id(304);
const uRevoked = id(305);
const uGrantRemoved = id(306);
const uSiteRemoved = id(307);
const uSuspended = id(308);
const uForeign = id(309);
const uZeroSite = id(310);
const uNoGrant = id(311);
/** Holds `memberships.update` as well: it must reach the coverage triggers. */
const uCoverage = id(312);

const rolePeriodsRead = id(320);
const rolePaymentsRead = id(321);
const rolePaymentsOnly = id(322);
const roleGenerate = id(323);
const roleGeneratePartial = id(324);
const roleRevoked = id(325);
const roleGrantRemoved = id(326);
const roleSiteRemoved = id(327);
const roleSuspended = id(328);
const roleNoGrant = id(329);
const roleForeign = id(330);
const roleCoverage = id(331);

const mPeriodsRead = id(340);
const mPaymentsRead = id(341);
const mPaymentsOnly = id(342);
const mGenerate = id(343);
const mGeneratePartial = id(344);
const mRevoked = id(345);
const mGrantRemoved = id(346);
const mSiteRemoved = id(347);
const mSuspended = id(348);
const mForeign = id(349);
const mZeroSite = id(350);
const mNoGrant = id(351);
const mCoverage = id(352);

// Owned synthetic business rows: two organizations, two Atlas sites plus one
// Rif site, so every boundary has a row on the far side.
const customerAtlasOne = id(400);
const customerAtlasTwo = id(401);
const customerRifOnly = id(402);
const customerSuspended = id(403);

const membershipAtlasOne = id(410);
const membershipAtlasTwo = id(411);
const membershipRifOnly = id(412);
const membershipSuspended = id(413);

/** Period of membershipAtlasOne: settled, so it reports the derived 'paid'. */
const periodAtlasOne = id(420);
/** Period of membershipAtlasTwo: reversed, so it reports no current settlement. */
const periodAtlasTwo = id(421);
/** Period of the Rif agreement: another tenant's coverage. */
const periodRifOnly = id(422);

const paymentAtlasOne = id(430);
const paymentAtlasTwo = id(431);
const reversalAtlasTwo = id(440);

const financialActions = new RbacRolloutState([
  'periods.read',
  'periods.generate',
  'payments.read',
  'members.read',
  'memberships.read',
]);
/** The deployed default: nothing activated. */
const disabledRollout = new RbacRolloutState();

/**
 * A 409 body, used where the data itself conflicts with the request.
 *
 * A refused coverage is a business conflict, not a denial: the caller was
 * authorized, the second period of the same coverage simply does not exist.
 */
const businessConflictBody = {
  statusCode: 409,
  error: 'Conflict',
  code: 'BUSINESS_CONFLICT',
  message: 'Operation conflicts with current data',
};

let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;
/** The activated deployment: every financial action is enabled. */
let app: INestApplication;
/** The deployed default: nothing activated. */
let disabledApp: INestApplication;

const jwtUsers: Record<string, string> = {
  periodsRead: uPeriodsRead,
  paymentsRead: uPaymentsRead,
  paymentsOnly: uPaymentsOnly,
  generate: uGenerate,
  generatePartial: uGeneratePartial,
  revoked: uRevoked,
  grantRemoved: uGrantRemoved,
  siteRemoved: uSiteRemoved,
  suspended: uSuspended,
  foreign: uForeign,
  zeroSite: uZeroSite,
  noGrant: uNoGrant,
  coverage: uCoverage,
  owner: atlasOwner,
  manager: atlasManager,
};
const verifyJwt = async (token: string) => {
  const userId = jwtUsers[token];
  if (!userId) throw new Error('Invalid synthetic JWT');
  return { id: userId };
};

const api = memberApi;

let sequence = 9000;
const idempotencyKey = () => `gym93-financial-${sequence++}`;

async function buildApp(
  rollout: RbacRolloutState,
  db: DatabaseService = database,
): Promise<INestApplication> {
  const module = await Test.createTestingModule({
    controllers: [MembershipPeriodsController, PaymentsController],
    providers: [
      SupabaseJwtGuard,
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      realCredentialGateProvider(db),
      { provide: RbacRolloutState, useValue: rollout },
      {
        provide: FinancialReadService,
        useValue: new FinancialReadService(db, rollout),
      },
      {
        provide: FinancialWriteService,
        useValue: new FinancialWriteService(db, rollout),
      },
    ],
  }).compile();
  const target = module.createNestApplication();
  await target.init();
  return target;
}

/** Row ids visible to a principal, straight from the restricted runtime. */
async function visibleIds(
  authUserId: string,
  relation: 'app.membership_periods' | 'app.payments' | 'app.period_settlements' | 'app.payment_reversals',
): Promise<string[]> {
  const rows = await database.withIdentity(authUserId, (tx) =>
    tx.execute(sql`SELECT id FROM ${sql.raw(relation)} ORDER BY id`),
  );
  return rows.map((row) => (row as { id: string }).id);
}

async function countPeriods(membershipId: string): Promise<number> {
  const rows = await admin`SELECT count(*)::int AS count
    FROM app.membership_periods WHERE membership_id = ${membershipId}`;
  return Number(rows[0]?.count ?? 0);
}

async function countIdempotencyReceipts(key: string): Promise<number> {
  const rows = await admin`SELECT count(*)::int AS count
    FROM private.idempotency_requests WHERE idempotency_key = ${key}`;
  return Number(rows[0]?.count ?? 0);
}

async function countAuditEvents(resourceId: string): Promise<number> {
  const rows = await admin`SELECT count(*)::int AS count
    FROM private.audit_events
    WHERE resource_id = ${resourceId} AND event_type = 'membership-period.create'`;
  return Number(rows[0]?.count ?? 0);
}

async function countAuditEventsByActor(actorId: string): Promise<number> {
  const rows = await admin`SELECT count(*)::int AS count
    FROM private.audit_events WHERE actor_auth_user_id = ${actorId}`;
  return Number(rows[0]?.count ?? 0);
}

/** The period creations one actor recorded, whichever resource they concern. */
async function countPeriodCreateAudits(actorId: string): Promise<number> {
  const rows = await admin`SELECT count(*)::int AS count
    FROM private.audit_events
    WHERE actor_auth_user_id = ${actorId} AND event_type = 'membership-period.create'`;
  return Number(rows[0]?.count ?? 0);
}

/** The agreement's captured financial terms, straight from the row. */
async function agreementTerms(membershipId: string) {
  const rows = await admin`SELECT price_minor, interval_months, calendar_rule_id, currency
    FROM app.memberships WHERE id = ${membershipId}`;
  return rows[0] as {
    price_minor: string;
    interval_months: number;
    calendar_rule_id: string;
    currency: string;
  };
}

/** The plan's current terms, for contrast with the agreement's captured ones. */
async function planTerms(planId: string) {
  const rows = await admin`SELECT price, duration_months
    FROM app.membership_plans WHERE id = ${planId}`;
  return rows[0] as { price: string; duration_months: number };
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  admin = harness.admin;
  database = harness.database;

  await admin`INSERT INTO auth.users VALUES
    (${uPeriodsRead}),(${uPaymentsRead}),(${uPaymentsOnly}),(${uGenerate}),
    (${uGeneratePartial}),(${uRevoked}),(${uGrantRemoved}),(${uSiteRemoved}),
    (${uSuspended}),(${uForeign}),(${uZeroSite}),(${uNoGrant}),(${uCoverage})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
    (${rolePeriodsRead},${atlas},'Periods desk',1),
    (${rolePaymentsRead},${atlas},'Receipts desk',1),
    (${rolePaymentsOnly},${atlas},'Receipts only desk',1),
    (${roleGenerate},${atlas},'Coverage desk',1),
    (${roleGeneratePartial},${atlas},'Partial coverage desk',1),
    (${roleRevoked},${atlas},'Revocable desk',1),
    (${roleGrantRemoved},${atlas},'Grant removable desk',1),
    (${roleSiteRemoved},${atlas},'Site removable desk',1),
    (${roleSuspended},${suspendedOrg},'Suspended coverage desk',1),
    (${roleNoGrant},${atlas},'No financial grants',1),
    (${roleForeign},${rif},'Rif desk',1),
    (${roleCoverage},${atlas},'Coverage trigger desk',1)`;
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
    (${rolePeriodsRead},'periods.read'),
    (${rolePaymentsRead},'periods.read'),
    (${rolePaymentsRead},'payments.read'),
    (${rolePaymentsOnly},'payments.read'),
    (${roleGenerate},'periods.read'),
    (${roleGenerate},'periods.generate'),
    (${roleGenerate},'memberships.read'),
    (${roleGenerate},'members.read'),
    (${roleGeneratePartial},'periods.read'),
    (${roleGeneratePartial},'periods.generate'),
    (${roleRevoked},'periods.read'),
    (${roleRevoked},'payments.read'),
    (${roleGrantRemoved},'periods.read'),
    (${roleSiteRemoved},'periods.read'),
    (${roleSiteRemoved},'periods.generate'),
    (${roleSiteRemoved},'memberships.read'),
    (${roleSiteRemoved},'members.read'),
    (${roleSuspended},'periods.read'),
    (${roleSuspended},'periods.generate'),
    (${roleSuspended},'memberships.read'),
    (${roleSuspended},'members.read'),
    (${roleNoGrant},'members.read'),
    (${roleNoGrant},'memberships.read'),
    (${roleForeign},'periods.read'),
    (${roleForeign},'payments.read'),
    (${roleCoverage},'periods.read'),
    (${roleCoverage},'periods.generate'),
    (${roleCoverage},'memberships.read'),
    (${roleCoverage},'memberships.update'),
    (${roleCoverage},'members.read')`;
  // Custom-role staff carry role IS NULL and a custom_role_id (the expand shape).
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id) VALUES
    (${mPeriodsRead},${atlas},${uPeriodsRead},NULL,${rolePeriodsRead}),
    (${mPaymentsRead},${atlas},${uPaymentsRead},NULL,${rolePaymentsRead}),
    (${mPaymentsOnly},${atlas},${uPaymentsOnly},NULL,${rolePaymentsOnly}),
    (${mGenerate},${atlas},${uGenerate},NULL,${roleGenerate}),
    (${mGeneratePartial},${atlas},${uGeneratePartial},NULL,${roleGeneratePartial}),
    (${mRevoked},${atlas},${uRevoked},NULL,${roleRevoked}),
    (${mGrantRemoved},${atlas},${uGrantRemoved},NULL,${roleGrantRemoved}),
    (${mSiteRemoved},${atlas},${uSiteRemoved},NULL,${roleSiteRemoved}),
    (${mSuspended},${suspendedOrg},${uSuspended},NULL,${roleSuspended}),
    (${mForeign},${rif},${uForeign},NULL,${roleForeign}),
    (${mZeroSite},${atlas},${uZeroSite},NULL,${rolePeriodsRead}),
    (${mNoGrant},${atlas},${uNoGrant},NULL,${roleNoGrant}),
    (${mCoverage},${atlas},${uCoverage},NULL,${roleCoverage})`;
  await admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
    (${id(360)},${atlas},${mPeriodsRead},${atlasOne}),
    (${id(361)},${atlas},${mPaymentsRead},${atlasOne}),
    (${id(362)},${atlas},${mPaymentsRead},${atlasTwo}),
    (${id(363)},${atlas},${mPaymentsOnly},${atlasOne}),
    (${id(364)},${atlas},${mGenerate},${atlasOne}),
    (${id(365)},${atlas},${mGeneratePartial},${atlasOne}),
    (${id(366)},${atlas},${mRevoked},${atlasOne}),
    (${id(367)},${atlas},${mGrantRemoved},${atlasOne}),
    (${id(368)},${atlas},${mSiteRemoved},${atlasTwo}),
    (${id(369)},${suspendedOrg},${mSuspended},${suspendedSite}),
    (${id(370)},${rif},${mForeign},${rifOnly}),
    (${id(371)},${atlas},${mNoGrant},${atlasOne}),
    (${id(372)},${atlas},${mCoverage},${atlasOne})`;
  // uZeroSite deliberately holds no site assignment: a site-scoped action with
  // no assigned site must see nothing and write nothing. uNoGrant holds a site
  // assignment and can read the agreement, but no financial action at all.
  // uCoverage holds the same financial grants as uGenerate plus
  // memberships.update, so it can reach the agreement triggers and be refused
  // by them.

  // Owned synthetic business fixture: two organizations, two Atlas sites.
  await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,status) VALUES
    (${customerAtlasOne},${atlas},${atlasOne},'Ledger','One','active'),
    (${customerAtlasTwo},${atlas},${atlasTwo},'Ledger','Two','active'),
    (${customerRifOnly},${rif},${rifOnly},'Rif','Ledger','active'),
    (${customerSuspended},${suspendedOrg},${suspendedSite},'Suspended','Ledger','active')`;
  await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date) VALUES
    (${membershipAtlasOne},${atlas},${atlasOne},${customerAtlasOne},${id(60)},'2026-01-15','2026-12-31'),
    (${membershipAtlasTwo},${atlas},${atlasTwo},${customerAtlasTwo},${id(60)},'2026-01-15','2026-12-31'),
    (${membershipRifOnly},${rif},${rifOnly},${customerRifOnly},${id(61)},'2026-01-15','2026-12-31'),
    (${membershipSuspended},${suspendedOrg},${suspendedSite},${customerSuspended},${id(62)},'2026-01-15','2026-12-31')`;
  await admin`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status) VALUES
    (${periodAtlasOne},${atlas},${atlasOne},${customerAtlasOne},${membershipAtlasOne},'2026-01-15','2026-02-15','2026-01-15',25000,'expected'),
    (${periodAtlasTwo},${atlas},${atlasTwo},${customerAtlasTwo},${membershipAtlasTwo},'2026-01-15','2026-02-15','2026-01-15',25000,'expected'),
    (${periodRifOnly},${rif},${rifOnly},${customerRifOnly},${membershipRifOnly},'2026-01-15','2026-02-15','2026-01-15',25000,'expected')`;
  await admin`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id) VALUES
    (${paymentAtlasOne},${atlas},${periodAtlasOne},25000,now(),${atlasOwner},${atlasOne}),
    (${paymentAtlasTwo},${atlas},${periodAtlasTwo},25000,now(),${atlasOwner},${atlasTwo})`;
  await admin`INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id) VALUES
    (${atlas},${periodAtlasOne},${paymentAtlasOne}),
    (${atlas},${periodAtlasTwo},${paymentAtlasTwo})`;
  // The reversal removes the current settlement of its receipt, so the second
  // period genuinely has no current settlement afterwards.
  await admin`INSERT INTO app.payment_reversals(id,organization_id,payment_id,reversed_by_auth_user_id,reason) VALUES
    (${reversalAtlasTwo},${atlas},${paymentAtlasTwo},${atlasOwner},'Synthetic correction')`;

  app = await buildApp(financialActions);
  disabledApp = await buildApp(disabledRollout);
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (disabledApp) await disabledApp.close();
  if (harness) await harness.close();
});

describe('GYM-93 action-specific financial enforcement', () => {
  it('lets a periods.read role see only the periods of its own sites', async () => {
    const list = await api(app, 'periodsRead').get('/membership-periods').expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([
      periodAtlasOne,
    ]);

    const detail = await api(app, 'periodsRead')
      .get(`/membership-periods/${periodAtlasOne}`)
      .expect(200);
    expect(detail.body).toMatchObject({
      id: periodAtlasOne,
      organizationId: atlas,
      siteId: atlasOne,
      memberId: customerAtlasOne,
      membershipId: membershipAtlasOne,
      priceMinor: '25000',
    });

    // The settlement is the source of the derived state, so it is visible
    // exactly when the period is: the period must not read as a false
    // 'unpaid' with a null paymentId.
    expect(detail.body.state).toBe('paid');
    expect(detail.body.paymentId).toBe(paymentAtlasOne);

    // The other site of the same organization and the other organization are
    // invisible, not empty successes.
    await api(app, 'periodsRead')
      .get(`/membership-periods/${periodAtlasTwo}`)
      .expect(404)
      .expect(notFoundBody);
    await api(app, 'periodsRead')
      .get(`/membership-periods/${periodRifOnly}`)
      .expect(404)
      .expect(notFoundBody);

    // The database agrees with the API.
    expect(await visibleIds(uPeriodsRead, 'app.membership_periods')).toEqual([
      periodAtlasOne,
    ]);
    expect(await visibleIds(uPeriodsRead, 'app.period_settlements')).toHaveLength(1);
  });

/** The values of one column visible to a principal, straight from the runtime. */
async function visibleColumn(
  authUserId: string,
  relation: string,
  column: string,
): Promise<string[]> {
  const rows = await database.withIdentity(authUserId, (tx) =>
    tx.execute(
      sql`SELECT ${sql.raw(column)} AS value FROM ${sql.raw(relation)}`,
    ),
  );
  return rows.map((row) => String((row as { value: string }).value)).sort();
}

  // The three dependent SELECT policies do not re-derive the membership, the
  // site assignment or the read grant: they inherit them from the relation they
  // already join, and a receipt additionally needs payments.read. These three
  // cases pin that equivalence from the restricted runtime for every principal
  // class. They are split by relation because each visible-set read costs a
  // full RLS plan evaluation, and one case holding all of them would sit on the
  // suite's per-test budget for no extra coverage.
  it('keeps a settlement visible exactly when its period is', async () => {
    // The reversal removed the current settlement of its receipt, so exactly
    // one current settlement row remains in the fixture.
    for (const [identity, expected] of [
      [atlasOwner, [periodAtlasOne]],
      // The legacy Manager is site-scoped: only its assigned site's period.
      [atlasManager, [periodAtlasOne]],
      [uPeriodsRead, [periodAtlasOne]],
      [uPaymentsRead, [periodAtlasOne]],
      [uPaymentsOnly, []],
      [uNoGrant, []],
      [uForeign, []],
      [uZeroSite, []],
    ] as const) {
      expect(
        await visibleColumn(identity, 'app.period_settlements', 'membership_period_id'),
      ).toEqual([...expected]);
    }
  });

  it.each([
    ['owner', [paymentAtlasTwo]],
    ['manager', []],
    ['periodsRead', []],
    ['paymentsRead', [paymentAtlasTwo]],
    ['paymentsOnly', []],
    ['noGrant', []],
    ['foreign', []],
    ['zeroSite', []],
  ] as const)('keeps a reversal visible exactly when its receipt is for %s', async (principal, expected) => {
    expect(await visibleColumn(jwtUsers[principal], 'app.payment_reversals', 'payment_id')).toEqual(expected);
  });

  const receipts = [paymentAtlasOne, paymentAtlasTwo].sort();
  it.each([
    ['owner', receipts],
    ['manager', [paymentAtlasOne]],
    ['periodsRead', []],
    ['paymentsRead', receipts],
    ['paymentsOnly', []],
    ['noGrant', []],
    ['foreign', []],
    ['zeroSite', []],
  ] as const)('keeps a receipt visible only with its period and payments.read for %s', async (principal, expected) => {
    expect(await visibleColumn(jwtUsers[principal], 'app.payments', 'id')).toEqual(expected);
  });

  it('returns a checkout receipt only with both read grants and a visible period', async () => {
    const path = `/membership-periods/${periodAtlasOne}/checkout`;
    const paid = await api(app, 'paymentsRead').get(path).expect(200);
    expect(paid.body).toMatchObject({
      period: { id: periodAtlasOne, paymentId: paymentAtlasOne },
      receipt: { id: paymentAtlasOne, reversed: false },
    });
    const limited = await api(app, 'periodsRead').get(path).expect(200);
    expect(limited.body).toMatchObject({ period: { id: periodAtlasOne }, receipt: null });
    await api(app, 'manager').get(`/membership-periods/${periodAtlasTwo}/checkout`).expect(404);
  });

  it('keeps the paid period when the receipt times out and recovers on retry', async () => {
    const path = `/membership-periods/${periodAtlasOne}/checkout`;
    await admin.begin(async (lock) => {
      await lock`LOCK TABLE app.payment_reversals IN ACCESS EXCLUSIVE MODE`;
      const limited = await api(app, 'paymentsRead').get(path).expect(200);
      expect(limited.body).toMatchObject({
        period: { id: periodAtlasOne, paymentId: paymentAtlasOne, state: 'paid' },
        receipt: null,
      });
    });
    const retry = await api(app, 'paymentsRead').get(path).expect(200);
    expect(retry.body.receipt.id).toBe(paymentAtlasOne);
  });

  it('never exposes receipt rows to a role that holds periods.read only', async () => {
    // The receipt reads declare payments.read; the co-grant periods.read is
    // present, but the action itself is missing.
    const list = await api(app, 'periodsRead').get('/payments').expect(403).expect(forbiddenBody);
    expect(list.body).toEqual(forbiddenBody);
    const detail = await api(app, 'periodsRead')
      .get(`/payments/${paymentAtlasOne}`)
      .expect(403)
      .expect(forbiddenBody);
    expect(detail.body).toEqual(forbiddenBody);

    // ... and the database never hands the receipt row to that principal.
    expect(await visibleIds(uPeriodsRead, 'app.payments')).toEqual([]);
    expect(await visibleIds(uPeriodsRead, 'app.payment_reversals')).toEqual([]);
  });

  it('lets a payments.read role with the periods.read co-grant read its receipts', async () => {
    const list = await api(app, 'paymentsRead').get('/payments').expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id).sort()).toEqual(
      [paymentAtlasOne, paymentAtlasTwo].sort(),
    );

    expect(list.body.items.map((item: { memberCode: string | null }) => item.memberCode)).toEqual([null, null]);
    const owner = await api(app, 'owner').get(`/payments/${paymentAtlasOne}`).expect(200);
    expect(owner.body.memberCode).toMatch(/^[1-9]\d{2,}$/);

    // The settlement-derived state is truthful for a settled receipt ...
    const settled = await api(app, 'paymentsRead')
      .get(`/payments/${paymentAtlasOne}`)
      .expect(200);
    expect(settled.body).toMatchObject({
      id: paymentAtlasOne,
      memberCode: null,
      amountMinor: '25000',
      currency: 'MAD',
      method: 'cash',
      periodState: 'paid',
      reversal: null,
    });

    // ... and a reversed receipt reports its reversal instead of reading as
    // absent.
    const reversed = await api(app, 'paymentsRead')
      .get(`/payments/${paymentAtlasTwo}`)
      .expect(200);
    expect(reversed.body).toMatchObject({
      id: paymentAtlasTwo,
      periodState: 'overdue',
      reversal: { id: reversalAtlasTwo, reason: 'Synthetic correction' },
    });

    // The period of the reversed receipt reports no current settlement, which
    // is the truth: the reversal removed it.
    const reversedPeriod = await api(app, 'paymentsRead')
      .get(`/membership-periods/${periodAtlasTwo}`)
      .expect(200);
    expect(reversedPeriod.body.paymentId).toBeNull();
    expect(reversedPeriod.body.state).not.toBe('paid');

    expect(await visibleIds(uPaymentsRead, 'app.payments')).toEqual(
      [paymentAtlasOne, paymentAtlasTwo].sort(),
    );
    expect(await visibleIds(uPaymentsRead, 'app.payment_reversals')).toEqual([
      reversalAtlasTwo,
    ]);
  });

  it('denies a payments.read role that lacks the periods.read co-grant', async () => {
    const list = await api(app, 'paymentsOnly').get('/payments').expect(403).expect(forbiddenBody);
    expect(list.body).toEqual(forbiddenBody);
    const detail = await api(app, 'paymentsOnly')
      .get(`/payments/${paymentAtlasOne}`)
      .expect(403)
      .expect(forbiddenBody);
    expect(detail.body).toEqual(forbiddenBody);

    // The co-grant is enforced by the database too: the receipt policy reads
    // app.membership_periods, so a principal that cannot read the period sees
    // no receipt, no settlement and no reversal.
    expect(await visibleIds(uPaymentsOnly, 'app.payments')).toEqual([]);
    expect(await visibleIds(uPaymentsOnly, 'app.period_settlements')).toEqual([]);
    expect(await visibleIds(uPaymentsOnly, 'app.payment_reversals')).toEqual([]);
  });

  it('denies a role without any financial grant', async () => {
    await api(app, 'noGrant').get('/membership-periods').expect(403).expect(forbiddenBody);
    await api(app, 'noGrant').get('/payments').expect(403).expect(forbiddenBody);
    await api(app, 'noGrant')
      .post('/membership-periods')
      .set('Idempotency-Key', idempotencyKey())
      .send({ membershipId: membershipAtlasOne, periodIndex: 1 })
      .expect(403)
      .expect(forbiddenBody);
    expect(await visibleIds(uNoGrant, 'app.membership_periods')).toEqual([]);
  });

  it('creates one period with one idempotency receipt and one audit row', async () => {
    const key = idempotencyKey();
    const created = await api(app, 'generate')
      .post('/membership-periods')
      .set('Idempotency-Key', key)
      .send({ membershipId: membershipAtlasOne, periodIndex: 1 })
      .expect(201);
    expect(created.body).toMatchObject({
      organizationId: atlas,
      siteId: atlasOne,
      memberId: customerAtlasOne,
      membershipId: membershipAtlasOne,
      status: 'expected',
      priceMinor: '25000',
    });
    expect(typeof created.body.id).toBe('string');
    // The fixture's due date is in the past, so the derived state is
    // 'overdue'; 'unpaid' is only possible if the suite ever ran before it.
    expect(['unpaid', 'overdue']).toContain(created.body.state);
    expect(created.body.paymentId).toBeNull();

    const periods = await countPeriods(membershipAtlasOne);
    expect(periods).toBe(2);
    const receipts = await countIdempotencyReceipts(key);
    expect(receipts).toBe(1);
    const audits = await countAuditEvents(created.body.id);
    expect(audits).toBe(1);
  });

  it('creates nothing when a required co-grant is missing', async () => {
    const key = idempotencyKey();
    const before = await countPeriods(membershipAtlasOne);

    // The role holds periods.generate and periods.read, but neither
    // memberships.read nor members.read.
    await api(app, 'generatePartial')
      .post('/membership-periods')
      .set('Idempotency-Key', key)
      .send({ membershipId: membershipAtlasOne, periodIndex: 2 })
      .expect(403)
      .expect(forbiddenBody);

    expect(await countPeriods(membershipAtlasOne)).toBe(before);
    expect(await countIdempotencyReceipts(key)).toBe(0);
    expect(await countAuditEventsByActor(uGeneratePartial)).toBe(0);
  });

  it('revokes the membership and drops financial access on the next request', async () => {
    await api(app, 'revoked').get('/membership-periods').expect(200);

    await admin`UPDATE app.staff_memberships SET revoked_at = now()
      WHERE id = ${mRevoked}`;

    // The token was minted before the revocation and is still valid.
    await api(app, 'revoked').get('/membership-periods').expect(403).expect(forbiddenBody);
    await api(app, 'revoked').get('/payments').expect(403).expect(forbiddenBody);
    expect(await visibleIds(uRevoked, 'app.membership_periods')).toEqual([]);
  });

  it('applies a grant removal to an identity whose token is unchanged', async () => {
    await api(app, 'grantRemoved').get('/membership-periods').expect(200);

    await admin`DELETE FROM app.staff_role_permissions
      WHERE staff_role_id = ${roleGrantRemoved} AND permission_key = 'periods.read'`;

    await api(app, 'grantRemoved')
      .get('/membership-periods')
      .expect(403)
      .expect(forbiddenBody);
    expect(await visibleIds(uGrantRemoved, 'app.membership_periods')).toEqual([]);

    await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES (${roleGrantRemoved}, 'periods.read')`;
    await api(app, 'grantRemoved').get('/membership-periods').expect(200);
  });

  it('applies a removed site assignment to an identity whose token is unchanged', async () => {
    await api(app, 'siteRemoved').get('/membership-periods').expect(200);

    await admin`UPDATE app.site_assignments SET revoked_at = now()
      WHERE staff_membership_id = ${mSiteRemoved} AND site_id = ${atlasTwo}`;

    // The site boundary is enforced in the database and in the caller's live
    // scope: the rows of the revoked site are no longer visible, and the
    // agreement is out of scope, so the write is refused instead of silently
    // succeeding.
    const list = await api(app, 'siteRemoved').get('/membership-periods').expect(200);
    expect(list.body.items).toEqual([]);
    await api(app, 'siteRemoved')
      .get(`/membership-periods/${periodAtlasTwo}`)
      .expect(404)
      .expect(notFoundBody);
    await api(app, 'siteRemoved')
      .post('/membership-periods')
      .set('Idempotency-Key', idempotencyKey())
      .send({ membershipId: membershipAtlasTwo, periodIndex: 1 })
      .expect(404)
      .expect(notFoundBody);
    expect(await visibleIds(uSiteRemoved, 'app.membership_periods')).toEqual([]);

    await admin`UPDATE app.site_assignments SET revoked_at = NULL
      WHERE staff_membership_id = ${mSiteRemoved} AND site_id = ${atlasTwo}`;
    await api(app, 'siteRemoved').get('/membership-periods').expect(200);
  });

  it('denies a still-valid replay after the membership is revoked', async () => {
    const key = idempotencyKey();
    const created = await api(app, 'generate')
      .post('/membership-periods')
      .set('Idempotency-Key', key)
      .send({ membershipId: membershipAtlasOne, periodIndex: 3 })
      .expect(201);

    await admin`UPDATE app.staff_memberships SET revoked_at = now()
      WHERE id = ${mGenerate}`;

    // The same key, the same body and a still-valid token: the request is
    // denied on live authorization, and no second period appears.
    await api(app, 'generate')
      .post('/membership-periods')
      .set('Idempotency-Key', key)
      .send({ membershipId: membershipAtlasOne, periodIndex: 3 })
      .expect(403)
      .expect(forbiddenBody);

    const periods = await countPeriods(membershipAtlasOne);
    expect(periods).toBe(3);
    const receipts = await countIdempotencyReceipts(key);
    expect(receipts).toBe(1);
    expect(created.body.id).toBeDefined();

    // Restore the membership for the remaining assertions.
    await admin`UPDATE app.staff_memberships SET revoked_at = NULL
      WHERE id = ${mGenerate}`;
  });

  it('denies writes into an inactive organization', async () => {
    await api(app, 'suspended', suspendedOrg)
      .get('/membership-periods')
      .expect(200);

    const key = idempotencyKey();
    await api(app, 'suspended', suspendedOrg)
      .post('/membership-periods')
      .set('Idempotency-Key', key)
      .send({ membershipId: membershipSuspended, periodIndex: 0 })
      .expect(409)
      .expect(inactiveBody);

    expect(await countPeriods(membershipSuspended)).toBe(0);
    expect(await countIdempotencyReceipts(key)).toBe(0);
  });

  it('never leaks another organization, a foreign id or a forged header', async () => {
    // A forged organization header is bound to the live membership, never
    // trusted.
    await api(app, 'foreign', atlas)
      .get('/membership-periods')
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'periodsRead', rif)
      .get('/membership-periods')
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'periodsRead', id(999))
      .get('/membership-periods')
      .expect(403)
      .expect(forbiddenBody);

    // A foreign period, receipt and reversal are indistinguishable from a
    // missing one.
    await api(app, 'periodsRead')
      .get(`/membership-periods/${periodRifOnly}`)
      .expect(404)
      .expect(notFoundBody);
    await api(app, 'paymentsRead')
      .get(`/payments/${id(999)}`)
      .expect(404)
      .expect(notFoundBody);
    await api(app, 'paymentsRead')
      .get(`/membership-periods/${periodRifOnly}`)
      .expect(404)
      .expect(notFoundBody);

    // Another tenant's own rows stay inside that tenant.
    const rifPeriods = await api(app, 'foreign', rif)
      .get('/membership-periods')
      .expect(200);
    expect(rifPeriods.body.items.map((item: { id: string }) => item.id)).toEqual([
      periodRifOnly,
    ]);
  });

  it('keeps a zero-site role fail-closed on every financial route', async () => {
    const list = await api(app, 'zeroSite').get('/membership-periods').expect(200);
    expect(list.body.items).toEqual([]);
    await api(app, 'zeroSite')
      .get(`/membership-periods/${periodAtlasOne}`)
      .expect(404)
      .expect(notFoundBody);
    await api(app, 'zeroSite').get('/payments').expect(403).expect(forbiddenBody);
    await api(app, 'zeroSite')
      .post('/membership-periods')
      .set('Idempotency-Key', idempotencyKey())
      .send({ membershipId: membershipAtlasOne, periodIndex: 4 })
      .expect(403)
      .expect(forbiddenBody);
  });

  it('keeps every financial action fail-closed in the deployed default', async () => {
    await api(disabledApp, 'paymentsRead')
      .get('/membership-periods')
      .expect(403)
      .expect(forbiddenBody);
    await api(disabledApp, 'paymentsRead').get('/payments').expect(403).expect(forbiddenBody);
    await api(disabledApp, 'generate')
      .post('/membership-periods')
      .set('Idempotency-Key', idempotencyKey())
      .send({ membershipId: membershipAtlasOne, periodIndex: 5 })
      .expect(403)
      .expect(forbiddenBody);

    // The same identities are allowed in the activated deployment.
    const activated = await api(app, 'paymentsRead').get('/payments').expect(200);
    expect(activated.body.items.map((item: { id: string }) => item.id)).toContain(paymentAtlasOne);
  });

  it('keeps the legacy Owner and Manager paths unchanged', async () => {
    const owner = await api(app, 'owner').get('/membership-periods').expect(200);
    expect(owner.body.items.map((item: { id: string }) => item.id)).toEqual(
      expect.arrayContaining([periodAtlasOne, periodAtlasTwo]),
    );
    const manager = await api(app, 'manager').get('/membership-periods').expect(200);
    // The legacy Manager keeps its site-scoped view: only its assigned site.
    expect(manager.body.items.map((item: { id: string }) => item.id)).toContain(
      periodAtlasOne,
    );
    expect(manager.body.items.map((item: { id: string }) => item.id)).not.toContain(
      periodAtlasTwo,
    );
    const managerReceipts = await api(app, 'manager').get('/payments').expect(200);
    expect(managerReceipts.body.items.map((item: { id: string }) => item.id)).toEqual([
      paymentAtlasOne,
    ]);

    // The legacy write path is unchanged for both roles.
    const ownerCreated = await api(app, 'owner')
      .post('/membership-periods')
      .set('Idempotency-Key', idempotencyKey())
      .send({ membershipId: membershipAtlasOne, periodIndex: 6 })
      .expect(201);
    expect(ownerCreated.body).toMatchObject({
      siteId: atlasOne,
      membershipId: membershipAtlasOne,
    });
    const managerCreated = await api(app, 'manager')
      .post('/membership-periods')
      .set('Idempotency-Key', idempotencyKey())
      .send({ membershipId: membershipAtlasOne, periodIndex: 7 })
      .expect(201);
    expect(managerCreated.body).toMatchObject({
      siteId: atlasOne,
      membershipId: membershipAtlasOne,
    });

    // A Manager stays unable to reach another site's agreement.
    await api(app, 'manager')
      .post('/membership-periods')
      .set('Idempotency-Key', idempotencyKey())
      .send({ membershipId: membershipAtlasTwo, periodIndex: 1 })
      .expect(404)
      .expect(notFoundBody);
  });

  it('denies the financial writes at the database even with the API checks bypassed', async () => {
    // The principal may read the agreement (memberships.read) but holds no
    // financial action, so the INSERT policy has no periods.generate branch
    // for it: the row is refused by the database, not by the API.
    const insertDenied = await database
      .withIdentityWrite(uNoGrant, (tx) =>
        tx.execute(sql`INSERT INTO app.membership_periods
          (organization_id, site_id, customer_id, membership_id, starts_on,
           ends_on_exclusive, due_date, price_minor, status)
          VALUES (${atlas}, ${atlasOne}, ${customerAtlasOne}, ${membershipAtlasOne},
            '2026-05-15', '2026-06-15', '2026-05-15', 25000, 'expected')`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(insertDenied, '42501');
    const written = await admin`SELECT count(*)::int AS count
      FROM app.membership_periods WHERE starts_on = '2026-05-15'`;
    expect(Number(written[0]?.count ?? 0)).toBe(0);
  });

  it('keeps settlement writes out of a custom role even though it reads the row', async () => {
    // The risk this pins: period_settlements_staff_insert admits any live
    // membership with a live assignment to the period's site, and a settlement
    // row is what turns a period into `paid`. Now that a custom role can see
    // the period and the receipt, an unguarded insert policy would let it
    // re-attach the receipt whose reversal removed the settlement, and the
    // period would falsely report settled. Cash collection stays a legacy
    // Owner/Manager capability.
    const settlementsBefore = await admin`SELECT count(*)::int AS count
      FROM app.period_settlements`;
    expect(Number(settlementsBefore[0]?.count ?? 0)).toBe(1);

    // The exact counterexample: the reversed receipt's settlement was removed,
    // and both principals can read the period, the receipt and the reversal.
    expect(await visibleColumn(uPaymentsRead, 'app.payments', 'id')).toContain(
      paymentAtlasTwo,
    );
    for (const identity of [uPaymentsRead, uPeriodsRead]) {
      const refused = await database
        .withIdentityWrite(identity, (tx) =>
          tx.execute(sql`INSERT INTO app.period_settlements
            (organization_id, membership_period_id, payment_id)
            VALUES (${atlas}, ${periodAtlasTwo}, ${paymentAtlasTwo})`),
        )
        .catch((error: unknown) => error);
      expectDatabaseCode(refused, '42501');
    }

    // Nothing was restored: the period still has no current settlement, so no
    // receipt falsely reads as settled.
    const settlementsAfter = await admin`SELECT count(*)::int AS count
      FROM app.period_settlements`;
    expect(Number(settlementsAfter[0]?.count ?? 0)).toBe(1);
    const restored = await admin`SELECT count(*)::int AS count
      FROM app.period_settlements
      WHERE membership_period_id = ${periodAtlasTwo}`;
    expect(Number(restored[0]?.count ?? 0)).toBe(0);
  });

  it('denies forged, future, foreign and unentitled receipts at the database through the insert helper', async () => {
    const rolledBack = new Error('roll back the control insert');
    const insertReceipt = (identity: string, organizationId: string, periodId: string, siteId: string,
      recordedBy: string, receivedAt = sql`now()`) => database
      .withIdentityWrite(identity, async (tx) => {
        await tx.execute(sql`INSERT INTO app.payments
          (id, organization_id, membership_period_id, amount_minor, received_at, recorded_by_auth_user_id, collected_site_id)
          VALUES (gen_random_uuid(), ${organizationId}, ${periodId}, 25000, ${receivedAt}, ${recordedBy}, ${siteId})`);
        throw rolledBack;
      })
      .catch((error: unknown) => error);
    const before = await admin`SELECT count(*)::int AS count FROM app.payments`;

    expect(await insertReceipt(atlasOwner, atlas, periodAtlasOne, atlasOne, atlasOwner)).toBe(rolledBack);
    expectDatabaseCode(await insertReceipt(atlasOwner, atlas, periodAtlasOne, atlasOne, atlasManager), '42501');
    expectDatabaseCode(
      await insertReceipt(atlasOwner, atlas, periodAtlasOne, atlasOne, atlasOwner, sql`now() + interval '1 hour'`),
      '42501',
    );
    expectDatabaseCode(await insertReceipt(atlasOwner, rif, periodRifOnly, rifOnly, atlasOwner), '42501');
    expectDatabaseCode(await insertReceipt(atlasManager, atlas, periodAtlasTwo, atlasTwo, atlasManager), '42501');
    expectDatabaseCode(await insertReceipt(uPaymentsRead, atlas, periodAtlasTwo, atlasTwo, uPaymentsRead), '42501');

    const after = await admin`SELECT count(*)::int AS count FROM app.payments`;
    expect(Number(after[0]?.count)).toBe(Number(before[0]?.count));
  });

  it('keeps both insert helpers closed when called directly under a blocked credential gate', async () => {
    const helpers = () => database.withIdentityWrite(atlasOwner, async (tx) => {
      const [row] = await tx.execute<{ payment: boolean; settlement: boolean }>(sql`SELECT
        private.can_insert_payment(${atlas}, ${periodAtlasOne}, ${atlasOne}, ${atlasOwner}, now(), NULL) AS payment,
        private.can_insert_period_settlement(${atlas}, ${periodAtlasOne}) AS settlement`);
      return row;
    });
    const issued = new Date(Date.now() - 60_000);

    expect(await helpers()).toEqual({ payment: true, settlement: true });
    await admin`INSERT INTO private.credential_gates
      (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before)
      VALUES (${atlasOwner}, 1, 'change_required', ${atlas}, ${issued},
        ${new Date(issued.getTime() + 72 * 3_600_000)}, ${issued})`;
    try {
      expect(await helpers()).toEqual({ payment: false, settlement: false });
      expectDatabaseCode(await database.withIdentityWrite(atlasOwner, (tx) => tx.execute(sql`INSERT INTO app.payments
          (id, organization_id, membership_period_id, amount_minor, received_at, recorded_by_auth_user_id, collected_site_id)
          VALUES (gen_random_uuid(), ${atlas}, ${periodAtlasOne}, 25000, now(), ${atlasOwner}, ${atlasOne})`))
        .catch((error: unknown) => error), '42501');
    } finally {
      await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
    expect(await helpers()).toEqual({ payment: true, settlement: true });
  });
});

describe('GYM-93 financial concurrency under a custom role', () => {
  it('refuses the second coverage of the same agreement instead of duplicating it', async () => {
    // The custom role holds periods.generate with the periods.read,
    // memberships.read and members.read co-grants, so both commands are
    // authorized; only the data decides which one may write.
    const periodsBefore = await countPeriods(membershipAtlasOne);
    const auditsBefore = await countPeriodCreateAudits(uGenerate);
    const firstKey = idempotencyKey();
    const secondKey = idempotencyKey();
    const command = { membershipId: membershipAtlasOne, periodIndex: 10 };

    if (!harness) throw new Error('The isolated customer database was not started');
    const otherDatabase = new DatabaseService(
      new ConfigService({
        DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${harness.port}/${harness.databaseName}`,
      }),
    );
    const otherApp = await buildApp(financialActions, otherDatabase);
    try {
      const responses = await Promise.all([
        api(app, 'generate')
          .post('/membership-periods')
          .set('Idempotency-Key', firstKey)
          .send(command),
        api(otherApp, 'generate')
          .post('/membership-periods')
          .set('Idempotency-Key', secondKey)
          .send(command),
      ]);

      const created = responses.filter((response) => response.status === 201);
      const refused = responses.filter((response) => response.status === 409);
      expect(created).toHaveLength(1);
      expect(refused).toHaveLength(1);
      // The winner really produced the coverage both commands asked for.
      expect(created[0].body).toMatchObject({
        membershipId: membershipAtlasOne,
        siteId: atlasOne,
        memberId: customerAtlasOne,
        startsOn: '2026-11-15',
        endsOnExclusive: '2026-12-15',
        priceMinor: '25000',
      });
      // The loser is refused by the coverage exclusion: a business conflict,
      // never a permission denial and never a false success.
      expect(refused[0].body).toEqual(businessConflictBody);

      // The coverage is not duplicated.
      expect(await countPeriods(membershipAtlasOne)).toBe(periodsBefore + 1);
      const coverage = await admin`SELECT id FROM app.membership_periods
        WHERE membership_id = ${membershipAtlasOne} AND starts_on = '2026-11-15'`;
      expect(coverage).toHaveLength(1);

      // Only the winner left a receipt and an audit row behind; the losing
      // command persisted nothing at all.
      const winnerKey = responses[0].status === 201 ? firstKey : secondKey;
      const loserKey = responses[0].status === 201 ? secondKey : firstKey;
      expect(await countIdempotencyReceipts(winnerKey)).toBe(1);
      expect(await countIdempotencyReceipts(loserKey)).toBe(0);
      expect(await countPeriodCreateAudits(uGenerate)).toBe(auditsBefore + 1);
      expect(await countAuditEvents(created[0].body.id)).toBe(1);
    } finally {
      await otherApp.close();
      await otherDatabase.onModuleDestroy();
    }

    // The refusal is the coverage exclusion itself: the same coverage, written
    // directly under the same custom identity, is refused by the exclusion
    // constraint with 23P01, not by a permission error and not by a trigger.
    const excluded = await database
      .withIdentityWrite(uGenerate, (tx) =>
        tx.execute(sql`INSERT INTO app.membership_periods
          (organization_id, site_id, customer_id, membership_id, starts_on,
           ends_on_exclusive, due_date, price_minor, status)
          VALUES (${atlas}, ${atlasOne}, ${customerAtlasOne}, ${membershipAtlasOne},
            '2026-11-15', '2026-12-15', '2026-11-15', 25000, 'expected')`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(excluded, '23P01');
    expect(await countPeriods(membershipAtlasOne)).toBe(periodsBefore + 1);
  });
});

describe('GYM-93 financial snapshot under a custom role', () => {
  it('prices the period from the captured agreement, never from the current plan', async () => {
    // The agreement captured its terms when it was created; the plan is a
    // separate, mutable row.
    const captured = await agreementTerms(membershipAtlasOne);
    expect(captured).toMatchObject({
      price_minor: '25000',
      interval_months: 1,
      calendar_rule_id: 'calendar_anniversary_v1',
      currency: 'MAD',
    });

    const created = await api(app, 'generate')
      .post('/membership-periods')
      .set('Idempotency-Key', idempotencyKey())
      .send({ membershipId: membershipAtlasOne, periodIndex: 8 })
      .expect(201);
    // The period carries the agreement's captured terms: its price, its
    // one-month interval and the anniversary anchor of its start date.
    expect(created.body).toMatchObject({
      membershipId: membershipAtlasOne,
      siteId: atlasOne,
      memberId: customerAtlasOne,
      startsOn: '2026-09-15',
      endsOnExclusive: '2026-10-15',
      dueDate: '2026-09-15',
      priceMinor: '25000',
      status: 'expected',
    });

    // The plan changes: another price and another duration.
    await admin`UPDATE app.membership_plans SET price = 300, duration_months = 3
      WHERE id = ${id(60)}`;
    try {
      expect(await planTerms(id(60))).toMatchObject({
        price: '300.00',
        duration_months: 3,
      });

      // The agreement keeps its captured terms: a mutable plan never reprices
      // an agreement, and never re-intervals it either.
      expect(await agreementTerms(membershipAtlasOne)).toEqual(captured);

      // The period that already exists keeps its own snapshot.
      const reread = await api(app, 'generate')
        .get(`/membership-periods/${created.body.id}`)
        .expect(200);
      expect(reread.body).toMatchObject({
        priceMinor: '25000',
        startsOn: '2026-09-15',
        endsOnExclusive: '2026-10-15',
      });

      // A period generated after the plan change still uses the agreement's
      // captured price and interval, never the plan's new terms.
      const second = await api(app, 'generate')
        .post('/membership-periods')
        .set('Idempotency-Key', idempotencyKey())
        .send({ membershipId: membershipAtlasOne, periodIndex: 9 })
        .expect(201);
      expect(second.body).toMatchObject({
        startsOn: '2026-10-15',
        endsOnExclusive: '2026-11-15',
        priceMinor: '25000',
      });

      // The stored period rows hold the captured price too.
      const stored = await admin`SELECT price_minor, starts_on::text AS starts_on,
        ends_on_exclusive::text AS ends_on_exclusive
        FROM app.membership_periods WHERE id = ${created.body.id}`;
      expect(stored[0]).toMatchObject({
        price_minor: '25000',
        starts_on: '2026-09-15',
        ends_on_exclusive: '2026-10-15',
      });
    } finally {
      await admin`UPDATE app.membership_plans SET price = 250, duration_months = 1
        WHERE id = ${id(60)}`;
    }
  });
});

describe('GYM-93 financial trigger invariants under a custom role', () => {
  it('refuses a coverage that conflicts with the agreement', async () => {
    const periodsBefore = await countPeriods(membershipAtlasOne);

    // The custom role holds periods.generate, so the insert reaches the
    // coverage validation trigger. The refusal is the trigger's 23514, never a
    // permission refusal (42501) and never the coverage exclusion (23P01):
    // the trigger runs before the exclusion constraint is even consulted.
    const conflictingPrice = await database
      .withIdentityWrite(uCoverage, (tx) =>
        tx.execute(sql`INSERT INTO app.membership_periods
          (organization_id, site_id, customer_id, membership_id, starts_on,
           ends_on_exclusive, due_date, price_minor, status)
          VALUES (${atlas}, ${atlasOne}, ${customerAtlasOne}, ${membershipAtlasOne},
            '2026-06-15', '2026-07-15', '2026-06-15', 30000, 'expected')`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(conflictingPrice, '23514');

    // The same coverage with the agreement's own price, but with a coverage
    // its interval and calendar rule do not describe.
    const conflictingDates = await database
      .withIdentityWrite(uCoverage, (tx) =>
        tx.execute(sql`INSERT INTO app.membership_periods
          (organization_id, site_id, customer_id, membership_id, starts_on,
           ends_on_exclusive, due_date, price_minor, status)
          VALUES (${atlas}, ${atlasOne}, ${customerAtlasOne}, ${membershipAtlasOne},
            '2026-05-15', '2026-06-20', '2026-05-15', 25000, 'expected')`),
      )
      .catch((error: unknown) => error);
    expectDatabaseCode(conflictingDates, '23514');

    // Neither refusal persisted a period.
    expect(await countPeriods(membershipAtlasOne)).toBe(periodsBefore);
  });

  it('refuses to change the agreement coverage once a period exists', async () => {
    // A period exists for the agreement, so its coverage is frozen.
    await api(app, 'coverage')
      .post('/membership-periods')
      .set('Idempotency-Key', idempotencyKey())
      .send({ membershipId: membershipAtlasOne, periodIndex: 2 })
      .expect(201);

    const captured = await agreementTerms(membershipAtlasOne);
    const otherPlan = id(63);
    await admin`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
      VALUES (${otherPlan}, ${atlas}, 'Atlas Quarterly', 3, 300)`;

    // The custom role holds memberships.update, so the memberships UPDATE
    // policy admits the row and the immutable-coverage trigger is the one that
    // refuses. Each attempt is an integrity refusal (23514), never a
    // permission refusal (42501): the trigger is the last line of defence for
    // every writer, the API's own checks are not what stops these.
    for (const attempt of [
      sql`UPDATE app.memberships SET membership_plan_id = ${otherPlan}
        WHERE id = ${membershipAtlasOne}`,
      sql`UPDATE app.memberships SET start_date = '2026-02-01'
        WHERE id = ${membershipAtlasOne}`,
      sql`UPDATE app.memberships SET end_date = '2027-01-31'
        WHERE id = ${membershipAtlasOne}`,
    ]) {
      const rejected = await database
        .withIdentityWrite(uCoverage, (tx) => tx.execute(attempt))
        .catch((error: unknown) => error);
      expectDatabaseCode(rejected, '23514');
    }

    // The captured price, the interval and the calendar rule are the
    // agreement's own terms: the runtime holds no write grant on those
    // columns, and the only path that could resynchronise them is the plan
    // change the trigger just refused.
    const directTerms = await database
      .withIdentityWrite(uCoverage, (tx) =>
        tx.execute(sql`UPDATE app.memberships
          SET price_minor = 30000, interval_months = 3
          WHERE id = ${membershipAtlasOne}`),
      )
      .then(() => null)
      .catch((error: unknown) => error);
    expect(directTerms).not.toBeNull();

    // The agreement is untouched: its plan, its dates and its captured price,
    // interval, calendar rule and currency are the ones it was created with.
    const after = await admin`SELECT membership_plan_id,
      start_date::text AS start_date, end_date::text AS end_date,
      price_minor, interval_months, calendar_rule_id, currency
      FROM app.memberships WHERE id = ${membershipAtlasOne}`;
    expect(after[0]).toMatchObject({
      membership_plan_id: id(60),
      start_date: '2026-01-15',
      end_date: '2026-12-31',
      price_minor: '25000',
      interval_months: 1,
      calendar_rule_id: 'calendar_anniversary_v1',
      currency: 'MAD',
    });
    expect(await agreementTerms(membershipAtlasOne)).toEqual(captured);
  });
});

describe('member profile sections for each role (#791)', () => {
  const users = { cashier: id(500), membersOnly: id(501), receipts: id(502), otherGym: id(503) };
  const roles = { cashier: id(510), membersOnly: id(511), receipts: id(512) };
  const staff = { cashier: id(520), membersOnly: id(521), receipts: id(522), otherGym: id(523) };
  const plan = id(530);
  const ownSite = { member: id(540), membership: id(550), period: id(560), payment: id(571) };
  const newer = { period: id(561), payment: id(570) };
  const unpaidPeriod = id(562);
  const refusedPeriod = id(563);
  const neighbour = { member: id(541), membership: id(551), period: id(564), payment: id(572) };
  const otherSite = { member: id(542), membership: id(552), period: id(565), payment: id(573) };
  const tokens: Record<string, string> = {
    owner: atlasOwner,
    manager: atlasManager,
    ...users,
  };
  const receiptKeys = ['members.read', 'memberships.read', 'periods.read', 'payments.read', 'payments.collect'];
  let profileApp: INestApplication;

  beforeAll(async () => {
    await admin`INSERT INTO auth.users VALUES
      (${users.cashier}),(${users.membersOnly}),(${users.receipts}),(${users.otherGym})`;
    await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
      (${roles.cashier},${atlas},${cashierRolePreset.name},1),
      (${roles.membersOnly},${atlas},'Members only',1),
      (${roles.receipts},${atlas},'Profile receipts',1)`;
    for (const [role, keys] of [
      [roles.cashier, cashierRolePreset.permissionKeys],
      [roles.membersOnly, ['members.read']],
      [roles.receipts, receiptKeys],
    ] as const) {
      for (const key of keys) {
        await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES (${role}, ${key})`;
      }
    }
    await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id) VALUES
      (${staff.cashier},${atlas},${users.cashier},NULL,${roles.cashier}),
      (${staff.membersOnly},${atlas},${users.membersOnly},NULL,${roles.membersOnly}),
      (${staff.receipts},${atlas},${users.receipts},NULL,${roles.receipts}),
      (${staff.otherGym},${rif},${users.otherGym},'manager',NULL)`;
    await admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
      (${id(580)},${atlas},${staff.cashier},${atlasOne}),
      (${id(581)},${atlas},${staff.membersOnly},${atlasOne}),
      (${id(582)},${atlas},${staff.receipts},${atlasOne}),
      (${id(583)},${rif},${staff.otherGym},${rifOnly})`;
    await admin`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
      VALUES (${plan},${atlas},'Profile monthly',1,250)`;
    await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone,status) VALUES
      (${ownSite.member},${atlas},${atlasOne},'Profile','Own','+212600000791','active'),
      (${neighbour.member},${atlas},${atlasOne},'Profile','Neighbour','+212600000792','active'),
      (${otherSite.member},${atlas},${atlasTwo},'Profile','Other','+212600000793','active')`;
    await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date) VALUES
      (${ownSite.membership},${atlas},${atlasOne},${ownSite.member},${plan},'2026-01-15','2026-12-31'),
      (${neighbour.membership},${atlas},${atlasOne},${neighbour.member},${plan},'2026-01-15','2026-12-31'),
      (${otherSite.membership},${atlas},${atlasTwo},${otherSite.member},${plan},'2026-01-15','2026-12-31')`;
    await admin`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status) VALUES
      (${ownSite.period},${atlas},${atlasOne},${ownSite.member},${ownSite.membership},'2026-01-15','2026-02-15','2026-01-15',25000,'expected'),
      (${newer.period},${atlas},${atlasOne},${ownSite.member},${ownSite.membership},'2026-02-15','2026-03-15','2026-02-15',25000,'expected'),
      (${unpaidPeriod},${atlas},${atlasOne},${ownSite.member},${ownSite.membership},'2026-03-15','2026-04-15','2026-03-15',25000,'expected'),
      (${refusedPeriod},${atlas},${atlasOne},${ownSite.member},${ownSite.membership},'2026-04-15','2026-05-15','2026-04-15',25000,'expected'),
      (${neighbour.period},${atlas},${atlasOne},${neighbour.member},${neighbour.membership},'2026-01-15','2026-02-15','2026-01-15',25000,'expected'),
      (${otherSite.period},${atlas},${atlasTwo},${otherSite.member},${otherSite.membership},'2026-01-15','2026-02-15','2026-01-15',25000,'expected')`;
    await admin`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_at,recorded_by_auth_user_id,collected_site_id) VALUES
      (${ownSite.payment},${atlas},${ownSite.period},25000,'2026-01-15T10:00:00Z','2026-01-15T10:00:00Z',${atlasOwner},${atlasOne}),
      (${newer.payment},${atlas},${newer.period},25000,'2026-02-15T10:00:00Z','2026-02-15T10:00:00Z',${atlasOwner},${atlasOne}),
      (${neighbour.payment},${atlas},${neighbour.period},25000,'2026-03-15T10:00:00Z','2026-03-15T10:00:00Z',${atlasOwner},${atlasOne}),
      (${otherSite.payment},${atlas},${otherSite.period},25000,'2026-01-15T10:00:00Z','2026-01-15T10:00:00Z',${atlasOwner},${atlasTwo})`;
    await admin`INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id) VALUES
      (${atlas},${ownSite.period},${ownSite.payment}),
      (${atlas},${newer.period},${newer.payment}),
      (${atlas},${neighbour.period},${neighbour.payment}),
      (${atlas},${otherSite.period},${otherSite.payment})`;
    profileApp = await buildRbacTestApp({
      database,
      rollout: new RbacRolloutState([...cashierRolePreset.permissionKeys, 'members.update', 'payments.read']),
      verifyJwt: async (token) => {
        const userId = tokens[token];
        if (!userId) throw new Error('Invalid synthetic JWT');
        return { id: userId };
      },
    });
  }, 60_000);

  afterAll(async () => {
    if (profileApp) await profileApp.close();
  });

  type Answer = 'shown' | 'empty' | 'forbidden' | 'missing';
  const everything: Answer[] = ['shown', 'shown', 'shown', 'shown', 'shown', 'shown'];
  const outsideSite: Answer[] = ['missing', 'missing', 'empty', 'empty', 'missing', 'missing'];
  const nothing: Answer[] = Array.from({ length: 6 }, () => 'forbidden' as const);

  it.each([
    { who: 'owner', where: 'one site', token: 'owner', org: atlas, target: ownSite, answers: everything },
    { who: 'owner', where: 'another site', token: 'owner', org: atlas, target: otherSite, answers: everything },
    { who: 'manager', where: 'their site', token: 'manager', org: atlas, target: ownSite, answers: everything },
    { who: 'manager', where: 'another site', token: 'manager', org: atlas, target: otherSite, answers: outsideSite },
    { who: 'preset cashier', where: 'their site', token: 'cashier', org: atlas, target: ownSite,
      answers: ['shown', 'shown', 'shown', 'forbidden', 'forbidden', 'forbidden'] as Answer[] },
    { who: 'preset cashier', where: 'another site', token: 'cashier', org: atlas, target: otherSite,
      answers: ['missing', 'missing', 'empty', 'forbidden', 'forbidden', 'forbidden'] as Answer[] },
    { who: 'role with only members.read', where: 'their site', token: 'membersOnly', org: atlas, target: ownSite,
      answers: ['shown', 'forbidden', 'forbidden', 'forbidden', 'forbidden', 'forbidden'] as Answer[] },
    { who: 'manager of another gym', where: 'this gym', token: 'otherGym', org: atlas, target: ownSite, answers: nothing },
    { who: 'manager of another gym', where: 'their own gym header', token: 'otherGym', org: rif, target: ownSite, answers: outsideSite },
  ])('answers the $who for a member of $where', async ({ token, org, target, answers }) => {
    const client = api(profileApp, token, org);
    const [before] = await admin`SELECT last_name FROM app.customers WHERE id = ${target.member}`;
    const calls = [
      { send: () => client.get(`/members/${target.member}`), shown: { id: target.member, phone: expect.stringMatching(/^\+212/) } },
      { send: () => client.get(`/memberships?memberId=${target.member}&include=relations`), limit: 25,
        shown: { items: [expect.objectContaining({ id: target.membership, plan: { id: plan, name: 'Profile monthly' } })] } },
      { send: () => client.get(`/membership-periods?memberId=${target.member}&limit=12`), limit: 12,
        shown: { items: expect.arrayContaining([
          expect.objectContaining({ id: target.period, state: 'paid', dueDate: '2026-01-15', priceMinor: '25000' }),
        ]) } },
      { send: () => client.get(`/payments?memberId=${target.member}&limit=25`), limit: 25,
        shown: { items: expect.arrayContaining([
          expect.objectContaining({ id: target.payment, amountMinor: '25000' }),
        ]) } },
      { send: () => client.get(`/payments/${target.payment}`), shown: { id: target.payment, amountMinor: '25000' } },
      { send: () => client.patch(`/members/${target.member}`).send({ lastName: 'Edited' }),
        shown: { id: target.member, lastName: 'Edited' } },
    ];
    for (const [index, { send, shown, limit }] of calls.entries()) {
      const response = await send();
      switch (answers[index]) {
        case 'shown':
          expect(response.status).toBe(200);
          expect(response.body).toMatchObject(shown);
          break;
        case 'empty':
          expect(response.status).toBe(200);
          expect(response.body).toEqual({ items: [], limit, offset: 0, hasMore: false });
          break;
        case 'forbidden':
          expect(response.status).toBe(403);
          expect(response.body).toEqual(forbiddenBody);
          break;
        case 'missing':
          expect(response.status).toBe(404);
          expect(response.body).toEqual(notFoundBody);
          break;
        default:
          expect.unreachable('unknown expected answer');
      }
    }
    const [after] = await admin`SELECT last_name FROM app.customers WHERE id = ${target.member}`;
    expect(after.last_name).toBe(answers[5] === 'shown' ? 'Edited' : before.last_name);
    await admin`UPDATE app.customers SET last_name = ${before.last_name} WHERE id = ${target.member}`;
  });

  it('lists the payments of one member only, newest first and limited', async () => {
    const client = api(profileApp, 'manager');
    const all = await client.get(`/payments?memberId=${ownSite.member}&limit=25`).expect(200);
    expect(all.body.items.map((item: { id: string }) => item.id)).toEqual([newer.payment, ownSite.payment]);
    expect(all.body.hasMore).toBe(false);
    const first = await client.get(`/payments?memberId=${ownSite.member}&limit=1`).expect(200);
    expect(first.body.items.map((item: { id: string }) => item.id)).toEqual([newer.payment]);
    expect(first.body).toMatchObject({ limit: 1, hasMore: true });
  });

  it('gives the cashier the receipt they just collected but no payment read', async () => {
    const client = api(profileApp, 'cashier');
    const collected = await client.post('/payments')
      .set('Idempotency-Key', idempotencyKey())
      .send({ periodId: unpaidPeriod, amountMinor: '25000' })
      .expect(201);
    expect(collected.body).toMatchObject({
      memberId: ownSite.member,
      membershipPeriodId: unpaidPeriod,
      amountMinor: '25000',
      periodState: 'paid',
      reversal: null,
    });
    for (const path of [
      `/payments?memberId=${ownSite.member}&limit=25`,
      `/payments/${collected.body.id}`,
      `/payments/${ownSite.payment}`,
    ]) {
      const refused = await client.get(path).expect(403);
      expect(refused.body).toEqual(forbiddenBody);
    }
    const periods = await client.get(`/membership-periods?memberId=${ownSite.member}&limit=12`).expect(200);
    expect(periods.body.items).toContainEqual(expect.objectContaining({ id: unpaidPeriod, state: 'paid' }));
  });

  it('refuses the next payment read and collection after each right is removed', async () => {
    const client = api(profileApp, 'receipts');
    const payments = `/payments?memberId=${ownSite.member}&limit=25`;
    await client.get(payments).expect(200);
    await admin`DELETE FROM app.staff_role_permissions
      WHERE staff_role_id = ${roles.receipts} AND permission_key = 'payments.read'`;
    for (const path of [payments, `/payments/${ownSite.payment}`]) {
      const refused = await client.get(path).expect(403);
      expect(refused.body).toEqual(forbiddenBody);
    }
    await client.get(`/membership-periods?memberId=${ownSite.member}&limit=12`).expect(200);

    await admin`DELETE FROM app.staff_role_permissions
      WHERE staff_role_id = ${roles.receipts} AND permission_key = 'payments.collect'`;
    const refused = await client.post('/payments')
      .set('Idempotency-Key', idempotencyKey())
      .send({ periodId: refusedPeriod, amountMinor: '25000' })
      .expect(403);
    expect(refused.body).toEqual(forbiddenBody);
    expect(await admin`SELECT id FROM app.payments WHERE membership_period_id = ${refusedPeriod}`).toHaveLength(0);
  });
});
