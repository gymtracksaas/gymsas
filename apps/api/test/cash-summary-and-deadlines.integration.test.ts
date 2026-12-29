import { readFileSync } from 'node:fs';
import type { Server, ServerResponse } from 'node:http';
import { ConfigService } from '@nestjs/config';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { AggregationTemporality, InMemoryMetricExporter } from '@opentelemetry/sdk-metrics';
import request from 'supertest';
import { readTelemetrySettings } from '../src/telemetry/telemetry.config.js';
import { createTelemetry } from '../src/telemetry/telemetry.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime, type TelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import { vi } from 'vitest';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { PostgresJsTransaction } from 'drizzle-orm/postgres-js';

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DashboardOverviewController } from '../src/dashboard-overview/dashboard-overview.controller.js';
import { DashboardOverviewService } from '../src/dashboard-overview/dashboard-overview.service.js';
import {
  DatabaseService,
  RUNTIME_DATABASE_CLIENT_OPTIONS,
  type DatabaseTransaction,
} from '../src/database/database.service.js';
import {
  MembershipPeriodsController,
  PaymentsController,
} from '../src/payments/financial.controller.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { FinancialWriteService } from '../src/payments/financial-write.service.js';
import { MembershipDeadlinesController } from '../src/membership-deadlines/membership-deadlines.controller.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { CustomerDomainError } from '../src/customer-domain/errors/customer-domain.error.js';
import { bindStaffAdminScope } from '../src/staff/staff-scope.js';
import { RenewalService } from '../src/membership-deadlines/renewal.service.js';
import {
  customerFixture,
  holdPoolSlots,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import { forbiddenBody, memberApi } from './support/member-rbac-support.js';
import {
  compareLedgerPage,
  expectedLedgerPage,
  incidentFilterCases,
  incidentOrganizationId,
  incidentOtherOrganizationId,
  incidentOwnerId,
  resolveIncidentPayments,
  incidentRevokedId,
  incidentSiteCasablancaId,
  incidentSiteTokyoId,
  incidentStaffId,
  incidentOtherOwnerId,
  ramadanFilterCases,
  ramadanPayments,
  seedLedgerFixtures,
} from './performance/ledger-fixture.js';

const {
  atlas,
  rif,
  atlasOwner,
  atlasManager,
  revokedManager,
  atlasOne,
  atlasTwo,
  rifOnly,
} = customerFixture;

const uSummary = id(300);
const uCollectOnly = id(301);
const uDeadlines = id(302);
const uDeadlinesMinimal = id(303);
const uMembershipsOnly = id(304);
const uForeign = id(305);
const uAssistantA = id(306);
const uAssistantB = id(307);
const uPaymentsRead = id(308);
const uCollectDeadlines = id(309);
const uDeadlinesPartial = id(310);

const roleSummary = id(320);
const roleCollectOnly = id(321);
const roleDeadlines = id(322);
const roleDeadlinesMinimal = id(323);
const roleMembershipsOnly = id(324);
const roleForeign = id(325);
const roleAssistantA = id(326);
const roleAssistantB = id(327);
const rolePaymentsRead = id(328);
const roleCollectDeadlines = id(329);
const roleDeadlinesPartial = id(330);

const mSummary = id(340);
const mCollectOnly = id(341);
const mDeadlines = id(342);
const mDeadlinesMinimal = id(343);
const mMembershipsOnly = id(344);
const mForeign = id(345);
const mAssistantA = id(346);
const mAssistantB = id(347);
const mPaymentsRead = id(348);
const mCollectDeadlines = id(349);
const mDeadlinesPartial = id(350);

const aSummary = id(360);
const aCollectOnly = id(361);
const aDeadlines = id(362);
const aDeadlinesMinimal = id(363);
const aMembershipsOnly = id(364);
const aForeign = id(365);
const aPaymentsRead = id(366);
const aCollectDeadlines = id(367);
const aDeadlinesPartial = id(368);

const customerLedgerOne = id(400);
const customerLedgerTwo = id(401);
const customerExpired = id(402);
const customerSiteTwo = id(403);
const customerActive = id(404);
const customerOverdue = id(405);
const customerSuperseded = id(406);
const customerTokyo = id(407);

const planLedger = id(410);
const planDeadlines = id(411);

const membershipLedgerOne = id(420);
const membershipLedgerTwo = id(421);
const membershipExpiredPaid = id(422);
const membershipSuperseded = id(423);
const membershipRecordedExpired = id(424);
const membershipActive = id(425);
const membershipOverdue = id(426);
const membershipExpiredSiteTwo = id(427);
const membershipSuccessor = id(428);
const membershipLedgerTokyo = id(429);

const periodLedgerOne = id(430);
const periodLedgerTwo = id(431);
const periodExpiredPaid = id(432);
const periodOverdue = id(433);
const periodLedgerTokyo = id(434);

const paymentToday = id(440);
const paymentYesterday = id(441);
const paymentWeek = id(442);
const paymentMonth = id(443);
const paymentOld = id(444);
const paymentExpiredSettle = id(445);
const paymentLarge = id(446);
const paymentTokyo = id(447);
const paymentTokyoPrev = id(448);
const reversalYesterday = id(450);

const siteTokyo = id(460);

const cashGym = id(600);
const cashNorth = id(601);
const cashSouth = id(602);
const uCashSupervisor = id(603);
const roleCashSupervisor = id(604);
const mCashSupervisor = id(605);
const aCashNorth = id(606);
const aCashSouth = id(607);

const fullRollout = new RbacRolloutState([
  'payments.summary.read',
  'payments.collect',
  'payments.read',
  'periods.read',
  'memberships.read',
  'members.read',
  'plans.read',
]);
const disabledRollout = new RbacRolloutState();
const partialRollout = new RbacRolloutState(['memberships.read', 'members.read']);

const emailAssistantA = 'assistant.a@atlas.test';
const emailAssistantB = 'assistant.b@atlas.test';

const amountLarge = 9007199254740993n;

let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;
let app: INestApplication;
let disabledApp: INestApplication;
let partialApp: INestApplication;

const api = memberApi;

const CASABLANCA = 'Africa/Casablanca';
const TOKYO = 'Asia/Tokyo';

const siteNames: Record<string, string> = {
  [atlasOne]: 'Atlas One',
  [atlasTwo]: 'Atlas Two',
  [siteTokyo]: 'Atlas Tokyo',
};

type SiteBoundaries = { day: Date; week: Date; month: Date };

type FixturePayment = {
  id: string;
  siteId: string;
  timezone: string;
  amountMinor: bigint;
  receivedAt: Date;
  recordedBy: string;
  reversed: boolean;
  reversedAt?: Date;
};

let fixturePayments: FixturePayment[] = [];

function bucketFor(
  payments: FixturePayment[],
  boundaries: Map<string, SiteBoundaries>,
  period: 'day' | 'week' | 'month',
) {
  let count = 0;
  let net = 0n;
  let reversedCount = 0;
  let reversedAmount = 0n;
  for (const payment of payments) {
    const boundary = boundaries.get(payment.timezone)![period];
    if (payment.reversed) {
      if ((payment.reversedAt ?? payment.receivedAt).getTime() < boundary.getTime()) continue;
      reversedCount += 1;
      reversedAmount += payment.amountMinor;
      continue;
    }
    if (payment.receivedAt.getTime() < boundary.getTime()) continue;
    count += 1;
    net += payment.amountMinor;
  }
  return {
    count,
    netAmountMinor: net.toString(),
    reversedCount,
    reversedAmountMinor: reversedAmount.toString(),
  };
}

function expectedSummary(
  payments: FixturePayment[],
  boundaries: Map<string, SiteBoundaries>,
  emailOf: (authUserId: string) => string | null,
) {
  const siteIds = [...new Set(payments.map((payment) => payment.siteId))].sort((left, right) => {
    const byName = siteNames[left]! < siteNames[right]!
      ? -1
      : siteNames[left]! > siteNames[right]!
        ? 1
        : 0;
    return byName || (left < right ? -1 : left > right ? 1 : 0);
  });
  const sites = siteIds.map((siteId) => {
    const sitePayments = payments.filter((payment) => payment.siteId === siteId);
    return {
      siteId,
      siteName: siteNames[siteId],
      today: bucketFor(sitePayments, boundaries, 'day'),
      week: bucketFor(sitePayments, boundaries, 'week'),
      month: bucketFor(sitePayments, boundaries, 'month'),
    };
  });
  const assistantIds = [...new Set(payments.map((payment) => payment.recordedBy))]
    .sort((left, right) => {
      const leftEmail = emailOf(left) ?? '~';
      const rightEmail = emailOf(right) ?? '~';
      const byEmail = leftEmail < rightEmail ? -1 : leftEmail > rightEmail ? 1 : 0;
      return byEmail || (left < right ? -1 : left > right ? 1 : 0);
    });
  const assistants = assistantIds.map((authUserId) => {
    const own = payments.filter((payment) => payment.recordedBy === authUserId);
    return {
      authUserId,
      email: emailOf(authUserId),
      today: bucketFor(own, boundaries, 'day'),
      week: bucketFor(own, boundaries, 'week'),
      month: bucketFor(own, boundaries, 'month'),
    };
  });
  return {
    currency: 'MAD',
    today: bucketFor(payments, boundaries, 'day'),
    week: bucketFor(payments, boundaries, 'week'),
    month: bucketFor(payments, boundaries, 'month'),
    sites,
    assistants,
  };
}

const jwtUsers: Record<string, string> = {
  owner: atlasOwner,
  manager: atlasManager,
  revoked: revokedManager,
  summary: uSummary,
  collectOnly: uCollectOnly,
  deadlines: uDeadlines,
  deadlinesMinimal: uDeadlinesMinimal,
  membershipsOnly: uMembershipsOnly,
  foreign: uForeign,
  paymentsRead: uPaymentsRead,
  collectDeadlines: uCollectDeadlines,
  deadlinesPartial: uDeadlinesPartial,
  suspendedOwner: customerFixture.suspendedOwner,
  caisseOwner: incidentOwnerId,
  caisseStaff: incidentStaffId,
  caisseRevoked: incidentRevokedId,
  caisseOtherOwner: incidentOtherOwnerId,
  cashSupervisor: uCashSupervisor,
  platformAdmin: customerFixture.platformOnly,
};
const verifyJwt = async (token: string) => {
  const userId = jwtUsers[token];
  if (!userId) throw new Error('Invalid synthetic JWT');
  return { id: userId };
};

async function buildApp(
  rollout: RbacRolloutState,
  db: DatabaseService = database,
  configure?: (target: INestApplication) => void,
): Promise<INestApplication> {
  const gate = new CredentialGateService(db);
  const module = await Test.createTestingModule({
    controllers: [DashboardOverviewController, MembershipPeriodsController, PaymentsController, MembershipDeadlinesController],
    providers: [
      SupabaseJwtGuard,
      DashboardOverviewService,
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: CredentialGateService, useValue: gate },
      { provide: RbacRolloutState, useValue: rollout },
      {
        provide: FinancialReadService,
        useValue: new FinancialReadService(db, rollout),
      },
      {
        provide: FinancialWriteService,
        useValue: new FinancialWriteService(db, rollout),
      },
      {
        provide: MembershipDeadlinesService,
        useValue: new MembershipDeadlinesService(db, rollout, gate),
      },
      { provide: RenewalService, useValue: new RenewalService(db) },
    ],
  }).compile();
  const target = module.createNestApplication();
  configure?.(target);
  await target.init();
  return target;
}

async function siteBoundaries(timezone: string) {
  const rows = await admin`
    SELECT (date_trunc('day', now() AT TIME ZONE ${timezone}) AT TIME ZONE ${timezone}) AS day,
           (date_trunc('week', now() AT TIME ZONE ${timezone}) AT TIME ZONE ${timezone}) AS week,
           (date_trunc('month', now() AT TIME ZONE ${timezone}) AT TIME ZONE ${timezone}) AS month`;
  const row = rows[0] as { day: Date; week: Date; month: Date };
  return { day: row.day, week: row.week, month: row.month };
}

