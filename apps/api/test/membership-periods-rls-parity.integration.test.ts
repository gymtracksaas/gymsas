import { sql } from 'drizzle-orm';

import { DatabaseService } from '../src/database/database.service.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const {
  atlas, rif, suspendedOrg, atlasOne, atlasTwo, rifOnly, suspendedSite,
  dualUser, atlasOwner, atlasManager, zeroSiteManager, platformOnly, revokedManager,
  suspendedOwner,
} = customerFixture;

const uPeriodsRead = id(600);
const uPeriodsReadRevokedAssignment = id(601);
const uPeriodsReadRevokedMembership = id(602);
const uPaymentsCollect = id(603);
const uPaymentsReadOnly = id(604);
const uSummaryOnly = id(605);
const uRevokedAssignmentManager = id(606);
const uUnassigned = id(607);
const uRifOwner = id(608);
const uPeriodsBothSites = id(609);
const uGatedManager = id(610);

const rolePeriodsRead = id(620);
const rolePaymentsCollect = id(621);
const rolePaymentsRead = id(622);
const roleSummaryOnly = id(623);

const mPeriodsRead = id(630);
const mPeriodsReadRevokedAssignment = id(631);
const mPeriodsReadRevokedMembership = id(632);
const mPaymentsCollect = id(633);
const mPaymentsReadOnly = id(634);
const mSummaryOnly = id(635);
const mRevokedAssignmentManager = id(636);
const mRifOwner = id(637);
const mPeriodsBothSites = id(638);
const mGatedManager = id(639);

const aPeriodsRead = id(640);
const aPeriodsReadRevoked = id(641);
const aPeriodsReadRevokedMembership = id(642);
const aPaymentsCollect = id(643);
const aPaymentsReadOnly = id(644);
const aSummaryOnly = id(645);
const aRevokedAssignmentManager = id(646);
const aRevokedManager = id(647);
const aPeriodsBothSites = id(648);
const aPeriodsBothSitesTwo = id(649);
const aGatedManager = id(650);

const periodAtlasOne = id(700);
const periodAtlasTwo = id(701);
const periodRif = id(702);
const periodSuspended = id(703);

const paymentAtlasOne = id(710);
const paymentAtlasTwo = id(711);
const paymentAtlasTwoX = id(712);
const paymentRif = id(713);
const paymentSuspended = id(714);

const settlementAtlasOne = id(720);
const settlementAtlasTwo = id(721);
const settlementRif = id(722);
const settlementSuspended = id(723);

const reversalAtlasTwo = id(730);

const tables = {
  membership_periods: sql`SELECT id FROM app.membership_periods ORDER BY id`,
  payments: sql`SELECT id FROM app.payments ORDER BY id`,
  payment_reversals: sql`SELECT id FROM app.payment_reversals ORDER BY id`,
  period_settlements: sql`SELECT id FROM app.period_settlements ORDER BY id`,
} as const;

type VisibleTable = keyof typeof tables;

const allEmpty = {
  membership_periods: [],
  payments: [],
  payment_reversals: [],
  period_settlements: [],
} as const satisfies Record<VisibleTable, readonly string[]>;

