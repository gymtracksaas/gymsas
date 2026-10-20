import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import {
  MembershipPeriodsController,
  PaymentsController,
} from '../src/payments/financial.controller.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { FinancialWriteService } from '../src/payments/financial-write.service.js';
import {
  customerFixture,
  expectDatabaseCode,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import {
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
 * AUTHORED UNDER THE NO-DATABASE PHASE. This suite has NOT been executed: no
 * PostgreSQL cluster was started, no database connection was opened and no
 * Docker container was launched while authoring it. It is the restricted
 * PostgreSQL acceptance of the coordinated GYM-93 revision and belongs to the
 * isolated PostgreSQL job (`pnpm test:database`, the database-validation CI
 * job). It requires that revision to contain, together:
 *   - the API route bindings of GYM-93 (financial-read.service.ts and
 *     financial-write.service.ts),
 *   - GYM-92's `memberships.read` branch
 *     (supabase/migrations/20261019200000_membership_permissions.sql), because
 *     the trigger `private.validate_membership_period` reads app.memberships
 *     under the caller's RLS context, and
 *   - GYM-93's forward RLS branch
 *     (supabase/migrations/20261019220000_financial_permissions.sql).
 * Nothing in this file is a claim that it passes.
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

async function buildApp(rollout: RbacRolloutState): Promise<INestApplication> {
  const module = await Test.createTestingModule({
    controllers: [MembershipPeriodsController, PaymentsController],
    providers: [
      SupabaseJwtGuard,
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: RbacRolloutState, useValue: rollout },
      {
        provide: FinancialReadService,
        useValue: new FinancialReadService(database, rollout),
      },
      {
        provide: FinancialWriteService,
        useValue: new FinancialWriteService(database, rollout),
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

beforeAll(async () => {
  harness = await startCustomerPostgres();
  admin = harness.admin;
  database = harness.database;

  await admin`INSERT INTO auth.users VALUES
    (${uPeriodsRead}),(${uPaymentsRead}),(${uPaymentsOnly}),(${uGenerate}),
    (${uGeneratePartial}),(${uRevoked}),(${uGrantRemoved}),(${uSiteRemoved}),
    (${uSuspended}),(${uForeign}),(${uZeroSite}),(${uNoGrant})`;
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
    (${roleForeign},${rif},'Rif desk',1)`;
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
    (${roleForeign},'payments.read')`;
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
    (${mNoGrant},${atlas},${uNoGrant},NULL,${roleNoGrant})`;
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
    (${id(371)},${atlas},${mNoGrant},${atlasOne})`;
  // uZeroSite deliberately holds no site assignment: a site-scoped action with
  // no assigned site must see nothing and write nothing. uNoGrant holds a site
  // assignment and can read the agreement, but no financial action at all.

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

    // The settlement-derived state is truthful for a settled receipt ...
    const settled = await api(app, 'paymentsRead')
      .get(`/payments/${paymentAtlasOne}`)
      .expect(200);
    expect(settled.body).toMatchObject({
      id: paymentAtlasOne,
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
    await api(app, 'paymentsRead').get('/payments').expect(200);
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
});