async function collectionDates(): Promise<Map<string, string>> {
  const rows = await admin`
    SELECT p.id, (p.received_at AT TIME ZONE s.timezone)::date::text AS local_date
    FROM app.payments p JOIN app.sites s
      ON s.organization_id = p.organization_id AND s.id = p.collected_site_id
    WHERE p.organization_id = ${atlas}`;
  return new Map(rows.map((row) => [row.id as string, row.local_date as string]));
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  admin = harness.admin;
  database = harness.database;

  await admin`INSERT INTO auth.users VALUES
    (${uSummary}),(${uCollectOnly}),(${uDeadlines}),(${uDeadlinesMinimal}),
    (${uMembershipsOnly}),(${uForeign}),(${uAssistantA}),(${uAssistantB}),
    (${uPaymentsRead}),(${uCollectDeadlines}),(${uDeadlinesPartial})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
    (${roleSummary},${atlas},'Summary desk',1),
    (${roleCollectOnly},${atlas},'Collect desk',1),
    (${roleDeadlines},${atlas},'Deadlines desk',1),
    (${roleDeadlinesMinimal},${atlas},'Deadlines minimal desk',1),
    (${roleMembershipsOnly},${atlas},'Memberships only desk',1),
    (${roleForeign},${rif},'Rif deadlines desk',1),
    (${roleAssistantA},${atlas},'Assistant A',1),
    (${roleAssistantB},${atlas},'Assistant B',1),
    (${rolePaymentsRead},${atlas},'Receipts ledger desk',1),
    (${roleCollectDeadlines},${atlas},'Collect deadlines desk',1),
    (${roleDeadlinesPartial},${atlas},'Deadlines partial desk',1)`;
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
    (${roleSummary},'payments.summary.read'),
    (${roleCollectOnly},'payments.collect'),
    (${roleDeadlines},'memberships.read'),
    (${roleDeadlines},'members.read'),
    (${roleDeadlines},'plans.read'),
    (${roleDeadlines},'periods.read'),
    (${roleDeadlinesMinimal},'memberships.read'),
    (${roleDeadlinesMinimal},'members.read'),
    (${roleMembershipsOnly},'memberships.read'),
    (${roleForeign},'payments.summary.read'),
    (${roleForeign},'memberships.read'),
    (${roleForeign},'members.read'),
    (${rolePaymentsRead},'payments.read'),
    (${rolePaymentsRead},'periods.read'),
    (${roleCollectDeadlines},'payments.collect'),
    (${roleCollectDeadlines},'memberships.read'),
    (${roleCollectDeadlines},'members.read'),
    (${roleDeadlinesPartial},'memberships.read'),
    (${roleDeadlinesPartial},'members.read'),
    (${roleDeadlinesPartial},'plans.read'),
    (${roleDeadlinesPartial},'periods.read')`;
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id, contact_email) VALUES
    (${mSummary},${atlas},${uSummary},NULL,${roleSummary},'summary@atlas.test'),
    (${mCollectOnly},${atlas},${uCollectOnly},NULL,${roleCollectOnly},'collect@atlas.test'),
    (${mDeadlines},${atlas},${uDeadlines},NULL,${roleDeadlines},'deadlines@atlas.test'),
    (${mDeadlinesMinimal},${atlas},${uDeadlinesMinimal},NULL,${roleDeadlinesMinimal},'minimal@atlas.test'),
    (${mMembershipsOnly},${atlas},${uMembershipsOnly},NULL,${roleMembershipsOnly},'memberships@atlas.test'),
    (${mForeign},${rif},${uForeign},NULL,${roleForeign},'foreign@rif.test'),
    (${mAssistantA},${atlas},${uAssistantA},NULL,${roleAssistantA},${emailAssistantA}),
    (${mAssistantB},${atlas},${uAssistantB},NULL,${roleAssistantB},${emailAssistantB}),
    (${mPaymentsRead},${atlas},${uPaymentsRead},NULL,${rolePaymentsRead},'receipts@atlas.test'),
    (${mCollectDeadlines},${atlas},${uCollectDeadlines},NULL,${roleCollectDeadlines},'collect.deadlines@atlas.test'),
    (${mDeadlinesPartial},${atlas},${uDeadlinesPartial},NULL,${roleDeadlinesPartial},'partial@atlas.test')`;
  await admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
    (${aSummary},${atlas},${mSummary},${atlasOne}),
    (${aCollectOnly},${atlas},${mCollectOnly},${atlasOne}),
    (${aDeadlines},${atlas},${mDeadlines},${atlasOne}),
    (${aDeadlinesMinimal},${atlas},${mDeadlinesMinimal},${atlasOne}),
    (${aMembershipsOnly},${atlas},${mMembershipsOnly},${atlasOne}),
    (${aForeign},${rif},${mForeign},${rifOnly}),
    (${aPaymentsRead},${atlas},${mPaymentsRead},${atlasOne}),
    (${aCollectDeadlines},${atlas},${mCollectDeadlines},${atlasOne}),
    (${aDeadlinesPartial},${atlas},${mDeadlinesPartial},${atlasOne})`;

  await admin`INSERT INTO app.sites(id,organization_id,name,timezone) VALUES
    (${siteTokyo},${atlas},'Atlas Tokyo',${TOKYO})`;
  await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone,status) VALUES
    (${customerLedgerOne},${atlas},${atlasOne},'Ledger','One','+212610000001','active'),
    (${customerLedgerTwo},${atlas},${atlasTwo},'Ledger','Two','+212610000002','active'),
    (${customerExpired},${atlas},${atlasOne},'Expired','Paid','+212610000003','active'),
    (${customerSiteTwo},${atlas},${atlasTwo},'Site','Two','+212610000004','active'),
    (${customerActive},${atlas},${atlasOne},'Active','Member','+212610000005','active'),
    (${customerOverdue},${atlas},${atlasOne},'Overdue','Member','+212610000006','active'),
    (${customerSuperseded},${atlas},${atlasOne},'Superseded','Renewal','+212610000007','active'),
    (${customerTokyo},${atlas},${siteTokyo},'Tokyo','Ledger','+816100000001','active')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES
    (${planLedger},${atlas},'Ledger Monthly',1,250),
    (${planDeadlines},${atlas},'Deadlines Monthly',1,250)`;
  await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status) VALUES
    (${membershipLedgerOne},${atlas},${atlasOne},${customerLedgerOne},${planLedger},(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,CURRENT_DATE + 30,'active'),
    (${membershipLedgerTwo},${atlas},${atlasTwo},${customerLedgerTwo},${planLedger},(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,CURRENT_DATE + 30,'active'),
    (${membershipExpiredPaid},${atlas},${atlasOne},${customerExpired},${planDeadlines},(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,(date_trunc('month',CURRENT_DATE) - INTERVAL '1 day')::date,'active'),
    (${membershipSuperseded},${atlas},${atlasOne},${customerSuperseded},${planDeadlines},(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,(date_trunc('month',CURRENT_DATE) - INTERVAL '5 days')::date,'active'),
    (${membershipSuccessor},${atlas},${atlasOne},${customerSuperseded},${planDeadlines},(date_trunc('month',CURRENT_DATE) - INTERVAL '5 days')::date,CURRENT_DATE + 20,'active'),
    (${membershipRecordedExpired},${atlas},${atlasOne},${customerExpired},${planDeadlines},(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,CURRENT_DATE + 30,'expired'),
    (${membershipActive},${atlas},${atlasOne},${customerActive},${planDeadlines},(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,CURRENT_DATE + 5,'active'),
    (${membershipOverdue},${atlas},${atlasOne},${customerOverdue},${planDeadlines},(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,CURRENT_DATE + 25,'active'),
    (${membershipExpiredSiteTwo},${atlas},${atlasTwo},${customerSiteTwo},${planDeadlines},(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,(date_trunc('month',CURRENT_DATE) - INTERVAL '3 days')::date,'active'),
    (${membershipLedgerTokyo},${atlas},${siteTokyo},${customerTokyo},${planLedger},(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,CURRENT_DATE + 30,'active')`;
  await admin`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status) VALUES
    (${periodLedgerOne},${atlas},${atlasOne},${customerLedgerOne},${membershipLedgerOne},(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,(date_trunc('month',CURRENT_DATE) - INTERVAL '1 month')::date,(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,25000,'expected'),
    (${periodLedgerTwo},${atlas},${atlasTwo},${customerLedgerTwo},${membershipLedgerTwo},(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,(date_trunc('month',CURRENT_DATE) - INTERVAL '1 month')::date,(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,25000,'expected'),
    (${periodExpiredPaid},${atlas},${atlasOne},${customerExpired},${membershipExpiredPaid},(date_trunc('month',CURRENT_DATE) - INTERVAL '1 month')::date,(date_trunc('month',CURRENT_DATE))::date,(date_trunc('month',CURRENT_DATE) - INTERVAL '1 month')::date,25000,'expected'),
    (${periodOverdue},${atlas},${atlasOne},${customerOverdue},${membershipOverdue},(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,(date_trunc('month',CURRENT_DATE) - INTERVAL '1 month')::date,(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,25000,'expected'),
    (${periodLedgerTokyo},${atlas},${siteTokyo},${customerTokyo},${membershipLedgerTokyo},(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,(date_trunc('month',CURRENT_DATE) - INTERVAL '1 month')::date,(date_trunc('month',CURRENT_DATE) - INTERVAL '2 months')::date,25000,'expected')`;

  const nowMs = Date.now();
  const boundaries = new Map<string, SiteBoundaries>();
  boundaries.set(CASABLANCA, await siteBoundaries(CASABLANCA));
  boundaries.set(TOKYO, await siteBoundaries(TOKYO));
  const clamp = (instant: number) => Math.min(instant, nowMs - 60_000);
  const insert = async (
    id: string,
    siteId: string,
    timezone: string,
    amountMinor: bigint,
    receivedAt: Date,
    recordedBy: string,
    reversed: boolean,
    periodId: string,
  ) => {
    await admin`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id) VALUES
      (${id},${atlas},${periodId},${amountMinor.toString()},${receivedAt},${recordedBy},${siteId})`;
    let reversedAt: Date | undefined;
    if (reversed) {
      reversedAt = new Date();
      await admin`INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id) VALUES
        (${atlas},${periodId},${id})`;
      await admin`INSERT INTO app.payment_reversals(id,organization_id,payment_id,reversed_by_auth_user_id,reason,reversed_at) VALUES
        (${reversalYesterday},${atlas},${id},${atlasOwner},'Synthetic correction',now())`;
    }
    fixturePayments.push({ id, siteId, timezone, amountMinor, receivedAt, recordedBy, reversed, reversedAt });
  };
  const casablanca = boundaries.get(CASABLANCA)!;
  const tokyo = boundaries.get(TOKYO)!;
  await insert(
    paymentToday, atlasOne, CASABLANCA, 1000n,
    new Date(casablanca.day.getTime() + 60_000), uAssistantA, false, periodLedgerOne,
  );
  await insert(
    paymentYesterday, atlasOne, CASABLANCA, 25000n,
    new Date(casablanca.day.getTime() - 2 * 3_600_000), uAssistantB, true, periodLedgerOne,
  );
  await insert(
    paymentWeek, atlasTwo, CASABLANCA, 2000n,
    new Date(clamp(casablanca.week.getTime() + 60_000)), uAssistantA, false, periodLedgerTwo,
  );
  await insert(
    paymentMonth, atlasOne, CASABLANCA, 4000n,
    new Date(clamp(casablanca.month.getTime() + 60_000)), uAssistantB, false, periodLedgerOne,
  );
  await insert(
    paymentOld, atlasOne, CASABLANCA, 9999n,
    new Date(nowMs - 45 * 86_400_000), uAssistantA, false, periodLedgerOne,
  );
  await insert(
    paymentLarge, atlasOne, CASABLANCA, amountLarge,
    new Date(casablanca.day.getTime() + 120_000), uAssistantB, false, periodLedgerOne,
  );
  await insert(
    paymentTokyo, siteTokyo, TOKYO, 7000n,
    new Date(tokyo.day.getTime() + 60_000),
    uAssistantA, false, periodLedgerTokyo,
  );
  await insert(
    paymentTokyoPrev, siteTokyo, TOKYO, 7001n,
    new Date(tokyo.day.getTime() - 2 * 3_600_000),
    uAssistantB, false, periodLedgerTokyo,
  );
  await insert(
    paymentExpiredSettle, atlasOne, CASABLANCA, 25000n,
    new Date(nowMs - 45 * 86_400_000), atlasOwner, false, periodExpiredPaid,
  );
  await admin`INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id) VALUES
    (${atlas},${periodExpiredPaid},${paymentExpiredSettle})`;

  app = await buildApp(fullRollout);
  disabledApp = await buildApp(disabledRollout);
  partialApp = await buildApp(partialRollout);
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (disabledApp) await disabledApp.close();
  if (partialApp) await partialApp.close();
  if (harness) await harness.close();
});

const emailOfForOwner = (authUserId: string) =>
  authUserId === uAssistantA
    ? emailAssistantA
    : authUserId === uAssistantB
      ? emailAssistantB
      : null;

function overviewSections(text: string): Record<string, unknown> {
  const lines = text.trim().split('\n').filter(Boolean);
  return Object.assign({}, ...lines.map((line) => JSON.parse(line)));
}

describe('dashboard overview', () => {
  beforeEach(async ({ onTestFinished }) => {
    const release = await holdPoolSlots(database, RUNTIME_DATABASE_CLIENT_OPTIONS.max - 1);
    onTestFinished(release);
  });

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  function observeResponse(configure: (response: ServerResponse) => void) {
    const { promise, resolve } = deferred<ServerResponse>();
    const server: Server = app.getHttpServer();
    server.prependOnceListener('request', (_request, response) => {
      configure(response);
      resolve(response);
    });
    return promise;
  }

  function captureDatabaseOperations() {
    const previous = getActiveTelemetryRuntime();
    const operations: Array<{ name: string; statements: number }> = [];
    const metrics: string[] = [];
    let statements = 0;
    const runtime: TelemetryRuntime = {
      reportUnexpectedError: () => undefined,
      countDatabaseStatement: () => {
        statements += 1;
      },
      recordRequestMetric: (name) => {
        metrics.push(name);
      },
      async traceDatabaseOperation(operation, work) {
        const observed = { name: operation, statements: 0 };
        const before = statements;
        operations.push(observed);
        try {
          return await work(() => undefined);
        } finally {
          observed.statements = statements - before;
        }
      },
    };
    setActiveTelemetryRuntime(runtime);
    return {
      operations,
      names: () => operations.map((operation) => operation.name),
      statements: () => statements,
      metrics: () => metrics,
      restore: () => setActiveTelemetryRuntime(previous),
    };
  }

  async function runtimeState() {
    const [state] = await database.db.execute<{
      pid: number;
      identity: string | null;
      statement: string;
      lock: string;
    }>(sql`
      SELECT pg_backend_pid() AS pid,
        nullif(current_setting('gymtrack.auth_user_id', true), '') AS identity,
        current_setting('statement_timeout') AS statement,
        current_setting('lock_timeout') AS lock
    `);
    if (!state) throw new Error('Missing PostgreSQL runtime state');
    expect(state.identity).toBeNull();
    return state;
  }

  async function expectHealthyNextRequest(initial: Awaited<ReturnType<typeof runtimeState>>) {
    const financial = app.get(FinancialReadService);
    const readDashboardCashSummary = financial.readDashboardCashSummary.bind(financial);
    const seen = vi.spyOn(financial, 'readDashboardCashSummary').mockImplementationOnce(async (tx, scope) => {
      const [state] = await tx.execute(sql`
        SELECT pg_backend_pid() AS pid,
          current_setting('gymtrack.auth_user_id') AS identity,
          current_setting('statement_timeout') AS statement
      `);
      expect(state).toEqual({ pid: initial.pid, identity: uForeign, statement: '5s' });
      return readDashboardCashSummary(tx, scope);
    });
    try {
      const next = await api(app, 'foreign', rif).get('/dashboard-overview').expect(200);
      expect(seen).toHaveBeenCalledOnce();
      expect(overviewSections(next.text).summary).toHaveProperty('today.count', 0);
      expect(await runtimeState()).toEqual(initial);
    } finally {
      seen.mockRestore();
    }
  }

  function expectStreamListenersRemoved(response: ServerResponse) {
    expect(response.listeners('close').map((listener) => listener.name)).not.toContain('onClose');
    expect(response.listenerCount('drain')).toBe(0);
  }

  it('recovers from a PostgreSQL statement timeout and reuses the same backend for another tenant', async () => {
    const initial = await runtimeState();
    const timedOut = vi.fn();
    const deadlines = vi.spyOn(app.get(MembershipDeadlinesService), 'readPage')
      .mockImplementationOnce(async (tx) => {
        const [settings] = await tx.execute(sql`
          SELECT current_setting('statement_timeout') AS statement,
            current_setting('lock_timeout') AS lock
        `);
        expect(settings).toEqual({ statement: '2s', lock: '2s' });
        try {
          await tx.execute(sql`SELECT pg_sleep(10)`);
        } catch (error) {
          timedOut(error);
          throw error;
        }
        throw new Error('Expected statement timeout');
      });
    try {
      const overview = await api(app, 'owner').get('/dashboard-overview')
        .expect(200).expect('Cache-Control', 'private, no-store, no-transform');
      expect(timedOut).toHaveBeenCalledWith(expect.objectContaining({
        cause: expect.objectContaining({ code: '57014' }),
      }));
      expect(overviewSections(overview.text)).toMatchObject({
        upcoming: null,
        expired: { items: expect.any(Array) },
        summary: { today: expect.any(Object) },
      });
      await expectHealthyNextRequest(initial);
    } finally {
      deadlines.mockRestore();
    }
  });

  it.each(['deadline', 'disconnect'])(
    'stops a queued request on %s before headers and skips its credential query after acquisition',
    async (stop) => {
      const initial = await runtimeState();
      const entered = deferred<void>();
      const release = deferred<void>();
      const held = database.withIdentity(atlasOwner, async () => {
        entered.resolve();
        await release.promise;
      });
      const client = database.db.$client;
      const begin = client.begin.bind(client);
      const queued = deferred<void>();
      const callbacks = vi.fn();
      const transactions = vi.spyOn(client, 'begin').mockImplementationOnce((mode, work) => {
        const pending = begin(mode, (connection) => {
          const unsafe = connection.unsafe.bind(connection);
          vi.spyOn(connection, 'unsafe').mockImplementation((query, parameters) => {
            callbacks(query);
            return unsafe(query, parameters);
          });
          return work(connection);
        });
        queued.resolve();
        return pending;
      });
      try {
        await entered.promise;
        const response = observeResponse(() => undefined);
        const request = api(app, 'owner').get('/dashboard-overview').then(
          (result) => result,
          (error: unknown) => error,
        );
        await queued.promise;
        const serverResponse = await response;
        if (stop === 'disconnect') {
          serverResponse.destroy();
          expect(await request).toMatchObject({ code: 'ECONNRESET' });
          await vi.waitFor(() => expectStreamListenersRemoved(serverResponse));
        } else {
          expect(await request).toMatchObject({
            status: 503,
            body: {
              statusCode: 503,
              code: 'CREDENTIAL_STATUS_UNAVAILABLE',
              message: 'Credential status is unavailable',
            },
          });
        }
        expect(serverResponse.headersSent).toBe(stop === 'deadline');
        release.resolve();
        await held;
        await expectHealthyNextRequest(initial);
        expect(callbacks).not.toHaveBeenCalled();
        expectStreamListenersRemoved(serverResponse);
      } finally {
        release.resolve();
        await held;
        transactions.mockRestore();
      }
    },
  );

  it.each(['drain', 'disconnect', 'deadline'])(
    'releases the transaction before a reader that hits backpressure, then waits for %s',
    async (outcome) => {
      const initial = await runtimeState();
      const deadlines = vi.spyOn(app.get(MembershipDeadlinesService), 'readPage');
      const late = vi.spyOn(app.get(MembershipDeadlinesService), 'readLatePreviewPages');
      const summary = vi.spyOn(app.get(FinancialReadService), 'readDashboardCashSummary');
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      const timeouts = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
        timeout(outcome === 'deadline' && ms === 8_000 ? 2_000 : ms),
      );
      const firstWrite = deferred<void>();
      const response = observeResponse((serverResponse) => {
        const write = serverResponse.write.bind(serverResponse);
        vi.spyOn(serverResponse, 'write').mockImplementationOnce((chunk: unknown) => {
          write(chunk);
          firstWrite.resolve();
          return false;
        });
      });
      try {
        const request = api(app, 'owner').get('/dashboard-overview').then(
          (result) => result,
          (error: unknown) => error,
        );
        const serverResponse = await response;
        await firstWrite.promise;
        expect(serverResponse.listenerCount('drain')).toBe(1);
        await vi.waitFor(() => {
          expect(deadlines).toHaveBeenCalledOnce();
          expect(late).toHaveBeenCalledOnce();
          expect(summary).toHaveBeenCalledOnce();
        });
        summary.mockRestore();
        await expectHealthyNextRequest(initial);
        expect(serverResponse.listenerCount('drain')).toBe(1);
        if (outcome === 'drain') {
          serverResponse.emit('drain');
          const result = await request as { status: number; text: string };
          expect(result).toMatchObject({ status: 200 });
          expect(Object.keys(overviewSections(result.text))).toEqual(['workspace', 'upcoming', 'expired', 'overdue', 'summary']);
        } else {
          if (outcome === 'disconnect') serverResponse.destroy();
          expect(await request).toMatchObject({ code: 'ECONNRESET' });
          await expectHealthyNextRequest(initial);
        }
        expectStreamListenersRemoved(serverResponse);
      } finally {
        deadlines.mockRestore();
        late.mockRestore();
        summary.mockRestore();
        timeouts.mockRestore();
      }
    },
  );

  it('lets executing SQL settle after disconnect before serving the next tenant on the same backend', async () => {
    const initial = await runtimeState();
    const dispatched = deferred<void>();
    const settled = vi.fn();
    const deadlines = vi.spyOn(app.get(MembershipDeadlinesService), 'readPage')
      .mockImplementationOnce(async (tx) => {
        dispatched.resolve();
        await tx.execute(sql`SELECT pg_sleep(1)`);
        settled();
        return { items: [], hasMore: false };
      });
    try {
      const response = observeResponse(() => undefined);
      const request = api(app, 'owner').get('/dashboard-overview').then(
        (result) => result,
        (error: unknown) => error,
      );
      const serverResponse = await response;
      await dispatched.promise;
      await vi.waitFor(async () => {
        const active = await admin`
          SELECT 1 FROM pg_stat_activity
          WHERE pid = ${initial.pid} AND wait_event = 'PgSleep'
        `;
        expect(active).toHaveLength(1);
      });
      expect(serverResponse.headersSent).toBe(true);
      serverResponse.destroy();
      expect(await request).toMatchObject({ code: 'ECONNRESET' });
      await expectHealthyNextRequest(initial);
      expect(settled).toHaveBeenCalledOnce();
      expect(deadlines.mock.calls.filter(([, scope]) => scope.organizationId === atlas)).toHaveLength(1);
      expectStreamListenersRemoved(serverResponse);
    } finally {
      deadlines.mockRestore();
    }
  });

  it('reads Owner sections on one identity transaction using the existing projections', async () => {
    const tx = vi.spyOn(database, 'withIdentity');
    try {
      const overview = await api(app, 'owner').get('/dashboard-overview').expect(200).expect('Content-Type', /application\/x-ndjson/);
      const sections = overviewSections(overview.text);
      expect(Object.keys(sections)).toEqual(['workspace', 'upcoming', 'expired', 'overdue', 'summary']);
      expect(tx).toHaveBeenCalledOnce();
      for (const view of ['upcoming', 'expired', 'overdue'] as const) {
        const page = await api(app, 'owner').get(`/membership-deadlines?view=${view}&limit=6`).expect(200);
        expect(sections[view]).toEqual(page.body);
      }
      const cash = await api(app, 'owner').get('/payments/summary').expect(200);
      expect(sections.summary).toEqual(cash.body);
    } finally {
      tx.mockRestore();
    }
  });

  it.each(['owner', 'manager', 'deadlines', 'deadlinesMinimal', 'collectDeadlines'])(
    'keeps dashboard deadline previews identical to the general list route for %s',
    async (principal) => {
      const overview = await api(app, principal).get('/dashboard-overview').expect(200);
      const sections = overviewSections(overview.text);
      const seesPeriods = principal !== 'deadlinesMinimal' && principal !== 'collectDeadlines';
      expect(Object.keys(sections)).toEqual(
        principal === 'owner'
          ? ['workspace', 'upcoming', 'expired', 'overdue', 'summary']
          : ['workspace', 'upcoming', 'expired', ...(seesPeriods ? ['overdue'] : [])],
      );
      if (seesPeriods) {
        const overdue = sections.overdue as { items: Array<{ periodId: string; paymentState: string }> };
        expect(overdue.items.map((item) => item.periodId)).toContain(periodOverdue);
        expect(overdue.items.every((item) => item.paymentState === 'overdue')).toBe(true);
      }
      for (const view of ['upcoming', 'expired', ...(seesPeriods ? ['overdue'] : [])]) {
        const page = await api(app, principal)
          .get(`/membership-deadlines?view=${view}&limit=6&offset=0`).expect(200);
        expect(sections[view], `${principal} ${view}`).toEqual(page.body);
        if (!seesPeriods) {
          const preview = sections[view] as { items: Array<{ plan: null; periodId: null; paymentState: string }> };
          expect(preview.items.every((item) =>
            item.plan === null && item.periodId === null && item.paymentState === 'review')).toBe(true);
        }
      }
    },
  );

  it('keeps every other section usable when the expired preview fails', async () => {
    const service = app.get(MembershipDeadlinesService);
    const original = service.readPage.bind(service);
    const reads = vi.spyOn(service, 'readPage').mockImplementation(async (tx, scope, filters, page, preview) => {
      if (filters.view === 'expired') {
        await tx.execute(sql`SELECT 1 / 0`);
        throw new Error('Expected expired read failure');
      }
      return original(tx, scope, filters, page, preview);
    });
    const late = vi.spyOn(service, 'readLatePreviewPages').mockImplementation(async (tx) => {
      await tx.execute(sql`SELECT 1 / 0`);
      throw new Error('Expected combined read failure');
    });
    try {
      const overview = await api(app, 'owner').get('/dashboard-overview').expect(200);
      const views = reads.mock.calls.map(([, , filters]) => filters.view);
      const sections = overviewSections(overview.text);
      expect(Object.keys(sections)).toEqual(['workspace', 'upcoming', 'expired', 'overdue', 'summary']);
      expect(sections.upcoming).toEqual(
        (await api(app, 'owner').get('/membership-deadlines?view=upcoming&limit=6').expect(200)).body,
      );
      expect(sections.expired).toBeNull();
      expect(sections.overdue).toEqual(
        (await api(app, 'owner').get('/membership-deadlines?view=overdue&limit=6').expect(200)).body,
      );
      expect(sections.summary).toEqual(
        (await api(app, 'owner').get('/payments/summary').expect(200)).body,
      );
      expect(views).toEqual(['upcoming', 'expired', 'overdue']);
    } finally {
      late.mockRestore();
      reads.mockRestore();
    }
  });

  it('runs each Owner section under its own statement limit without a separate timeout statement', async () => {
    const executed = vi.spyOn(PostgresJsTransaction.prototype, 'execute');
    const limits: string[] = [];
    const readLimit = async (tx: DatabaseTransaction) => {
      const [settings] = await tx.execute<{ statement: string }>(sql`SELECT current_setting('statement_timeout') AS statement`);
      limits.push(settings?.statement ?? 'missing');
    };
    const deadlineService = app.get(MembershipDeadlinesService);
    const readPage = deadlineService.readPage.bind(deadlineService);
    const deadlines = vi.spyOn(deadlineService, 'readPage').mockImplementation(async (tx, ...rest) => {
      await readLimit(tx);
      return readPage(tx, ...rest);
    });
    const readLatePreviewPages = deadlineService.readLatePreviewPages.bind(deadlineService);
    const late = vi.spyOn(deadlineService, 'readLatePreviewPages').mockImplementation(async (tx, ...rest) => {
      await readLimit(tx);
      return readLatePreviewPages(tx, ...rest);
    });
    const financial = app.get(FinancialReadService);
    const readDashboardCashSummary = financial.readDashboardCashSummary.bind(financial);
    const summary = vi.spyOn(financial, 'readDashboardCashSummary').mockImplementationOnce(async (tx, ...rest) => {
      const result = await readDashboardCashSummary(tx, ...rest);
      await readLimit(tx);
      return result;
    });
    try {
      const sections = overviewSections((await api(app, 'owner').get('/dashboard-overview').expect(200)).text);
      expect(Object.values(sections)).not.toContain(null);
      expect(limits).toEqual(['2s', '2s', '5s']);
      const dialect = new PgDialect();
      const texts = executed.mock.calls.map(([query]) => (typeof query === 'string' ? query : dialect.sqlToQuery(query.getSQL()).sql));
      expect(texts.filter((text) => text.startsWith('SET LOCAL statement_timeout'))).toEqual([]);
    } finally {
      executed.mockRestore();
      deadlines.mockRestore();
      late.mockRestore();
      summary.mockRestore();
    }
  });

  it('keeps sibling queries usable after a section fails and caps the cash summary at the remaining request budget', async () => {
    const initial = await runtimeState();
    const deadlineService = app.get(MembershipDeadlinesService);
    const readPage = deadlineService.readPage.bind(deadlineService);
    const deadlines = vi.spyOn(deadlineService, 'readPage')
      .mockImplementationOnce(async (tx) => {
        await tx.execute(sql`SELECT pg_sleep(1.5)`);
        await tx.execute(sql`SELECT 1 / 0`);
        throw new Error('Expected PostgreSQL to reject the query');
      })
      .mockImplementationOnce(async (tx, ...rest) => {
        await tx.execute(sql`SELECT pg_sleep(1.5)`);
        return readPage(tx, ...rest);
      });
    const cashTimeout = vi.fn();
    const summary = vi.spyOn(app.get(FinancialReadService), 'readDashboardCashSummary').mockImplementationOnce(async (tx, scope, _beforeRows, sectionTimeoutMs) => {
      await bindStaffAdminScope(tx, scope, sectionTimeoutMs);
      const [settings] = await tx.execute<{ statement: string }>(sql`SELECT current_setting('statement_timeout') AS statement`);
      cashTimeout(Number.parseInt(settings?.statement ?? '', 10));
      await tx.execute(sql`SELECT pg_sleep(10)`);
      throw new Error('Expected statement timeout');
    });
    try {
      const overview = await api(app, 'owner').get('/dashboard-overview').expect(200);
      const sections = overviewSections(overview.text);
      expect(sections.upcoming).toBeNull();
      expect(sections.expired).toMatchObject({ items: expect.any(Array), hasMore: expect.any(Boolean) });
      expect(sections.overdue).toMatchObject({ items: expect.any(Array), hasMore: expect.any(Boolean) });
      expect(sections.summary).toBeNull();
      const [cashMs] = cashTimeout.mock.calls[0] as [number];
      expect(cashMs).toBeGreaterThan(3_000);
      expect(cashMs).toBeLessThan(5_000);
      deadlines.mockRestore();
      summary.mockRestore();
      await expectHealthyNextRequest(initial);
    } finally {
      deadlines.mockRestore();
      summary.mockRestore();
    }
  });

  it.each([
    { binding: 'consumes most of', elapsedMs: 6_000, rearmMs: 0, cancel: false },
    { binding: 'exhausts', elapsedMs: 7_000, rearmMs: 0, cancel: false },
    { binding: 'leaves 50 ms and the re-arm spends the rest of', elapsedMs: 6_950, rearmMs: 100, cancel: false },
    { binding: 'is cancelled while re-arming after spending part of', elapsedMs: 3_000, rearmMs: 0, cancel: true },
  ])('rechecks the request budget after Owner binding $binding it, before the cash-summary rows', async ({ elapsedMs, rearmMs, cancel }) => {
    const initial = await runtimeState();
    let clock = Math.ceil(performance.now());
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const timeouts = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => (ms === 8_000 ? deadline.signal : timeout(ms)));
    const dialect = new PgDialect();
    const statements: string[] = [];
    let rowsTimeout: string | undefined;
    const financial = app.get(FinancialReadService);
    const readDashboardCashSummary = financial.readDashboardCashSummary.bind(financial);
    const summary = vi.spyOn(financial, 'readDashboardCashSummary').mockImplementationOnce(async (tx, scope, beforeRows, sectionTimeoutMs) => {
      const observed = new Proxy(tx, {
        get(target, key, receiver) {
          if (key !== 'execute') return Reflect.get(target, key, receiver);
          return async (query: SQL) => {
            const binding = dialect.sqlToQuery(query).sql.includes('staff_admin_organization_id');
            statements.push(binding ? 'bind' : 'rows');
            const result = await target.execute(query);
            if (binding) clock += elapsedMs;
            return result;
          };
        },
      });
      const result = await readDashboardCashSummary(observed, scope, async () => {
        const pending = beforeRows?.();
        if (cancel) deadline.abort(new DOMException('Dashboard deadline', 'TimeoutError'));
        clock += rearmMs;
        await pending;
      }, sectionTimeoutMs);
      const [settings] = await tx.execute<{ statement: string }>(sql`SELECT current_setting('statement_timeout') AS statement`);
      rowsTimeout = settings?.statement;
      return result;
    });
    try {
      const overview = await api(app, 'owner').get('/dashboard-overview').then((result) => result, (error: unknown) => error);
      now.mockRestore();
      timeouts.mockRestore();
      summary.mockRestore();
      if (cancel) {
        expect(overview).toMatchObject({ code: 'ECONNRESET' });
        expect(statements).toEqual(['bind']);
      } else {
        const sections = overviewSections((overview as { text: string }).text);
        for (const view of ['upcoming', 'expired', 'overdue'] as const) {
          const page = await api(app, 'owner').get(`/membership-deadlines?view=${view}&limit=6`).expect(200);
          expect(sections[view]).toEqual(page.body);
        }
        if (elapsedMs + rearmMs >= 7_000) {
          expect(statements).toEqual(['bind']);
          expect(sections.summary).toBeNull();
        } else {
          expect(statements).toEqual(['bind', 'rows']);
          expect(rowsTimeout).toBe('1s');
          const cash = await api(app, 'owner').get('/payments/summary').expect(200);
          expect(sections.summary).toEqual(cash.body);
        }
      }
      await expectHealthyNextRequest(initial);
    } finally {
      now.mockRestore();
      timeouts.mockRestore();
      summary.mockRestore();
    }
  });

  it('binds the transaction statement timeout to the request deadline and refuses an expired one', async () => {
    const budget = { acquisitionTimeoutMs: 2_000, statementTimeoutMs: 5_000, lockTimeoutMs: 2_000, signal: new AbortController().signal };
    const [bounded] = await database.withIdentity(atlasOwner, (tx) => tx.execute<{ statement: string }>(
      sql`SELECT current_setting('statement_timeout') AS statement`,
    ), undefined, { ...budget, deadline: performance.now() + 1_500 });
    expect(Number.parseInt(bounded?.statement ?? '', 10)).toBeLessThanOrEqual(1_500);
    const work = vi.fn();
    await expect(database.withIdentity(atlasOwner, work, undefined, { ...budget, deadline: 0 }))
      .rejects.toMatchObject({ code: 'ETIMEDOUT' });
    expect(work).not.toHaveBeenCalled();
  });

  it('denies a foreign organization before entering any section', async () => {
    const probe = captureDatabaseOperations();
    try {
      await api(app, 'foreign', atlas).get('/dashboard-overview').expect(403).expect(forbiddenBody);
      expect(probe.names()).not.toContain('dashboard_deadlines_pair');
      expect(probe.names()).not.toContain('dashboard_upcoming');
      expect(probe.names()).not.toContain('dashboard_expired');
      expect(probe.names()).not.toContain('dashboard_expired_overdue');
      expect(probe.names()).not.toContain('dashboard_overdue');
      expect(probe.names()).not.toContain('dashboard_cash_summary');
    } finally {
      probe.restore();
    }
  });
});

describe('issue 62 cash summary (AC1, AC2)', () => {
  let boundaries: Map<string, SiteBoundaries>;

  beforeAll(async () => {
    boundaries = new Map<string, SiteBoundaries>();
    boundaries.set(CASABLANCA, await siteBoundaries(CASABLANCA));
    boundaries.set(TOKYO, await siteBoundaries(TOKYO));
  });

  function netFor(period: 'day' | 'week' | 'month') {
    return fixturePayments
      .filter((payment: FixturePayment) =>
        !payment.reversed &&
        payment.receivedAt.getTime() >= boundaries.get(payment.timezone)![period].getTime(),
      )
      .reduce((sum: bigint, payment: FixturePayment) => sum + payment.amountMinor, 0n)
      .toString();
  }

  it('serves the Owner the exact day/week/month buckets with site and assistant breakdowns', async () => {
    const response = await api(app, 'owner').get('/payments/summary').expect(200);
    expect(response.body).toMatchObject(expectedSummary(fixturePayments, boundaries, emailOfForOwner));
    expect(response.body.collectors).toHaveLength(response.body.assistants.length);
    expect(response.body.today.netAmountMinor).toBe(netFor('day'));
    expect(BigInt(response.body.today.netAmountMinor)).toBeGreaterThan(amountLarge);
    expect(response.body.today.reversedCount).toBe(1);
    expect(response.body.today.reversedAmountMinor).toBe('25000');
    expect(response.body.month.reversedAmountMinor).toBe('25000');
  });

  it('evaluates each site bucket in its own timezone', async () => {
    const response = await api(app, 'owner').get('/payments/summary').expect(200);
    const tokyoPayments = fixturePayments.filter(
      (payment: FixturePayment) => payment.siteId === siteTokyo,
    );
    expect(response.body.sites).toContainEqual({
      siteId: siteTokyo,
      siteName: 'Atlas Tokyo',
      today: { count: 1, netAmountMinor: '7000', reversedCount: 0, reversedAmountMinor: '0' },
      week: bucketFor(tokyoPayments, boundaries, 'week'),
      month: bucketFor(tokyoPayments, boundaries, 'month'),
    });
    const atlasOnePayments = fixturePayments.filter(
      (payment: FixturePayment) => payment.siteId === atlasOne,
    );
    expect(response.body.sites).toContainEqual({
      siteId: atlasOne,
      siteName: 'Atlas One',
      today: bucketFor(atlasOnePayments, boundaries, 'day'),
      week: bucketFor(atlasOnePayments, boundaries, 'week'),
      month: bucketFor(atlasOnePayments, boundaries, 'month'),
    });
  });

  it('serializes a receipt above the JavaScript safe-integer range exactly', async () => {
    const response = await api(app, 'owner')
      .get(`/payments/${paymentLarge}`)
      .expect(200);
    expect(response.body.amountMinor).toBe('9007199254740993');
  });

  it('resolves collector emails for the Owner through the staff directory', async () => {
    const response = await api(app, 'owner').get('/payments/summary').expect(200);
    expect(response.body.assistants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ authUserId: uAssistantA, email: emailAssistantA }),
        expect.objectContaining({ authUserId: uAssistantB, email: emailAssistantB }),
      ]),
    );
  });

  it('scopes a summary-granted custom role to its assigned collected sites with viewer/others breakdown only', async () => {
    const response = await api(app, 'summary').get('/payments/summary').expect(200);
    const scoped = fixturePayments.filter((payment) => payment.siteId === atlasOne);
    const expected = expectedSummary(scoped, boundaries, () => null);
    const viewerPayments = scoped.filter((payment) => payment.recordedBy === uSummary);
    const otherPayments = scoped.filter((payment) => payment.recordedBy !== uSummary);
    expect(response.body).toEqual({
      ...expected,
      collectors: [
        {
          kind: 'viewer',
          today: bucketFor(viewerPayments, boundaries, 'day'),
          week: bucketFor(viewerPayments, boundaries, 'week'),
          month: bucketFor(viewerPayments, boundaries, 'month'),
        },
        {
          kind: 'others',
          today: bucketFor(otherPayments, boundaries, 'day'),
          week: bucketFor(otherPayments, boundaries, 'week'),
          month: bucketFor(otherPayments, boundaries, 'month'),
        },
      ],
      assistants: [],
    });
    for (const entry of response.body.collectors) {
      expect(Object.keys(entry).sort()).toEqual(['kind', 'month', 'today', 'week']);
    }
    for (const site of response.body.sites) {
      expect(site.siteId).toBe(atlasOne);
    }
  });

  it('denies a legacy Manager with 403 instead of zeroed totals', async () => {
    const response = await api(app, 'manager').get('/payments/summary');
    expect(response.status).toBe(403);
    expect(response.body).toEqual(forbiddenBody);
  });

  it('denies a payments.collect-only custom role with 403', async () => {
    const response = await api(app, 'collectOnly').get('/payments/summary');
    expect(response.status).toBe(403);
    expect(response.body).toEqual(forbiddenBody);
  });

  it('denies a custom role whose stored grant the rollout has not activated', async () => {
    const response = await api(disabledApp, 'summary').get('/payments/summary');
    expect(response.status).toBe(403);
    expect(response.body).toEqual(forbiddenBody);
  });

  it('denies a foreign organization header', async () => {
    const foreignStaff = await api(app, 'foreign', atlas).get('/payments/summary');
    expect(foreignStaff.status).toBe(403);
    expect(foreignStaff.body).toEqual(forbiddenBody);
    const foreignOwner = await api(app, 'owner', rif).get('/payments/summary');
    expect(foreignOwner.status).toBe(403);
    expect(foreignOwner.body).toEqual(forbiddenBody);
  });

  it('denies a revoked staff member', async () => {
    const response = await api(app, 'revoked').get('/payments/summary');
    expect(response.status).toBe(403);
    expect(response.body).toEqual(forbiddenBody);
  });
});

describe('issue 625 cash totals follow the next request', () => {
  const bucket = (count: number, netAmountMinor: string) =>
    ({ count, netAmountMinor, reversedCount: 0, reversedAmountMinor: '0' });
  const north = { siteId: cashNorth, siteName: 'North', month: bucket(2, '37000') };
  const south = { siteId: cashSouth, siteName: 'South', month: bucket(1, '50000') };
  const bothSites = { month: bucket(3, '87000'), sites: [north, south] };

  async function supervisorMonth() {
    const response = await api(app, 'cashSupervisor', cashGym).get('/payments/summary').expect(200);
    const sites: Array<{ siteId: string; siteName: string; month: object }> = response.body.sites;
    return {
      month: response.body.month,
      sites: sites.map(({ siteId, siteName, month }) => ({ siteId, siteName, month })),
    };
  }

  const removeSites = (assignments: string[]) =>
    admin`UPDATE app.site_assignments SET revoked_at = now() WHERE id IN ${admin(assignments)}`;
  const restoreSites = () =>
    admin`UPDATE app.site_assignments SET revoked_at = NULL WHERE organization_id = ${cashGym}`;

  beforeAll(async () => {
    const [northMember, southMember, plan, northMembership, southMembership, northPeriod, southPeriod] =
      [id(608), id(609), id(610), id(611), id(612), id(613), id(614)];
    await admin`INSERT INTO auth.users VALUES (${uCashSupervisor})`;
    await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${cashGym},'Cash gym','cash-gym','active')`;
    await admin`INSERT INTO app.sites(id,organization_id,name) VALUES
      (${cashNorth},${cashGym},'North'),
      (${cashSouth},${cashGym},'South')`;
    await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version)
      VALUES (${roleCashSupervisor},${cashGym},'Supervisor',1)`;
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key)
      VALUES (${roleCashSupervisor},'payments.summary.read')`;
    await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,custom_role_id)
      VALUES (${mCashSupervisor},${cashGym},${uCashSupervisor},NULL,${roleCashSupervisor})`;
    await admin`INSERT INTO app.site_assignments(id,organization_id,staff_membership_id,site_id) VALUES
      (${aCashNorth},${cashGym},${mCashSupervisor},${cashNorth}),
      (${aCashSouth},${cashGym},${mCashSupervisor},${cashSouth})`;
    await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,status) VALUES
      (${northMember},${cashGym},${cashNorth},'North','Member','active'),
      (${southMember},${cashGym},${cashSouth},'South','Member','active')`;
    await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price)
      VALUES (${plan},${cashGym},'Monthly',1,300)`;
    await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status) VALUES
      (${northMembership},${cashGym},${cashNorth},${northMember},${plan},CURRENT_DATE,CURRENT_DATE + 60,'active'),
      (${southMembership},${cashGym},${cashSouth},${southMember},${plan},CURRENT_DATE,CURRENT_DATE + 60,'active')`;
    await admin`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status) VALUES
      (${northPeriod},${cashGym},${cashNorth},${northMember},${northMembership},CURRENT_DATE,(CURRENT_DATE + INTERVAL '1 month')::date,CURRENT_DATE,30000,'expected'),
      (${southPeriod},${cashGym},${cashSouth},${southMember},${southMembership},CURRENT_DATE,(CURRENT_DATE + INTERVAL '1 month')::date,CURRENT_DATE,30000,'expected')`;
    await admin`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id) VALUES
      (${id(615)},${cashGym},${northPeriod},30000,now(),${uCashSupervisor},${cashNorth}),
      (${id(616)},${cashGym},${southPeriod},7000,now(),${uCashSupervisor},${cashNorth}),
      (${id(617)},${cashGym},${southPeriod},50000,now(),${uCashSupervisor},${cashSouth})`;
  });

  it('counts a payment by a member of another site at the site that collected it', async () => {
    try {
      await removeSites([aCashSouth]);
      expect(await supervisorMonth()).toEqual({ month: north.month, sites: [north] });
    } finally {
      await restoreSites();
    }
  });

  it('drops a removed site and its total from the next request', async () => {
    expect(await supervisorMonth()).toEqual(bothSites);
    try {
      await removeSites([aCashNorth]);
      expect(await supervisorMonth()).toEqual({ month: south.month, sites: [south] });
    } finally {
      await restoreSites();
    }
    expect(await supervisorMonth()).toEqual(bothSites);
  });

  it('answers with no site and zero totals after the last site is removed', async () => {
    expect(await supervisorMonth()).toEqual(bothSites);
    try {
      await removeSites([aCashNorth, aCashSouth]);
      const response = await api(app, 'cashSupervisor', cashGym).get('/payments/summary').expect(200);
      const zero = bucket(0, '0');
      expect(response.body).toMatchObject({ today: zero, week: zero, month: zero, sites: [] });
    } finally {
      await restoreSites();
    }
  });

  it('refuses the next request after the cash summary permission leaves the role', async () => {
    expect(await supervisorMonth()).toEqual(bothSites);
    try {
      await admin`DELETE FROM app.staff_role_permissions
        WHERE staff_role_id = ${roleCashSupervisor} AND permission_key = 'payments.summary.read'`;
      await api(app, 'cashSupervisor', cashGym).get('/payments/summary').expect(403).expect(forbiddenBody);
    } finally {
      await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key)
        VALUES (${roleCashSupervisor},'payments.summary.read') ON CONFLICT DO NOTHING`;
    }
    expect(await supervisorMonth()).toEqual(bothSites);
  });

  it('refuses the next request after the supervisor account is deactivated', async () => {
    expect(await supervisorMonth()).toEqual(bothSites);
    try {
      await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${mCashSupervisor}`;
      await api(app, 'cashSupervisor', cashGym).get('/payments/summary').expect(403).expect(forbiddenBody);
    } finally {
      await admin`UPDATE app.staff_memberships SET revoked_at = NULL WHERE id = ${mCashSupervisor}`;
    }
    expect(await supervisorMonth()).toEqual(bothSites);
  });

  it('refuses a platform administrator without a membership', async () => {
    const response = await api(app, 'platformAdmin', cashGym).get('/payments/summary');
    expect(response.status).toBe(403);
    expect(response.body).toEqual(forbiddenBody);
  });
});

describe('issue 62 cash ledger filters (AC3)', () => {
  it('restricts the reusable first page to an owner of the requested organization', async () => {
    for (const actor of [uAssistantB, uForeign]) {
      const denied = await database.withIdentity(actor, tx => tx.execute(
        sql`SELECT id FROM private.payment_ledger_first_page(${atlas}::uuid, 26)`,
      ));
      expect(denied).toHaveLength(0);
    }
    const regular = await api(app, 'owner').get('/payments?limit=25').expect(200);
    const first = await api(app, 'owner').get('/payments?view=ledger&limit=25').expect(200);
    expect(first.body).toEqual(regular.body);
    const members = await admin`SELECT p.id, c.member_code::text AS code FROM app.payments p
      JOIN app.membership_periods mp ON mp.organization_id = p.organization_id AND mp.id = p.membership_period_id
      JOIN app.customers c ON c.organization_id = mp.organization_id AND c.id = mp.customer_id
      WHERE p.organization_id = ${atlas}`;
    const codes = new Map(members.map((row) => [row.id, row.code]));
    expect(first.body.items.length).toBeGreaterThan(0);
    for (const item of first.body.items as Array<{ id: string; memberCode: string }>) {
      expect(item.memberCode).toMatch(/^[1-9]\d{2,}$/);
      expect(item.memberCode).toBe(codes.get(item.id));
    }
  });

  it('seeks both ways and applies reversal filters before pagination', async () => {
    const path = '/payments?view=ledger';
    const all = await api(app, 'owner').get(path + '&limit=50').expect(200);
    const [first, second] = all.body.items;
    const older = await api(app, 'owner').get(path + `&limit=1&afterId=${first.id}`).expect(200);
    expect(older.body.items).toEqual([second]);
    const newer = await api(app, 'owner').get(path + `&limit=1&beforeId=${second.id}`).expect(200);
    expect(newer.body.items).toEqual([first]);
    for (const status of ['active', 'reversed']) {
      const filtered = await api(app, 'owner').get(path + `&limit=1&reversal=${status}`).expect(200);
      expect(filtered.body.items).toEqual(all.body.items.filter((item: { reversal: unknown }) =>
        Boolean(item.reversal) === (status === 'reversed')).slice(0, 1));
    }
    await api(app, 'owner').get(path + `&afterId=${first.id}&beforeId=${second.id}`).expect(400);
    await api(app, 'owner').get(path + `&afterId=${first.id}&offset=1`).expect(400);
    await api(app, 'owner').get('/payments?reversal=active').expect(400);
  });

  it('enriches the same ledger rows after stable pagination with and without filters', async () => {
    for (const filter of ['', `&recordedByAuthUserId=${uAssistantB}`]) {
      const all = await api(app, 'owner').get(`/payments?limit=50${filter}`).expect(200);
      expect(all.body.items.length).toBeGreaterThan(1);
      const page = await api(app, 'owner').get(`/payments?limit=1&offset=1${filter}`).expect(200);
      expect(page.body.items).toEqual(all.body.items.slice(1, 2));
      expect(page.body.hasMore).toBe(all.body.items.length > 2);
    }
  });

  it('filters receipts by collector and collection date without touching the coverage filters', async () => {
    const dates = await collectionDates();
    const yesterdayDate = dates.get(paymentYesterday);
    const todayDate = dates.get(paymentToday);

    const response = await api(app, 'owner')
      .get(`/payments?recordedByAuthUserId=${uAssistantB}` +
        `&receivedFrom=${yesterdayDate}&receivedTo=${yesterdayDate}`)
      .expect(200);
    const expectedYesterday = fixturePayments.filter((payment) =>
      payment.recordedBy === uAssistantB &&
      dates.get(payment.id) === yesterdayDate,
    );
    expect(response.body.items.map((item: { id: string }) => item.id).sort())
      .toEqual(expectedYesterday.map((payment) => payment.id).sort());
    expect(response.body.items.map((item: { id: string }) => item.id))
      .toContain(paymentYesterday);
    expect(response.body.items[0]?.recordedBy).toMatchObject({
      id: uAssistantB,
      email: emailAssistantB,
      identified: true,
    });

    const todayOnly = await api(app, 'owner')
      .get(`/payments?recordedByAuthUserId=${uAssistantA}` +
        `&receivedFrom=${todayDate}&receivedTo=${todayDate}`)
      .expect(200);
    const expectedToday = fixturePayments.filter((payment) =>
      payment.recordedBy === uAssistantA &&
      dates.get(payment.id) === todayDate,
    );
    expect(todayOnly.body.items.map((item: { id: string }) => item.id).sort())
      .toEqual(expectedToday.map((payment) => payment.id).sort());
  });

  it('identifies the owner and preserves the original collector on a reversed payment', async () => {
    const ownerPayments = await api(app, 'owner')
      .get(`/payments?recordedByAuthUserId=${atlasOwner}`).expect(200);
    expect(ownerPayments.body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: paymentExpiredSettle,
        recordedBy: expect.objectContaining({ id: atlasOwner, role: 'owner', identified: true }),
      }),
    ]));
    const reversed = await api(app, 'owner')
      .get(`/payments?recordedByAuthUserId=${uAssistantB}`).expect(200);
    expect(reversed.body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: paymentYesterday,
        recordedBy: expect.objectContaining({ id: uAssistantB, identified: true }),
        reversal: expect.objectContaining({ reversedByAuthUserId: atlasOwner }),
      }),
    ]));
    await api(app, 'owner', rif).get(`/payments?recordedByAuthUserId=${atlasOwner}`).expect(403);
  });

  it('keeps the coverage dateFrom/dateTo filters working on the same list', async () => {
    const rows = await admin`
      SELECT (date_trunc('month', CURRENT_DATE) - INTERVAL '1 month' - INTERVAL '1 day')::date::text AS from_date,
             (date_trunc('month', CURRENT_DATE))::date::text AS current_month`;
    const row = rows[0] as { from_date: string; current_month: string };

    const all = await api(app, 'owner')
      .get(`/payments?dateFrom=${row.from_date}&dateTo=${row.current_month}`)
      .expect(200);
    expect(all.body.items).toHaveLength(fixturePayments.length);

    const none = await api(app, 'owner')
      .get(`/payments?dateFrom=${row.current_month}`)
      .expect(200);
    expect(none.body.items).toEqual([]);
  });

  it('combines the collector filter with the assigned-site scope of a legacy Manager', async () => {
    const response = await api(app, 'manager')
      .get(`/payments?recordedByAuthUserId=${uAssistantA}`)
      .expect(200);
    const expected = fixturePayments.filter((payment) =>
      payment.recordedBy === uAssistantA && payment.siteId === atlasOne,
    );
    expect(response.body.items.map((item: { id: string }) => item.id).sort())
      .toEqual(expected.map((payment) => payment.id).sort());
  });

  it('denies an explicit unassigned siteId to a legacy Manager and a custom role', async () => {
    const denial = await api(app, 'manager')
      .get(`/payments?siteId=${atlasTwo}`)
      .expect(403)
      .expect(forbiddenBody);
    expect(denial.body.items).toBeUndefined();
    await api(app, 'paymentsRead')
      .get(`/payments?siteId=${atlasTwo}`)
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'manager')
      .get(`/payments?siteId=${atlasTwo}&recordedByAuthUserId=${uAssistantA}` +
        '&receivedFrom=2026-01-01&receivedTo=2026-12-31')
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'paymentsRead')
      .get(`/payments?siteId=${atlasTwo}&receivedFrom=2026-01-01&receivedTo=2026-12-31`)
      .expect(403)
      .expect(forbiddenBody);
  });

  it('keeps an explicit assigned siteId working for every role', async () => {
    const managerRows = await api(app, 'manager')
      .get(`/payments?siteId=${atlasOne}`)
      .expect(200);
    expect(
      managerRows.body.items.every((item: { siteId: string }) => item.siteId === atlasOne),
    ).toBe(true);
    expect(managerRows.body.items.length).toBeGreaterThan(0);

    const customRows = await api(app, 'paymentsRead')
      .get(`/payments?siteId=${atlasOne}&recordedByAuthUserId=${uAssistantA}` +
        '&receivedFrom=2026-01-01&receivedTo=2026-12-31')
      .expect(200);
    expect(
      customRows.body.items.every((item: { siteId: string }) => item.siteId === atlasOne),
    ).toBe(true);

    await api(app, 'owner').get(`/payments?siteId=${atlasTwo}`).expect(200);
    await api(app, 'manager').get('/payments').expect(200);
  });

  it('rejects invalid filter combinations with the validation contract', async () => {
    const invertedRange = await api(app, 'owner')
      .get('/payments?receivedFrom=2026-01-10&receivedTo=2026-01-01');
    expect(invertedRange.status).toBe(400);
    expect((await api(app, 'owner').get('/payments?receivedFrom=not-a-date')).status).toBe(400);
    expect((await api(app, 'owner').get('/payments?recordedByAuthUserId=not-a-uuid')).status).toBe(400);
    expect((await api(app, 'owner').get('/membership-periods?receivedFrom=2026-01-01')).status).toBe(400);
  });
});