const expectedVisibility: Record<string, Record<VisibleTable, readonly string[]>> = {
  owner: {
    membership_periods: [periodAtlasOne, periodAtlasTwo],
    payments: [paymentAtlasOne, paymentAtlasTwo, paymentAtlasTwoX],
    payment_reversals: [reversalAtlasTwo],
    period_settlements: [settlementAtlasOne],
  },
  manager: {
    membership_periods: [periodAtlasOne],
    payments: [paymentAtlasOne],
    payment_reversals: [],
    period_settlements: [settlementAtlasOne],
  },
  'zero-site manager': allEmpty,
  'dual-organization manager': {
    membership_periods: [periodAtlasOne, periodRif],
    payments: [paymentAtlasOne, paymentRif],
    payment_reversals: [],
    period_settlements: [settlementAtlasOne, settlementRif],
  },
  'revoked membership manager': allEmpty,
  'revoked assignment manager': allEmpty,
  'suspended organization owner': {
    membership_periods: [periodSuspended],
    payments: [paymentSuspended],
    payment_reversals: [],
    period_settlements: [settlementSuspended],
  },
  'foreign organization owner': {
    membership_periods: [periodRif],
    payments: [paymentRif],
    payment_reversals: [],
    period_settlements: [settlementRif],
  },
  'platform-only administrator': allEmpty,
  'unassigned authenticated user': allEmpty,
  'missing identity': allEmpty,
  'gated manager': allEmpty,
  'periods.read site one': {
    membership_periods: [periodAtlasOne],
    payments: [],
    payment_reversals: [],
    period_settlements: [settlementAtlasOne],
  },
  'periods.read revoked assignment': allEmpty,
  'periods.read revoked membership': allEmpty,
  'periods.read both sites': {
    membership_periods: [periodAtlasOne, periodAtlasTwo],
    payments: [],
    payment_reversals: [],
    period_settlements: [settlementAtlasOne],
  },
  'payments.collect site two': {
    membership_periods: [periodAtlasTwo],
    payments: [paymentAtlasTwo, paymentAtlasTwoX],
    payment_reversals: [reversalAtlasTwo],
    period_settlements: [],
  },
  'payments.read only': allEmpty,
  'summary only site one': {
    membership_periods: [],
    payments: [paymentAtlasOne, paymentAtlasTwo],
    payment_reversals: [reversalAtlasTwo],
    period_settlements: [],
  },
};

const collectingSiteVisibility: typeof expectedVisibility = {
  ...expectedVisibility,
  manager: {
    ...expectedVisibility.manager,
    payments: [paymentAtlasOne, paymentAtlasTwo],
    payment_reversals: [reversalAtlasTwo],
  },
  'dual-organization manager': {
    ...expectedVisibility['dual-organization manager'],
    payments: [paymentAtlasOne, paymentAtlasTwo, paymentRif],
    payment_reversals: [reversalAtlasTwo],
  },
};

const actors: Record<string, string> = {
  owner: atlasOwner,
  manager: atlasManager,
  'zero-site manager': zeroSiteManager,
  'dual-organization manager': dualUser,
  'revoked membership manager': revokedManager,
  'revoked assignment manager': uRevokedAssignmentManager,
  'suspended organization owner': suspendedOwner,
  'foreign organization owner': uRifOwner,
  'platform-only administrator': platformOnly,
  'unassigned authenticated user': uUnassigned,
  'missing identity': '',
  'gated manager': uGatedManager,
  'periods.read site one': uPeriodsRead,
  'periods.read revoked assignment': uPeriodsReadRevokedAssignment,
  'periods.read revoked membership': uPeriodsReadRevokedMembership,
  'periods.read both sites': uPeriodsBothSites,
  'payments.collect site two': uPaymentsCollect,
  'payments.read only': uPaymentsReadOnly,
  'summary only site one': uSummaryOnly,
};

let harness: CustomerPostgresHarness | undefined;
const previousPolicyVersion = '20261216013713';
const candidatePolicyVersion = '20261216174345';
const fixtureTime = new Date(Date.now() - 60_000);
const gateExpiry = new Date(fixtureTime.getTime() + 72 * 3_600_000);
let database: DatabaseService;