describe('deadline list credential transaction', () => {
  it.each(['change_required', 'stale', 'revoked'])('matches the export for %s credentials before input parsing', async (state) => {
    const issued = new Date(Date.now() - 60_000);
    const jwt = vi.spyOn(app.get(SupabaseJwtService), 'verify').mockResolvedValue({
      id: atlasOwner, issuedAt: Math.floor(issued.getTime() / 1000), credentialGeneration: 1,
    });
    try {
      await admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, completed_at, revoked_at)
        VALUES (${atlasOwner}, 1, ${state === 'stale' ? 'completed' : state}, ${atlas}, ${issued},
          ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${new Date()},
          ${state === 'stale' ? new Date() : null}, ${state === 'revoked' ? new Date() : null})`;
      const guarded = await api(app, 'owner', 'invalid').get('/membership-deadlines/export?bad=1');
      const list = await api(app, 'owner', 'invalid').get('/membership-deadlines?bad=1');
      expect(guarded.status).toBe(state === 'stale' ? 401 : 403);
      expect(list.status).toBe(guarded.status);
      expect(list.body).toEqual(guarded.body);
      expect(list.headers['cache-control']).toBe(guarded.headers['cache-control']);
    } finally {
      jwt.mockRestore();
      await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
  });

  it('admits a fresh completed credential', async () => {
    const issued = new Date(Date.now() - 60_000);
    const cutoff = new Date(Date.now() - 30_000);
    const jwt = vi.spyOn(app.get(SupabaseJwtService), 'verify').mockResolvedValue({
      id: atlasOwner, issuedAt: Math.floor(Date.now() / 1000), credentialGeneration: 1,
    });
    try {
      await admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, completed_at)
        VALUES (${atlasOwner}, 1, 'completed', ${atlas}, ${issued},
          ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${cutoff}, ${cutoff})`;
      const list = await api(app, 'owner').get('/membership-deadlines');
      expect(list.status).toBe(200);
      expect(list.headers['cache-control']).toBe('private, no-store');
      expect((await api(app, 'owner').get('/membership-deadlines/export')).status).toBe(200);
    } finally {
      jwt.mockRestore();
      await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
  });

  it('fails closed when the gate is unavailable', async () => {
    const failure = vi.spyOn(database, 'withIdentity').mockRejectedValue(new Error('gate unavailable'));
    try {
      const guarded = await api(app, 'owner').get('/membership-deadlines/export?bad=1');
      const list = await api(app, 'owner').get('/membership-deadlines?bad=1');
      expect(guarded.status).toBe(503);
      expect(list.status).toBe(guarded.status);
      expect(list.body).toEqual(guarded.body);
      expect(list.headers['cache-control']).toBe(guarded.headers['cache-control']);
    } finally { failure.mockRestore(); }
  });

  it('enforces RLS when revocation commits between the gate and the read', async () => {
    const gate = app.get(CredentialGateService);
    const original = gate.withAllowedIdentityRead.bind(gate);
    const issued = new Date();
    const intercept = vi.spyOn(gate, 'withAllowedIdentityRead').mockImplementation((user, work) => original(user, async (tx) => {
      await admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, revoked_at)
        VALUES (${atlasOwner}, 1, 'revoked', ${atlas}, ${issued},
          ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${issued}, ${issued})`;
      return work(tx);
    }));
    try {
      const response = await api(app, 'owner').get('/membership-deadlines');
      expect(response.status).toBe(403);
    } finally {
      intercept.mockRestore();
      await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
  });

  it('records one transaction and zero repeats for the list', async () => {
    const settings = readTelemetrySettings({
      GYMTRACK_TELEMETRY_MODE: 'grafana',
      GRAFANA_LOCAL_OTLP_ENDPOINT: 'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp',
      GRAFANA_LOCAL_OTLP_HEADERS: 'Authorization=Basic synthetic',
    });
    if (!settings.enabled) throw new Error('Expected telemetry to be enabled');
    const logs = new InMemoryLogRecordExporter();
    const telemetry = createTelemetry(settings, {
      exporters: { log: logs, trace: new InMemorySpanExporter(), metric: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE) },
      waitUntil: () => {},
    });
    const db = new DatabaseService(new ConfigService({
      DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${harness!.port}/${harness!.databaseName}?max=1`,
    }));
    if (!telemetry.middleware) throw new Error('Expected telemetry middleware');
    const middleware = telemetry.middleware;
    setActiveTelemetryRuntime(telemetry);
    const instrumented = await buildApp(fullRollout, db, (target) => target.use(middleware));
    try {
      await request(instrumented.getHttpServer()).get('/membership-deadlines')
        .set('Authorization', 'Bearer owner').set('X-Organization-Id', atlas).expect(200);
      await telemetry.flush();
      const events = logs.getFinishedLogRecords().map(({ body }) => {
        if (typeof body !== 'string') throw new Error('Expected JSON telemetry');
        return JSON.parse(body);
      });
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ route: '/membership-deadlines', db_transactions: 1, db_repeated_transactions: 0 }),
      ]));
    } finally {
      await instrumented.close();
      await db.onModuleDestroy();
      await telemetry.shutdown();
      setActiveTelemetryRuntime(undefined);
    }
  });
});

describe('issue 62 expired deadlines (AC4)', () => {
  it('traces the optional site check separately from the paginated read without changing error order', async () => {
    const previous = getActiveTelemetryRuntime();
    const operations: Array<{ name: string; statements: number }> = [];
    let statements = 0;
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      countDatabaseStatement: () => { statements += 1; },
      async traceDatabaseOperation(name, work) {
        const start = statements;
        try {
          return await work(() => undefined);
        } finally {
          if (name === 'membership_deadline_site' || name === 'membership_deadline_rows') {
            operations.push({ name, statements: statements - start });
          }
        }
      },
    });
    const siteRead = { name: 'membership_deadline_site', statements: 1 };
    const rowsRead = { name: 'membership_deadline_rows', statements: 1 };
    try {
      await api(app, 'owner').get('/membership-deadlines?view=expired&limit=1').expect(200);
      expect(operations.splice(0)).toEqual([rowsRead]);

      const empty = await api(app, 'owner')
        .get(`/membership-deadlines?view=expired&siteId=${atlasOne}&limit=1&offset=100`).expect(200);
      expect(empty.body).toEqual({ items: [], hasMore: false });
      expect(operations.splice(0)).toEqual([siteRead, rowsRead]);

      for (const siteId of [rifOnly, id(987654)]) {
        await api(app, 'owner').get(`/membership-deadlines?view=expired&siteId=${siteId}`)
          .expect(403).expect(forbiddenBody);
        expect(operations.splice(0)).toEqual([siteRead]);
      }
      await api(app, 'deadlines').get(`/membership-deadlines?view=expired&siteId=${atlasTwo}`)
        .expect(403).expect(forbiddenBody);
      expect(operations).toEqual([]);
    } finally {
      setActiveTelemetryRuntime(previous);
    }
  });

  it('lists fully-paid expired memberships without successors, most recently expired first', async () => {
    const response = await api(app, 'owner')
      .get('/membership-deadlines?view=expired')
      .expect(200);
    const mine = response.body.items.filter((item: { membershipId: string }) =>
      [membershipRecordedExpired, membershipExpiredSiteTwo, membershipExpiredPaid]
        .includes(item.membershipId),
    );
    expect(mine.map((item: { membershipId: string }) => item.membershipId)).toEqual([
      membershipRecordedExpired,
      membershipExpiredPaid,
      membershipExpiredSiteTwo,
    ]);
    const expiredPaid = mine.find(
      (item: { membershipId: string }) => item.membershipId === membershipExpiredPaid,
    );
    expect(expiredPaid).toMatchObject({
      memberNumber: expect.stringMatching(/^GT-\d{6,}$/) as string,
      memberCode: expect.stringMatching(/^[1-9]\d{2,}$/) as string,
      phone: '+212610000003',
      planId: planDeadlines,
      plan: 'Deadlines Monthly',
      paymentState: 'paid',
      memberId: customerExpired,
      siteId: atlasOne,
      amountMinor: null,
      name: 'Expired Paid',
      firstName: 'Expired',
      site: 'Atlas One',
    });
    expect(
      response.body.items.some(
        (item: { membershipId: string }) =>
          [membershipSuperseded, membershipSuccessor].includes(item.membershipId),
      ),
    ).toBe(false);
    expect(
      response.body.items.some(
        (item: { membershipId: string }) => item.membershipId === membershipActive,
      ),
    ).toBe(false);
  });

  it('keeps the overdue view on unpaid past-due periods', async () => {
    const response = await api(app, 'owner')
      .get('/membership-deadlines?view=overdue')
      .expect(200);
    const mine = response.body.items.filter((item: { membershipId: string }) =>
      [membershipOverdue, membershipExpiredPaid].includes(item.membershipId),
    );
    expect(mine.map((item: { membershipId: string }) => item.membershipId))
      .toEqual([membershipOverdue]);
    expect(mine[0]).toMatchObject({
      phone: '+212610000006',
      planId: planDeadlines,
      paymentState: 'overdue',
      memberId: customerOverdue,
      siteId: atlasOne,
      amountMinor: '25000',
    });
  });

  it('serves an assigned custom role holding memberships.read and members.read, scoped to its site', async () => {
    const response = await api(app, 'deadlines')
      .get('/membership-deadlines?view=expired')
      .expect(200);
    const mine = response.body.items.filter((item: { membershipId: string }) =>
      [
        membershipRecordedExpired,
        membershipExpiredPaid,
        membershipExpiredSiteTwo,
      ].includes(item.membershipId),
    );
    expect(mine.map((item: { membershipId: string }) => item.membershipId)).toEqual([
      membershipRecordedExpired,
      membershipExpiredPaid,
    ]);
    expect(
      response.body.items.every(
        (item: { site: string }) => item.site === 'Atlas One',
      ),
    ).toBe(true);
  });

  it('degrades the plan name and payment state for a role without plans.read or periods.read', async () => {
    const response = await api(app, 'deadlinesMinimal')
      .get('/membership-deadlines?view=expired')
      .expect(200);
    const expiredPaid = response.body.items.find(
      (item: { membershipId: string }) => item.membershipId === membershipExpiredPaid,
    );
    expect(expiredPaid).toBeDefined();
    expect(expiredPaid).toMatchObject({
      phone: '+212610000003',
      planId: planDeadlines,
      plan: null,
      periodId: null,
      paymentState: 'review',
    });
  });

  it('hides stored but unactivated plan and period grants behind the projection gate', async () => {
    const response = await api(partialApp, 'deadlinesPartial')
      .get('/membership-deadlines?view=expired')
      .expect(200);
    const expiredPaid = response.body.items.find(
      (item: { membershipId: string }) => item.membershipId === membershipExpiredPaid,
    );
    expect(expiredPaid).toBeDefined();
    expect(expiredPaid).toMatchObject({
      phone: '+212610000003',
      planId: planDeadlines,
      plan: null,
      periodId: null,
      paymentState: 'review',
    });
    expect(
      response.body.items.every(
        (item: { site: string }) => item.site === 'Atlas One',
      ),
    ).toBe(true);
  });

  it('gates the period projection against a payments.collect role without periods.read', async () => {
    const response = await api(app, 'collectDeadlines')
      .get('/membership-deadlines?view=expired')
      .expect(200);
    const expiredPaid = response.body.items.find(
      (item: { membershipId: string }) => item.membershipId === membershipExpiredPaid,
    );
    expect(expiredPaid).toBeDefined();
    expect(expiredPaid).toMatchObject({
      plan: null,
      periodId: null,
      paymentState: 'review',
      planId: planDeadlines,
    });
  });

  it('denies the overdue view to roles without effective periods.read', async () => {
    const minimal = await api(app, 'deadlinesMinimal')
      .get('/membership-deadlines?view=overdue');
    expect(minimal.status).toBe(403);
    expect(minimal.body).toEqual(forbiddenBody);
    const partial = await api(partialApp, 'deadlinesPartial')
      .get('/membership-deadlines?view=overdue');
    expect(partial.status).toBe(403);
    expect(partial.body).toEqual(forbiddenBody);
    const collect = await api(app, 'collectDeadlines')
      .get('/membership-deadlines?view=overdue');
    expect(collect.status).toBe(403);
    expect(collect.body).toEqual(forbiddenBody);
    const fullAccess = await api(app, 'deadlines')
      .get('/membership-deadlines?view=overdue');
    expect(fullAccess.status).toBe(200);
  });

  it('denies an unassigned site, a foreign organization and a revoked member', async () => {
    const deadlineReader = await api(app, 'deadlines')
      .get(`/membership-deadlines?view=expired&siteId=${atlasTwo}`);
    expect(deadlineReader.status).toBe(403);
    expect(deadlineReader.body).toEqual(forbiddenBody);
    const manager = await api(app, 'manager')
      .get(`/membership-deadlines?view=expired&siteId=${atlasTwo}`);
    expect(manager.status).toBe(403);
    expect(manager.body).toEqual(forbiddenBody);
    const foreignStaff = await api(app, 'foreign', atlas)
      .get('/membership-deadlines?view=expired');
    expect(foreignStaff.status).toBe(403);
    expect(foreignStaff.body).toEqual(forbiddenBody);
    const foreignOwner = await api(app, 'owner', rif)
      .get('/membership-deadlines?view=expired');
    expect(foreignOwner.status).toBe(403);
    expect(foreignOwner.body).toEqual(forbiddenBody);
    const revoked = await api(app, 'revoked')
      .get('/membership-deadlines?view=expired');
    expect(revoked.status).toBe(403);
    expect(revoked.body).toEqual(forbiddenBody);
  });

  it('denies a custom role without the members.read co-grant and unactivated grants', async () => {
    const missingCoGrant = await api(app, 'membershipsOnly')
      .get('/membership-deadlines?view=expired');
    expect(missingCoGrant.status).toBe(403);
    expect(missingCoGrant.body).toEqual(forbiddenBody);
    const disabledGrant = await api(disabledApp, 'deadlines')
      .get('/membership-deadlines?view=expired');
    expect(disabledGrant.status).toBe(403);
    expect(disabledGrant.body).toEqual(forbiddenBody);
  });

  it('returns the typed size error before sending a CSV attachment', async () => {
    const exportSpy = vi.spyOn(app.get(MembershipDeadlinesService), 'exportForRequest')
      .mockRejectedValueOnce(new CustomerDomainError('DEADLINE_EXPORT_TOO_LARGE'));
    try {
      const response = await api(app, 'owner').get('/membership-deadlines/export?view=expired').expect(413);
      expect(response.body.code).toBe('DEADLINE_EXPORT_TOO_LARGE');
      expect(response.headers['cache-control']).toContain('no-store');
      expect(response.headers['content-type']).not.toContain('text/csv');
      expect(response.headers['content-disposition']).toBeUndefined();
      expect(response.text).not.toContain('Nom complet');
    } finally {
      exportSpy.mockRestore();
    }
  });

  it('keeps the CSV export Owner-only', async () => {
    await api(app, 'manager')
      .get('/membership-deadlines/export?view=expired')
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'deadlines')
      .get('/membership-deadlines/export?view=expired')
      .expect(403)
      .expect(forbiddenBody);
    const response = await api(app, 'owner')
      .get('/membership-deadlines/export?view=expired')
      .expect(200);
    expect(response.headers['content-type']).toContain('text/csv');
    expect(response.text).toContain('Expired Paid');
  });
});