async function seedFixture(admin: CustomerPostgresHarness['admin']) {
  await admin`INSERT INTO auth.users VALUES
    (${uPeriodsRead}), (${uPeriodsReadRevokedAssignment}), (${uPeriodsReadRevokedMembership}),
    (${uPaymentsCollect}), (${uPaymentsReadOnly}), (${uSummaryOnly}),
    (${uRevokedAssignmentManager}), (${uUnassigned}), (${uRifOwner}),
    (${uPeriodsBothSites}), (${uGatedManager})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
    (${rolePeriodsRead}, ${atlas}, 'Membership periods desk', 1),
    (${rolePaymentsCollect}, ${atlas}, 'Cash collection desk', 1),
    (${rolePaymentsRead}, ${atlas}, 'Receipts read desk', 1),
    (${roleSummaryOnly}, ${atlas}, 'Cash summary desk', 1)`;
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
    (${rolePeriodsRead}, 'periods.read'),
    (${rolePaymentsCollect}, 'payments.collect'),
    (${rolePaymentsRead}, 'payments.read'),
    (${roleSummaryOnly}, 'payments.summary.read')`;
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id, revoked_at) VALUES
    (${mPeriodsRead}, ${atlas}, ${uPeriodsRead}, NULL, ${rolePeriodsRead}, NULL),
    (${mPeriodsReadRevokedAssignment}, ${atlas}, ${uPeriodsReadRevokedAssignment}, NULL, ${rolePeriodsRead}, NULL),
    (${mPeriodsReadRevokedMembership}, ${atlas}, ${uPeriodsReadRevokedMembership}, NULL, ${rolePeriodsRead}, ${fixtureTime}),
    (${mPaymentsCollect}, ${atlas}, ${uPaymentsCollect}, NULL, ${rolePaymentsCollect}, NULL),
    (${mPaymentsReadOnly}, ${atlas}, ${uPaymentsReadOnly}, NULL, ${rolePaymentsRead}, NULL),
    (${mSummaryOnly}, ${atlas}, ${uSummaryOnly}, NULL, ${roleSummaryOnly}, NULL),
    (${mRevokedAssignmentManager}, ${atlas}, ${uRevokedAssignmentManager}, 'manager', NULL, NULL),
    (${mRifOwner}, ${rif}, ${uRifOwner}, 'owner', NULL, NULL),
    (${mPeriodsBothSites}, ${atlas}, ${uPeriodsBothSites}, NULL, ${rolePeriodsRead}, NULL),
    (${mGatedManager}, ${atlas}, ${uGatedManager}, 'manager', NULL, NULL)`;
  await admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id, revoked_at) VALUES
    (${aPeriodsRead}, ${atlas}, ${mPeriodsRead}, ${atlasOne}, NULL),
    (${aPeriodsReadRevoked}, ${atlas}, ${mPeriodsReadRevokedAssignment}, ${atlasOne}, ${fixtureTime}),
    (${aPeriodsReadRevokedMembership}, ${atlas}, ${mPeriodsReadRevokedMembership}, ${atlasOne}, NULL),
    (${aPaymentsCollect}, ${atlas}, ${mPaymentsCollect}, ${atlasTwo}, NULL),
    (${aPaymentsReadOnly}, ${atlas}, ${mPaymentsReadOnly}, ${atlasOne}, NULL),
    (${aSummaryOnly}, ${atlas}, ${mSummaryOnly}, ${atlasOne}, NULL),
    (${aRevokedAssignmentManager}, ${atlas}, ${mRevokedAssignmentManager}, ${atlasOne}, ${fixtureTime}),
    (${aRevokedManager}, ${atlas}, ${id(35)}, ${atlasOne}, NULL),
    (${aPeriodsBothSites}, ${atlas}, ${mPeriodsBothSites}, ${atlasOne}, NULL),
    (${aPeriodsBothSitesTwo}, ${atlas}, ${mPeriodsBothSites}, ${atlasTwo}, NULL),
    (${aGatedManager}, ${atlas}, ${mGatedManager}, ${atlasOne}, NULL)`;
  await admin`INSERT INTO private.credential_gates(
      auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before)
    VALUES (${uGatedManager}, 1, 'change_required', ${atlas}, ${fixtureTime}, ${gateExpiry}, ${fixtureTime})`;
  await admin`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
      starts_on, ends_on_exclusive, due_date, price_minor, status) VALUES
    (${periodAtlasOne}, ${atlas}, ${atlasOne}, ${id(50)}, ${id(70)}, '2026-10-01', '2026-11-01', '2026-10-01', 25000, 'expected'),
    (${periodAtlasTwo}, ${atlas}, ${atlasTwo}, ${id(51)}, ${id(71)}, '2026-10-01', '2026-11-01', '2026-10-01', 25000, 'expected'),
    (${periodRif}, ${rif}, ${rifOnly}, ${id(52)}, ${id(72)}, '2026-10-01', '2026-11-01', '2026-10-01', 25000, 'expected'),
    (${periodSuspended}, ${suspendedOrg}, ${suspendedSite}, ${id(53)}, ${id(73)}, '2026-10-01', '2026-11-01', '2026-10-01', 25000, 'expected')`;
  await admin`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor,
      received_at, recorded_at, recorded_by_auth_user_id, collected_site_id) VALUES
    (${paymentAtlasOne}, ${atlas}, ${periodAtlasOne}, 25000, ${fixtureTime}, ${fixtureTime}, ${atlasOwner}, ${atlasOne}),
    (${paymentAtlasTwo}, ${atlas}, ${periodAtlasTwo}, 25000, ${fixtureTime}, ${fixtureTime}, ${atlasManager}, ${atlasOne}),
    (${paymentAtlasTwoX}, ${atlas}, ${periodAtlasTwo}, 25000, ${fixtureTime}, ${fixtureTime}, ${atlasOwner}, ${atlasTwo}),
    (${paymentRif}, ${rif}, ${periodRif}, 25000, ${fixtureTime}, ${fixtureTime}, ${uRifOwner}, ${rifOnly}),
    (${paymentSuspended}, ${suspendedOrg}, ${periodSuspended}, 25000, ${fixtureTime}, ${fixtureTime}, ${suspendedOwner}, ${suspendedSite})`;
  await admin`INSERT INTO app.period_settlements(id, organization_id, membership_period_id, payment_id) VALUES
    (${settlementAtlasOne}, ${atlas}, ${periodAtlasOne}, ${paymentAtlasOne}),
    (${settlementAtlasTwo}, ${atlas}, ${periodAtlasTwo}, ${paymentAtlasTwo}),
    (${settlementRif}, ${rif}, ${periodRif}, ${paymentRif}),
    (${settlementSuspended}, ${suspendedOrg}, ${periodSuspended}, ${paymentSuspended})`;
  await admin`INSERT INTO app.payment_reversals(id, organization_id, payment_id, reversed_by_auth_user_id, reason)
    VALUES (${reversalAtlasTwo}, ${atlas}, ${paymentAtlasTwo}, ${atlasOwner}, 'Synthetic correction')`;
}

async function visibleRows(authUserId: string, runtime = database) {
  return runtime.withIdentity(authUserId, async (tx) => {
    const result: Record<VisibleTable, string[]> = {
      membership_periods: [],
      payments: [],
      payment_reversals: [],
      period_settlements: [],
    };
    for (const table of Object.keys(tables) as VisibleTable[]) {
      const rows = await tx.execute<{ id: string }>(tables[table]);
      result[table] = rows.map((row) => row.id);
    }
    return result;
  });
}

async function visibilityMatrix(runtime: DatabaseService) {
  const observed: Record<string, Awaited<ReturnType<typeof visibleRows>>> = {};
  for (const [actorName, authUserId] of Object.entries(actors)) {
    observed[actorName] = await visibleRows(authUserId, runtime);
  }
  return observed;
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  database = harness.database;
  await seedFixture(harness.admin);
}, 180_000);

afterAll(async () => {
  if (harness) await harness.close();
});

it('keeps the exact membership-period visibility matrix for every actor and table', async () => {
  expect(await visibilityMatrix(database)).toEqual(collectingSiteVisibility);
  expect(await visibleRows(atlasOwner)).not.toEqual(await visibleRows(''));
  expect(await visibleRows(platformOnly)).toEqual(allEmpty);
  const platformRows = await database.withIdentity(platformOnly, (tx) =>
    tx.execute<{ auth_user_id: string }>(sql`SELECT auth_user_id FROM private.platform_admins`));
  expect(platformRows.map((row) => row.auth_user_id)).toEqual([platformOnly]);
  const ownerGateRows = await database.withIdentity(atlasOwner, (tx) =>
    tx.execute<{ auth_user_id: string }>(sql`SELECT auth_user_id FROM private.credential_gates`));
  expect(ownerGateRows).toEqual([]);
  const gatedRows = await database.withIdentity(uGatedManager, (tx) =>
    tx.execute<{ auth_user_id: string }>(sql`SELECT auth_user_id FROM private.credential_gates`));
  expect(gatedRows.map((row) => row.auth_user_id)).toEqual([uGatedManager]);
  const foreignPeriods = await database.withIdentity(atlasOwner, (tx) =>
    tx.execute<{ id: string }>(sql`SELECT id FROM app.membership_periods WHERE organization_id = ${rif} ORDER BY id`));
  expect(foreignPeriods).toEqual([]);
  const foreignOwnerPeriods = await database.withIdentity(uRifOwner, (tx) =>
    tx.execute<{ id: string }>(sql`SELECT id FROM app.membership_periods WHERE organization_id = ${atlas} ORDER BY id`));
  expect(foreignOwnerPeriods).toEqual([]);
});

it('keeps identity transaction-local across tenants sharing one runtime connection', async () => {
  expect((await visibleRows(dualUser)).membership_periods).toEqual([periodAtlasOne, periodRif]);
  expect((await visibleRows(atlasManager)).membership_periods).toEqual([periodAtlasOne]);
  expect((await visibleRows(uPeriodsReadRevokedMembership)).membership_periods).toEqual([]);
  expect((await visibleRows(atlasOwner)).membership_periods).toEqual([periodAtlasOne, periodAtlasTwo]);
  expect((await visibleRows('')).membership_periods).toEqual([]);
  const backendIdentity = (actor: string) => database.withIdentity(actor, async (tx) => {
    const [identity] = await tx.execute<{ pid: number; actor: string | null; periods: string[] }>(sql`
      SELECT pg_backend_pid() AS pid,
        NULLIF(current_setting('gymtrack.auth_user_id', true), '') AS actor,
        to_jsonb(ARRAY(SELECT id::text FROM app.membership_periods ORDER BY id)) AS periods
    `);
    return identity;
  });
  const first = await backendIdentity(dualUser);
  const second = await backendIdentity(atlasOwner);
  const [outside] = await database.db.execute<{ pid: number; actor: string | null; visible: boolean }>(sql`
    SELECT pg_backend_pid() AS pid,
      NULLIF(current_setting('gymtrack.auth_user_id', true), '') AS actor,
      EXISTS (SELECT 1 FROM app.membership_periods) AS visible
  `);
  expect(first).toMatchObject({ actor: dualUser, periods: [periodAtlasOne, periodRif] });
  expect(first?.pid).toBeGreaterThan(0);
  expect(second).toEqual({
    pid: first?.pid, actor: atlasOwner, periods: [periodAtlasOne, periodAtlasTwo],
  });
  expect(outside).toEqual({ pid: first?.pid, actor: null, visible: false });
});

async function visibilityAtMigration(throughVersion: string) {
  const isolated = await startCustomerPostgres({ isolation: 'cluster', throughVersion });
  try {
    await seedFixture(isolated.admin);
    return await visibilityMatrix(isolated.database);
  } finally {
    await isolated.close();
  }
}

it('keeps permitted rows unchanged across the membership-period policy migration', async () => {
  const previousRows = await visibilityAtMigration(previousPolicyVersion);
  const candidateRows = await visibilityAtMigration(candidatePolicyVersion);
  expect(previousRows).toEqual(expectedVisibility);
  expect(candidateRows).toEqual(previousRows);
});

async function visibilityMismatches() {
  const mismatches: string[] = [];
  const matrix = await visibilityMatrix(database);
  for (const [actorName, actual] of Object.entries(matrix)) {
    const expected = collectingSiteVisibility[actorName];
    for (const table of Object.keys(tables) as VisibleTable[]) {
      if (JSON.stringify(actual[table]) !== JSON.stringify(expected[table])) {
        mismatches.push(`${actorName} ${table}: expected ${JSON.stringify(expected[table])}, got ${JSON.stringify(actual[table])}`);
      }
    }
  }
  return mismatches;
}

async function policyExpression(admin: CustomerPostgresHarness['admin']) {
  const [row] = await admin<{ qual: string | null }[]>`
    SELECT pg_get_expr(polqual, polrelid) AS qual
    FROM pg_policy
    WHERE polrelid = 'app.membership_periods'::regclass
      AND polname = 'membership_periods_staff_select'`;
  if (!row?.qual) throw new Error('Missing membership_periods_staff_select policy');
  return row.qual;
}

async function replacePolicy(admin: CustomerPostgresHarness['admin'], expression: string) {
  await admin.unsafe(`ALTER POLICY membership_periods_staff_select ON app.membership_periods USING (${expression})`);
}

it('detects a deliberately weakened policy predicate', async () => {
  if (!harness) throw new Error('Candidate policy harness was not initialized');
  const { admin } = harness;
  const original = await policyExpression(admin);
  await replacePolicy(admin, 'true');
  try {
    const mismatches = await visibilityMismatches();
    expect(mismatches.some((mismatch) => mismatch.startsWith('revoked assignment manager membership_periods:'))).toBe(true);
    expect(mismatches.some((mismatch) => mismatch.startsWith('summary only site one membership_periods:'))).toBe(true);
  } finally {
    await replacePolicy(admin, original);
  }
  expect(await visibilityMismatches()).toEqual([]);
});