describe('reminder check before WhatsApp opens', () => {
  const activePhone = '+212610000005';
  const overduePhone = '+212610000006';
  let endDates: Map<string, string>;
  let endedStates: Map<string, boolean>;
  let dueDates: Map<string, string>;

  beforeAll(async () => {
    const ends = await admin`SELECT membership.id, membership.end_date::text AS date,
        (membership.status = 'expired' OR membership.end_date < (now() AT TIME ZONE site.timezone)::date) AS ended
      FROM app.memberships membership JOIN app.sites site ON site.id = membership.site_id
      WHERE membership.organization_id = ${atlas}`;
    const dues = await admin`SELECT id, due_date::text AS date FROM app.membership_periods WHERE organization_id = ${atlas}`;
    endDates = new Map(ends.map((row) => [row.id as string, row.date as string]));
    endedStates = new Map(ends.map((row) => [row.id as string, row.ended as boolean]));
    dueDates = new Map(dues.map((row) => [row.id as string, row.date as string]));
  });

  const ending = (membershipId: string, phone: string | null, changes: Record<string, unknown> = {}) => ({
    purpose: 'reminder', phone, periodId: null, dateKind: 'membership-end', date: endDates.get(membershipId),
    ended: endedStates.get(membershipId), amountMinor: null, ...changes,
  });
  const owing = (periodId: string, phone: string | null, changes: Record<string, unknown> = {}) => ({
    purpose: 'reminder', phone, periodId, dateKind: 'payment-due', date: dueDates.get(periodId),
    ended: false, amountMinor: '25000', ...changes,
  });
  const check = (token: string, membershipId: string, body: object, organization = atlas) =>
    api(app, token, organization).post(`/membership-deadlines/${membershipId}/message-check`).send(body);

  it('answers in one read transaction with one business statement and writes nothing', async () => {
    const written = async () => (await admin`SELECT
      (SELECT count(*)::int FROM private.audit_events) AS audits,
      (SELECT count(*)::int FROM private.idempotency_requests) AS requests,
      (SELECT max(updated_at) FROM app.customers) AS members,
      (SELECT max(updated_at) FROM app.memberships) AS memberships`)[0];
    const before = await written();
    const previous = getActiveTelemetryRuntime();
    const operations: Array<{ name: string; statements: number }> = [];
    let statements = 0;
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      countDatabaseStatement: () => { statements += 1; },
      async traceDatabaseOperation(name, work) {
        const start = statements;
        try {
          return await work(() => undefined);
        } finally {
          operations.push({ name, statements: statements - start });
        }
      },
    });
    try {
      const response = await check('deadlines', membershipActive, ending(membershipActive, activePhone)).expect(200);
      expect(response.body).toEqual({ result: 'ready', phone: activePhone });
      expect(response.headers['cache-control']).toBe('private, no-store');
    } finally {
      setActiveTelemetryRuntime(previous);
    }
    expect(operations.filter(({ name }) => name === 'identity_read')).toHaveLength(1);
    expect(operations.filter(({ name }) => name === 'identity_write')).toEqual([]);
    expect(operations.filter(({ name }) => name === 'membership_message_check'))
      .toEqual([{ name: 'membership_message_check', statements: 1 }]);
    expect(await written()).toEqual(before);
  });

  it('is ready for an unpaid period and for a paid membership that ended', async () => {
    expect((await check('deadlines', membershipOverdue, owing(periodOverdue, overduePhone)).expect(200)).body)
      .toEqual({ result: 'ready', phone: overduePhone });
    expect((await check('deadlines', membershipExpiredPaid, ending(membershipExpiredPaid, '+212610000003')).expect(200)).body)
      .toEqual({ result: 'ready', phone: '+212610000003' });
  });

  it('refuses a text that says an ended membership is still running', async () => {
    for (const [membershipId, phone] of [[membershipExpiredPaid, '+212610000003'], [membershipRecordedExpired, '+212610000003']] as const) {
      const body = ending(membershipId, phone);
      expect(body.ended).toBe(true);
      expect((await check('deadlines', membershipId, body).expect(200)).body).toEqual({ result: 'ready', phone });
      expect((await check('deadlines', membershipId, { ...body, ended: false }).expect(200)).body)
        .toMatchObject({ result: 'details-changed', details: { status: 'current', ended: true } });
    }
  });

  it('returns the current phone when it changed or was removed', async () => {
    const body = ending(membershipActive, activePhone);
    try {
      await admin`UPDATE app.customers SET phone = '+212610000055' WHERE id = ${customerActive}`;
      expect((await check('deadlines', membershipActive, body).expect(200)).body)
        .toEqual({ result: 'phone-changed', phone: '+212610000055' });
      await admin`UPDATE app.customers SET phone = NULL WHERE id = ${customerActive}`;
      expect((await check('deadlines', membershipActive, body).expect(200)).body)
        .toEqual({ result: 'phone-changed', phone: null });
    } finally {
      await admin`UPDATE app.customers SET phone = ${activePhone} WHERE id = ${customerActive}`;
    }
  });

  it('returns the new details of a paid, renewed, corrected or cancelled membership', async () => {
    const paid = await check('deadlines', membershipExpiredPaid, owing(periodExpiredPaid, '+212610000003')).expect(200);
    expect(paid.body).toEqual({
      result: 'details-changed', phone: '+212610000003',
      details: {
        purpose: 'reminder', status: 'settled', ended: true, endDate: endDates.get(membershipExpiredPaid),
        dueDate: dueDates.get(periodExpiredPaid), amountMinor: null,
      },
    });
    const renewed = await check('deadlines', membershipSuperseded, ending(membershipSuperseded, '+212610000007')).expect(200);
    expect(renewed.body).toEqual({
      result: 'details-changed', phone: '+212610000007',
      details: {
        purpose: 'reminder', status: 'renewed', ended: true, endDate: endDates.get(membershipSuperseded),
        dueDate: null, amountMinor: null,
      },
    });
    const corrected = await check('deadlines', membershipOverdue, owing(periodOverdue, overduePhone, { amountMinor: '20000' })).expect(200);
    expect(corrected.body).toMatchObject({ result: 'details-changed', details: { status: 'current', amountMinor: '25000' } });
    const elsewhere = await check('deadlines', membershipActive, owing(periodOverdue, activePhone)).expect(200);
    expect(elsewhere.body).toMatchObject({
      result: 'details-changed', details: { status: 'cancelled', dueDate: null, amountMinor: null },
    });
    try {
      await admin`UPDATE app.memberships SET status = 'cancelled' WHERE id = ${membershipActive}`;
      const cancelled = await check('deadlines', membershipActive, ending(membershipActive, activePhone)).expect(200);
      expect(cancelled.body).toMatchObject({ result: 'details-changed', details: { status: 'cancelled' } });
    } finally {
      await admin`UPDATE app.memberships SET status = 'active' WHERE id = ${membershipActive}`;
    }
  });

  it('returns no period data to a role without periods.read', async () => {
    expect((await check('deadlinesMinimal', membershipActive, ending(membershipActive, activePhone)).expect(200)).body)
      .toEqual({ result: 'ready', phone: activePhone });
    for (const body of [
      owing(periodOverdue, overduePhone),
      ending(membershipOverdue, overduePhone, { amountMinor: '25000' }),
    ]) {
      expect((await check('deadlinesMinimal', membershipOverdue, body).expect(200)).body).toEqual({ result: 'details-hidden' });
    }
    await check('deadlinesMinimal', membershipExpiredPaid, {
      purpose: 'receipt', phone: '+212610000003', paymentId: paymentExpiredSettle,
      startDate: '2026-01-01', endDate: '2026-01-31',
    }).expect(403).expect(forbiddenBody);
  });

  it('denies another site, a revoked site, another gym and a missing right without a phone', async () => {
    const siteTwoBody = ending(membershipExpiredSiteTwo, '+212610000004');
    const activeBody = ending(membershipActive, activePhone);
    expect((await check('owner', membershipExpiredSiteTwo, siteTwoBody).expect(200)).body.result).toBe('ready');
    const denied = [
      await check('deadlines', membershipExpiredSiteTwo, siteTwoBody).expect(404),
      await check('manager', membershipExpiredSiteTwo, siteTwoBody).expect(404),
      await check('owner', id(987654), activeBody).expect(404),
      await check('foreign', membershipActive, activeBody, rif).expect(404),
      await check('foreign', membershipActive, activeBody).expect(403),
      await check('owner', membershipActive, activeBody, rif).expect(403),
      await check('revoked', membershipActive, activeBody).expect(403),
      await check('membershipsOnly', membershipActive, activeBody).expect(403),
      await check('paymentsRead', membershipActive, activeBody).expect(403),
    ];
    try {
      await admin`UPDATE app.site_assignments SET revoked_at = now() WHERE id = ${aDeadlines}`;
      denied.push(await check('deadlines', membershipActive, activeBody).expect(404));
    } finally {
      await admin`UPDATE app.site_assignments SET revoked_at = NULL WHERE id = ${aDeadlines}`;
    }
    for (const response of denied) {
      expect(Object.keys(response.body).sort()).toEqual(['code', 'error', 'message', 'statusCode']);
      expect(response.text).not.toContain('+2126');
    }
  });

  it('rejects an invalid identifier or body', async () => {
    const body = ending(membershipActive, activePhone);
    const refused = [
      await check('owner', 'bad', body),
      await check('owner', membershipActive, { ...body, message: 'Bonjour' }),
      await check('owner', membershipActive, { ...body, dateKind: 'payment-due' }),
    ];
    expect(refused.map(({ status }) => status)).toEqual([400, 400, 400]);
  });
});

describe('issue 62 suspended organization reads (AC5)', () => {
  it('retains the permitted reads for the owner of a suspended organization', async () => {
    const expired = await api(app, 'suspendedOwner', customerFixture.suspendedOrg)
      .get('/membership-deadlines?view=expired')
      .expect(200);
    expect(
      expired.body.items.some(
        (item: { membershipId: string }) => item.membershipId === id(73),
      ),
    ).toBe(true);

    await api(app, 'suspendedOwner', customerFixture.suspendedOrg)
      .get('/membership-deadlines/export?view=expired')
      .expect(200);

    const summary = await api(app, 'suspendedOwner', customerFixture.suspendedOrg)
      .get('/payments/summary')
      .expect(200);
    expect(summary.body).toEqual({
      currency: 'MAD',
      today: { count: 0, netAmountMinor: '0', reversedCount: 0, reversedAmountMinor: '0' },
      week: { count: 0, netAmountMinor: '0', reversedCount: 0, reversedAmountMinor: '0' },
      month: { count: 0, netAmountMinor: '0', reversedCount: 0, reversedAmountMinor: '0' },
      sites: [],
      collectors: [],
      assistants: [],
    });

    const receipts = await api(app, 'suspendedOwner', customerFixture.suspendedOrg)
      .get('/payments')
      .expect(200);
    expect(receipts.body.items).toEqual([]);
  });
});

describe('issue 149 Caisse date-filter incident contract', () => {
  let incidentPayments: Awaited<ReturnType<typeof resolveIncidentPayments>>;
  beforeAll(async () => {
    await seedLedgerFixtures(admin);
    incidentPayments = await resolveIncidentPayments(admin);
  });

  function streamGate<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((success, failure) => {
      resolve = success;
      reject = failure;
    });
    return { promise, resolve, reject };
  }

  function captureOperations(beforeOperation?: (operation: string) => Promise<void>) {
    const operations: string[] = [];
    let statements = 0;
    const runtime: TelemetryRuntime = {
      reportUnexpectedError: () => undefined,
      traceDatabaseOperation: async (operation, work) => {
        operations.push(operation);
        if (beforeOperation) await beforeOperation(operation);
        return work(() => undefined);
      },
      countDatabaseStatement: () => {
        statements += 1;
      },
    };
    setActiveTelemetryRuntime(runtime);
    return {
      operations,
      statements: () => statements,
      restore: () => setActiveTelemetryRuntime(undefined),
    };
  }

  function ledgerPath(filter: { siteId?: string; recordedByAuthUserId?: string; receivedFrom?: string; receivedTo?: string }, limit = 25, offset = 0) {
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (filter.siteId) query.set('siteId', filter.siteId);
    if (filter.recordedByAuthUserId) query.set('recordedByAuthUserId', filter.recordedByAuthUserId);
    if (filter.receivedFrom) query.set('receivedFrom', filter.receivedFrom);
    if (filter.receivedTo) query.set('receivedTo', filter.receivedTo);
    query.set('view', 'ledger');
    return `/payments?${query.toString()}`;
  }

  it('serves the exact web Caisse contract through HTTP and reaches the database with oracle rows', async () => {
    const probe = captureOperations();
    let response: Awaited<ReturnType<ReturnType<typeof api>['get']>>;
    try {
      response = await api(app, 'caisseOwner', incidentOrganizationId)
        .get('/payments?limit=25&offset=0&receivedFrom=2026-12-01&view=ledger')
        .expect(200);
    } finally {
      probe.restore();
    }
    expect(probe.operations).toContain('credential_gate');
    expect(probe.operations).toContain('customer_scope');
    expect(probe.operations).toContain('payments_ledger');
    expect(probe.operations.filter(operation => operation.startsWith('payments_ledger_'))).toEqual(['payments_ledger_page']);
    expect(probe.statements()).toBeGreaterThan(0);
    const expected = expectedLedgerPage(incidentPayments, incidentFilterCases.lower_dec1, 25, 0);
    expect(expected.items).toHaveLength(8);
    expect(compareLedgerPage(response.body, expected)).toEqual([]);
    const [rows] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.payments WHERE organization_id = ${incidentOrganizationId}`;
    expect(rows?.count).toBe(11);
  });

  it('streams fresh Owner workspace once before the same oracle-checked ledger rows', async () => {
    const probe = captureOperations();
    try {
      const path = ledgerPath({ receivedFrom: '2026-12-01' }).replace('/payments?', '/payments/ledger-stream?');
      const response = await api(app, 'caisseOwner', incidentOrganizationId).get(path)
        .set('x-gymtrack-workspace', 'selected')
        .buffer(true)
        .parse((res, done) => {
          res.setEncoding('utf8');
          let body = '';
          res.on('data', (chunk: string) => { body += chunk; });
          res.on('end', () => done(null, body));
          res.on('error', done);
        })
        .expect('content-type', /application\/x-ndjson/)
        .expect('cache-control', /private, no-store/)
        .expect(200);
      const frames = String(response.body).trim().split('\n').map(line => JSON.parse(line));
      expect(frames.map(frame => Object.keys(frame))).toEqual([['workspace'], ['ledger']]);
      expect(frames[0]?.workspace).toMatchObject({ organization: { id: incidentOrganizationId, role: 'owner' } });
      expect(compareLedgerPage(frames[1]?.ledger, expectedLedgerPage(
        incidentPayments, incidentFilterCases.lower_dec1, 25, 0,
      ))).toEqual([]);
      expect(probe.operations.filter(operation => ['customer_scope', 'selected_workspace', 'customer_workspace', 'payments_ledger'].includes(operation))).toEqual([
        'customer_workspace', 'payments_ledger',
      ]);
    } finally {
      probe.restore();
    }
  });

  it('delivers the authorized workspace while the ledger operation is still waiting', async () => {
    const first = streamGate<unknown>();
    const letLedgerRun = streamGate<void>();
    const probe = captureOperations(async operation => {
      if (operation === 'payments_ledger_page') await letLedgerRun.promise;
    });
    let received = '';
    let settled = false;
    const response = api(app, 'caisseOwner', incidentOrganizationId)
      .get('/payments/ledger-stream?limit=25&offset=0&view=ledger')
      .buffer(true)
      .parse((res, done) => {
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          received += chunk;
          const lineEnd = received.indexOf('\n');
          if (lineEnd < 0) return;
          try {
            first.resolve(JSON.parse(received.slice(0, lineEnd)));
          } catch (error) {
            first.reject(error);
          }
        });
        res.on('end', () => done(null, received));
        res.on('error', done);
      })
      .expect(200)
      .then(() => { settled = true; }, (error: unknown) => { first.reject(error); throw error; });
    void response.catch(() => undefined);
    const timeout = setTimeout(() => first.reject(new Error('Workspace was not streamed before rows')), 3000);
    try {
      expect(await first.promise).toMatchObject({ workspace: { organization: { id: incidentOrganizationId } } });
      expect(received.trim().split('\n')).toHaveLength(1);
      expect(settled).toBe(false);
    } finally {
      clearTimeout(timeout);
      letLedgerRun.resolve();
      try {
        await response;
      } finally {
        probe.restore();
      }
    }
    expect(received.trim().split('\n').map(line => Object.keys(JSON.parse(line)))).toEqual([['workspace'], ['ledger']]);
  });

  it('does not deliver rows to a disconnected Caisse client and recovers the next read', async () => {
    await app.listen(0, '127.0.0.1');
    const held = streamGate<void>();
    const unlock = streamGate<void>();
    const blocker = admin.begin(async tx => {
      await tx`LOCK TABLE app.payments IN ACCESS EXCLUSIVE MODE`;
      held.resolve();
      await unlock.promise;
    });
    void blocker.catch((error: unknown) => held.reject(error));
    const controller = new AbortController();
    try {
      await held.promise;
      const response = await fetch(`${await app.getUrl()}/payments/ledger-stream?limit=25&offset=0&view=ledger`, {
        headers: { authorization: 'Bearer caisseOwner', 'x-organization-id': incidentOrganizationId },
        signal: controller.signal,
      });
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      let first = '';
      try {
        const decoder = new TextDecoder();
        while (!first.includes('\n')) {
          const part = await reader.read();
          if (part.done) throw new Error('Ledger connection closed before the first frame');
          first += decoder.decode(part.value, { stream: true });
        }
        expect(first.trim().split('\n')).toHaveLength(1);
        expect(JSON.parse(first)).toMatchObject({ workspace: { organization: { id: incidentOrganizationId } } });
        controller.abort();
        await expect(reader.read()).rejects.toMatchObject({ name: 'AbortError' });
      } finally {
        reader.releaseLock();
      }
    } finally {
      controller.abort();
      unlock.resolve();
      await blocker;
    }

    const recovered = await api(app, 'caisseOwner', incidentOrganizationId).get(ledgerPath({})).expect(200);
    expect(compareLedgerPage(recovered.body, expectedLedgerPage(incidentPayments, {}, 25, 0))).toEqual([]);
  });

  it('denies an unauthorized stream before projecting workspace or reading ledger rows', async () => {
    const probe = captureOperations();
    try {
      await api(app, 'caisseStaff', incidentOrganizationId)
        .get('/payments/ledger-stream?limit=25&offset=0&view=ledger')
        .expect(403)
        .expect(forbiddenBody);
      await api(app, 'caisseStaff', incidentOrganizationId)
        .get('/payments/ledger-stream?limit=25&offset=0')
        .expect(403)
        .expect(forbiddenBody);
      await api(app, 'caisseOwner', incidentOrganizationId)
        .get('/payments/ledger-stream?limit=25&offset=0')
        .expect(400);
      expect(probe.operations).not.toContain('selected_workspace');
      expect(probe.operations).not.toContain('payments_ledger');
    } finally {
      probe.restore();
    }
  });

  it('covers unfiltered, single-bound, both-bound, same-day, future, collector and site filters', async () => {
    const counts: Record<string, number> = {};
    for (const [name, filter] of Object.entries(incidentFilterCases)) {
      const response = await api(app, 'caisseOwner', incidentOrganizationId)
        .get(ledgerPath(filter))
        .expect(200);
      const expected = expectedLedgerPage(incidentPayments, filter, 25, 0);
      expect(compareLedgerPage(response.body, expected), name).toEqual([]);
      counts[name] = response.body.items.length;
    }
    expect(counts).toMatchObject({
      all: 11,
      lower_nov1: 11,
      lower_dec1: 8,
      upper_nov30: 3,
      both_nov: 3,
      same_day_dec5: 2,
      future_2027: 0,
      collector_dec: 3,
      site_casablanca_dec: 6,
    });
  });

  it('labels the requested collector inside the ledger read without an email or a Staff call', async () => {
    const staff = { authUserId: incidentStaffId, displayName: 'Caisse Staff', role: null };
    const cases: [Parameters<typeof ledgerPath>[0], unknown, boolean][] = [
      [{ recordedByAuthUserId: incidentStaffId, receivedFrom: '2026-12-01' }, staff, false],
      [{ recordedByAuthUserId: incidentStaffId, receivedFrom: '2027-01-01' }, staff, true],
      [{ recordedByAuthUserId: incidentRevokedId, receivedFrom: '2027-01-01' }, { authUserId: incidentRevokedId, displayName: 'Caisse Revoked', role: 'manager' }, true],
      [{ recordedByAuthUserId: incidentOtherOwnerId }, null, true],
    ];
    for (const [filter, expected, expectsFallback] of cases) {
      const probe = captureOperations();
      try {
        const response = await api(app, 'caisseOwner', incidentOrganizationId).get(ledgerPath(filter)).expect(200);
        expect(response.body.selectedCollector).toEqual(expected);
        expect(response.body.items.length === 0).toBe(expectsFallback);
        expect(probe.operations.filter(operation => operation.startsWith('payments_ledger_'))).toEqual(
          expectsFallback ? ['payments_ledger_page', 'payments_ledger_collector_fallback'] : ['payments_ledger_page'],
        );
      } finally {
        probe.restore();
      }
    }
    const unfiltered = await api(app, 'caisseOwner', incidentOrganizationId).get(ledgerPath({})).expect(200);
    expect('selectedCollector' in unfiltered.body).toBe(false);
    const nonLedger = await api(app, 'caisseOwner', incidentOrganizationId)
      .get(`/payments?recordedByAuthUserId=${incidentStaffId}`).expect(200);
    expect('selectedCollector' in nonLedger.body).toBe(false);
  });

  it('pages size two without duplicates or omissions and keeps the recorded timestamp tie stable', async () => {
    const full = expectedLedgerPage(incidentPayments, {}, 25, 0);
    const seen: string[] = [];
    const pageSizes: number[] = [];
    for (let offset = 0; offset < 11; offset += 2) {
      const response = await api(app, 'caisseOwner', incidentOrganizationId)
        .get(ledgerPath({}, 2, offset))
        .expect(200);
      const expected = expectedLedgerPage(incidentPayments, {}, 2, offset);
      expect(compareLedgerPage(response.body, expected), `offset ${offset}`).toEqual([]);
      expect(response.body.hasMore).toBe(offset + 2 < 11);
      pageSizes.push(response.body.items.length);
      seen.push(...response.body.items.map((item: { id: string }) => item.id));
    }
    expect(pageSizes).toEqual([2, 2, 2, 2, 2, 1]);
    expect(seen).toEqual(full.matchingIds);
    expect(new Set(seen).size).toBe(11);
    const tied = full.items.filter((item) => item.recordedAt === '2026-12-10T12:00:00.000Z');
    expect(tied).toHaveLength(2);
    expect(tied.map((item) => item.id)).toEqual(tied.map((item) => item.id).sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)).reverse());
    const firstTie = full.items.findIndex((item) => item.id === tied[0]?.id);
    expect(firstTie).toBe(3);
    expect(seen.slice(0, 4)).toEqual(full.items.slice(0, 4).map((item) => item.id));
    expect(seen.slice(4, 6)).toEqual(full.items.slice(4, 6).map((item) => item.id));
  });

  it('keeps the eleven-receipt fixture frozen with midnight and cross-site collection semantics', async () => {
    const midnight = incidentPayments.find((payment) => payment.amountMinor === '10404');
    const crossSite = incidentPayments.find((payment) => payment.amountMinor === '10505');
    expect(midnight && crossSite).toBeTruthy();
    const [cross] = await admin<{ period_site: string; collected_site: string; timezone: string }[]>`
      SELECT mp.site_id AS period_site, p.collected_site_id AS collected_site, s.timezone
      FROM app.payments p
      JOIN app.membership_periods mp
        ON mp.organization_id = p.organization_id AND mp.id = p.membership_period_id
      JOIN app.sites s ON s.organization_id = p.organization_id AND s.id = p.collected_site_id
      WHERE p.id = ${crossSite!.id}`;
    expect(cross).toEqual({
      period_site: incidentSiteCasablancaId,
      collected_site: incidentSiteTokyoId,
      timezone: 'Asia/Tokyo',
    });
    const fromDec = await api(app, 'caisseOwner', incidentOrganizationId)
      .get(ledgerPath({ receivedFrom: '2026-12-01' }))
      .expect(200);
    const decIds = fromDec.body.items.map((item: { id: string }) => item.id);
    expect(decIds).toContain(midnight!.id);
    expect(decIds).toContain(crossSite!.id);
    expect(fromDec.body.items.find((item: { id: string }) => item.id === crossSite!.id)).toMatchObject({
      siteId: incidentSiteTokyoId,
      collectedSiteId: incidentSiteTokyoId,
      receiptDetails: null,
      amountMinor: '10505',
    });
    const toNov = await api(app, 'caisseOwner', incidentOrganizationId)
      .get(ledgerPath({ receivedTo: '2026-11-30' }))
      .expect(200);
    const novIds = toNov.body.items.map((item: { id: string }) => item.id);
    expect(novIds).not.toContain(midnight!.id);
    expect(novIds).not.toContain(crossSite!.id);
    const [midnightRow] = await admin<{ local_time: string }[]>`
      SELECT to_char(p.received_at AT TIME ZONE s.timezone, 'HH24:MI:SS') AS local_time
      FROM app.payments p
      JOIN app.sites s ON s.organization_id = p.organization_id AND s.id = p.collected_site_id
      WHERE p.id = ${midnight!.id}`;
    expect(midnightRow?.local_time).toBe('00:00:00');
    const [rows] = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.payments WHERE organization_id = ${incidentOrganizationId}`;
    expect(rows?.count).toBe(11);
  });

  it('resolves Casablanca Ramadan day boundaries and isolates multiple tenants', async () => {
    for (const [name, filter] of Object.entries(ramadanFilterCases)) {
      const response = await api(app, 'caisseOtherOwner', incidentOtherOrganizationId)
        .get(ledgerPath(filter))
        .expect(200);
      const expected = expectedLedgerPage(ramadanPayments, filter, 25, 0);
      expect(expected.items).toHaveLength(4);
      expect(compareLedgerPage(response.body, expected), name).toEqual([]);
    }
    const otherAll = await api(app, 'caisseOtherOwner', incidentOtherOrganizationId)
      .get(ledgerPath({}))
      .expect(200);
    const otherIds = otherAll.body.items.map((item: { id: string }) => item.id);
    expect(otherIds).toHaveLength(12);
    const primaryAll = await api(app, 'caisseOwner', incidentOrganizationId)
      .get(ledgerPath({}))
      .expect(200);
    const primaryIds = primaryAll.body.items.map((item: { id: string }) => item.id);
    expect(primaryIds).toHaveLength(11);
    expect(primaryIds.some((id: string) => otherIds.includes(id))).toBe(false);
    await api(app, 'caisseOwner', incidentOtherOrganizationId).get(ledgerPath({})).expect(403).expect(forbiddenBody);
    await api(app, 'caisseOtherOwner', incidentOrganizationId).get(ledgerPath({})).expect(403).expect(forbiddenBody);
  });

  it('denies Staff ledger, wrong-organization and revoked actors before payments_ledger while allowing scoped non-ledger reads', async () => {
    const staffLedger = captureOperations();
    try {
      await api(app, 'caisseStaff', incidentOrganizationId)
        .get('/payments?limit=25&offset=0&receivedFrom=2026-12-01&view=ledger')
        .expect(403)
        .expect(forbiddenBody);
      await api(app, 'caisseStaff', incidentOrganizationId)
        .get(`/payments?limit=25&offset=0&siteId=${incidentSiteCasablancaId}&view=ledger`)
        .expect(403)
        .expect(forbiddenBody);
    } finally {
      staffLedger.restore();
    }
    expect(staffLedger.operations).toContain('customer_scope');
    expect(staffLedger.operations).not.toContain('payments_ledger');
    expect(staffLedger.statements()).toBeGreaterThan(0);

    for (const [token, organization] of [
      ['caisseOwner', incidentOtherOrganizationId],
      ['caisseOtherOwner', incidentOrganizationId],
      ['caisseRevoked', incidentOrganizationId],
    ] as const) {
      const probe = captureOperations();
      try {
        await api(app, token, organization).get(ledgerPath({})).expect(403).expect(forbiddenBody);
      } finally {
        probe.restore();
      }
      expect(probe.operations).not.toContain('payments_ledger');
      expect(probe.statements()).toBeGreaterThan(0);
    }

    const staffRead = captureOperations();
    let scoped: Awaited<ReturnType<ReturnType<typeof api>['get']>>;
    let filtered: Awaited<ReturnType<ReturnType<typeof api>['get']>>;
    try {
      scoped = await api(app, 'caisseStaff', incidentOrganizationId)
        .get('/payments?limit=25&offset=0')
        .expect(200);
      filtered = await api(app, 'caisseStaff', incidentOrganizationId)
        .get(`/payments?limit=25&offset=0&siteId=${incidentSiteCasablancaId}&receivedFrom=2026-12-01`)
        .expect(200);
    } finally {
      staffRead.restore();
    }
    expect(staffRead.operations).toContain('payments_ledger');
    expect(compareLedgerPage(scoped.body, expectedLedgerPage(incidentPayments, {}, 25, 0, [incidentSiteCasablancaId]))).toEqual([]);
    expect(compareLedgerPage(filtered.body, expectedLedgerPage(incidentPayments, { siteId: incidentSiteCasablancaId, receivedFrom: '2026-12-01' }, 25, 0, [incidentSiteCasablancaId]))).toEqual([]);
    expect(scoped.body.items.every((item: { siteId: string }) => item.siteId === incidentSiteCasablancaId)).toBe(true);
    await api(app, 'caisseStaff', incidentOrganizationId)
      .get(`/payments?limit=25&offset=0&siteId=${incidentSiteTokyoId}`)
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'caisseRevoked', incidentOrganizationId).get('/payments?limit=25&offset=0').expect(403).expect(forbiddenBody);
  });

  it.for([
    { route: 'ledger', path: () => ledgerPath({}), table: 'app.payments', items: 12 },
    { route: 'deadlines', path: () => '/membership-deadlines?view=expired', table: 'app.membership_periods', items: undefined },
  ])('rolls back a $route read blocked past its lock budget and serves another tenant on the same backend', async ({ path, table, items }, { onTestFinished }) => {
    const releaseSlots = await holdPoolSlots(database, RUNTIME_DATABASE_CLIENT_OPTIONS.max - 1);
    onTestFinished(releaseSlots);
    const backend = async () => {
      const [state] = await database.db.execute<{ pid: number; identity: string | null; statement: string }>(sql`
        SELECT pg_backend_pid() AS pid,
          nullif(current_setting('gymtrack.auth_user_id', true), '') AS identity,
          current_setting('statement_timeout') AS statement
      `);
      return state;
    };
    const initial = await backend();
    expect(initial?.identity).toBeNull();
    const metrics: string[] = [];
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      traceDatabaseOperation: async (_operation, work) => work(() => undefined),
      recordRequestMetric: (name, value) => {
        if (value > 0) metrics.push(name);
      },
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const lock = admin.begin(async (transaction) => {
      await transaction.unsafe(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
      locked();
      await held;
    });
    try {
      await acquired;
      const blocked = await api(app, 'caisseOwner', incidentOrganizationId).get(path()).expect(503);
      expect(blocked.body).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    } finally {
      release();
      await lock;
      setActiveTelemetryRuntime(undefined);
    }
    expect(metrics).toContain('read_lock_timeouts');
    expect(metrics).not.toContain('read_deadline_exceeded');
    expect(await backend()).toEqual(initial);
    const next = await api(app, 'caisseOtherOwner', incidentOtherOrganizationId).get(path()).expect(200);
    if (items !== undefined) expect(next.body.items).toHaveLength(items);
    expect(await backend()).toEqual(initial);
  });
});

describe('payments SELECT policy parity', () => {
  const uSummaryEdge = id(390);
  const uRevokedSummary = id(391);
  const mSummaryEdge = id(392);
  const mRevokedSummary = id(393);
  const unknownUser = id(394);

  beforeAll(async () => {
    await admin`INSERT INTO auth.users VALUES (${uSummaryEdge}),(${uRevokedSummary})`;
    await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id, contact_email, revoked_at) VALUES
      (${mSummaryEdge},${atlas},${uSummaryEdge},NULL,${roleSummary},'summary.edge@atlas.test',NULL),
      (${mRevokedSummary},${atlas},${uRevokedSummary},NULL,${roleSummary},'summary.revoked@atlas.test',now())`;
    await admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id, revoked_at) VALUES
      (${id(395)},${atlas},${mSummaryEdge},${atlasOne},NULL),
      (${id(396)},${atlas},${mSummaryEdge},${atlasTwo},now()),
      (${id(397)},${atlas},${mRevokedSummary},${atlasOne},NULL)`;
    const { dualUser, suspendedOrg, suspendedSite, suspendedOwner } = customerFixture;
    await admin`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status) VALUES
      (${id(380)},${rif},${rifOnly},${id(52)},${id(72)},'2026-10-01','2026-11-01','2026-10-01',25000,'expected'),
      (${id(381)},${suspendedOrg},${suspendedSite},${id(53)},${id(73)},'2026-10-01','2026-11-01','2026-10-01',25000,'expected')`;
    await admin`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id) VALUES
      (${id(382)},${rif},${id(380)},'25000','2026-10-02T10:00:00Z',${dualUser},${rifOnly}),
      (${id(383)},${suspendedOrg},${id(381)},'25000','2026-10-02T10:00:00Z',${suspendedOwner},${suspendedSite})`;
  });

  it('admits the same payments for every staff identity before and after the uncorrelated rewrite', async () => {
    const migration = (file: string) => readFileSync(new URL(`../../../supabase/migrations/${file}`, import.meta.url), 'utf8');
    const staff = await admin<{ auth_user_id: string }[]>`SELECT DISTINCT auth_user_id FROM app.staff_memberships ORDER BY 1`;
    const users = [...staff.map((row) => row.auth_user_id), unknownUser, customerFixture.platformOnly];
    const visibleByUser = async () => {
      const visible = new Map<string, string[]>();
      for (const user of users) {
        const rows = await database.withIdentity(user, (tx) => tx.execute<{ id: string }>(sql`SELECT id FROM app.payments ORDER BY id`));
        visible.set(user, rows.map((row) => row.id));
      }
      const anonymous = await database.db.execute<{ id: string }>(sql`SELECT id FROM app.payments`);
      visible.set('missing identity', anonymous.map((row) => row.id));
      return visible;
    };
    await admin.unsafe(migration('20261216013713_payments_select_policy_uncorrelated_in.sql'));
    const rewritten = await visibleByUser();
    await admin.unsafe(migration('20261129023853_payments_summary_read_select.sql'));
    try {
      const original = await visibleByUser();
      expect(rewritten).toEqual(original);
      expect([...original.values()].filter((ids) => ids.length > 0).length).toBeGreaterThan(3);
      expect(original.get(uSummaryEdge)?.length).toBeGreaterThan(0);
      expect(original.get(uRevokedSummary)).toEqual([]);
      expect(original.get(unknownUser)).toEqual([]);
      expect(original.get(customerFixture.platformOnly)).toEqual([]);
      expect(original.get('missing identity')).toEqual([]);
      expect(original.get(customerFixture.dualUser)).toEqual(expect.arrayContaining([id(382)]));
      expect(original.get(customerFixture.dualUser)).not.toContain(id(383));
      expect(original.get(customerFixture.suspendedOwner)).toEqual([id(383)]);
      expect(original.get(uSummaryEdge)).not.toContain(id(382));
    } finally {
      await admin.unsafe(migration('20261216013713_payments_select_policy_uncorrelated_in.sql'));
    }
  });
});
