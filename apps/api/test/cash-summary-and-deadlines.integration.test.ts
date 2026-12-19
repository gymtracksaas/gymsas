import { readFileSync } from 'node:fs';
import type { Server, ServerResponse } from 'node:http';
import { ConfigService } from '@nestjs/config';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-node';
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

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DashboardOverviewController } from '../src/dashboard-overview/dashboard-overview.controller.js';
import { DashboardOverviewService } from '../src/dashboard-overview/dashboard-overview.service.js';
import {
  DatabaseService,
  RUNTIME_DATABASE_CLIENT_OPTIONS,
  type DatabaseTransaction,
  type IdentityBinder,
  type IdentityReadBudget,
  type ReadLane,
} from '../src/database/database.service.js';
import { ReadBudgetExhausted } from '../src/database/read-budget.js';
import {
  MembershipPeriodsController,
  PaymentsController,
} from '../src/payments/financial.controller.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { FinancialWriteService } from '../src/payments/financial-write.service.js';
import { MembershipDeadlinesController } from '../src/membership-deadlines/membership-deadlines.controller.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { CustomerDomainError } from '../src/customer-domain/errors/customer-domain.error.js';
import { RenewalService } from '../src/membership-deadlines/renewal.service.js';
import {
  customerFixture,
  expectDatabaseCode,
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

  async function withDeadlineReads<T>(
    strategy: DashboardOverviewService['deadlineReads'],
    work: () => PromiseLike<T>,
  ): Promise<T> {
    const dashboard = app.get(DashboardOverviewService);
    const previous = dashboard.deadlineReads;
    dashboard.deadlineReads = strategy;
    try {
      return await work();
    } finally {
      dashboard.deadlineReads = previous;
    }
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

  function writtenSectionKeys(serverResponse: ServerResponse, onWrite: (key: string) => void) {
    const write = serverResponse.write.bind(serverResponse);
    vi.spyOn(serverResponse, 'write').mockImplementation((chunk: unknown) => {
      const text = typeof chunk === 'string'
        ? chunk
        : Buffer.isBuffer(chunk)
          ? chunk.toString('utf8')
          : '';
      for (const line of text.split('\n').filter(Boolean)) {
        onWrite(Object.keys(JSON.parse(line) as object)[0]!);
      }
      return write(chunk);
    });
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
          vi.spyOn(connection, 'unsafe').mockImplementation((query, params, options) => {
            callbacks(query);
            return unsafe(query, params, options);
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
          expect(deadlines).toHaveBeenCalledTimes(2);
          expect(summary).toHaveBeenCalledOnce();
        });
        summary.mockRestore();
        await expectHealthyNextRequest(initial);
        expect(serverResponse.listenerCount('drain')).toBe(1);
        if (outcome === 'drain') {
          serverResponse.emit('drain');
          const result = await request as { status: number; text: string };
          expect(result).toMatchObject({ status: 200 });
          expect(Object.keys(overviewSections(result.text))).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
        } else {
          if (outcome === 'disconnect') serverResponse.destroy();
          expect(await request).toMatchObject({ code: 'ECONNRESET' });
          await expectHealthyNextRequest(initial);
        }
        expectStreamListenersRemoved(serverResponse);
      } finally {
        deadlines.mockRestore();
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
      expect(Object.keys(sections)).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
      expect(tx).toHaveBeenCalledOnce();
      for (const view of ['upcoming', 'expired'] as const) {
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
      for (const strategy of ['sequential', 'paired'] as const) {
        const overview = await withDeadlineReads(strategy, () =>
          api(app, principal).get('/dashboard-overview').expect(200));
        const sections = overviewSections(overview.text);
        expect(Object.keys(sections)).toEqual(
          principal === 'owner'
            ? ['workspace', 'upcoming', 'expired', 'summary']
            : ['workspace', 'upcoming', 'expired'],
        );
        for (const view of ['upcoming', 'expired'] as const) {
          const page = await api(app, principal)
            .get(`/membership-deadlines?view=${view}&limit=6&offset=0`).expect(200);
          expect(sections[view], `${strategy} ${principal} ${view}`).toEqual(page.body);
          if (principal === 'deadlinesMinimal' || principal === 'collectDeadlines') {
            const preview = sections[view] as { items: Array<{ plan: null; periodId: null; paymentState: string }> };
            expect(preview.items.every((item) =>
              item.plan === null && item.periodId === null && item.paymentState === 'review')).toBe(true);
          }
        }
      }
    },
  );

  it('returns the same streamed sections when both deadline reads are pipelined in one savepoint', async () => {
    const dashboard = app.get(DashboardOverviewService);
    const sequential = overviewSections((await api(app, 'owner').get('/dashboard-overview').expect(200)).text);
    const statements = vi.spyOn(MembershipDeadlinesService.prototype, 'readPage');
    dashboard.deadlineReads = 'pipelined';
    try {
      const overview = await api(app, 'owner').get('/dashboard-overview').expect(200);
      const lines = overview.text.trim().split('\n').filter(Boolean).map((line) => Object.keys(JSON.parse(line))[0]);
      expect(lines).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
      const pipelined = overviewSections(overview.text);
      for (const section of ['upcoming', 'expired', 'summary']) expect(pipelined[section]).toEqual(sequential[section]);
      expect(statements.mock.calls.map(([, , filters]) => filters.view)).toEqual(['upcoming', 'expired']);
    } finally {
      dashboard.deadlineReads = 'sequential';
      statements.mockRestore();
    }
  });

  it('keeps sequential deadline reads as the default strategy', () => {
    expect(app.get(DashboardOverviewService).deadlineReads).toBe('sequential');
  });

  it('streams identical ordered sections with paired deadline reads in one transaction and one pair operation', async () => {
    const standalone = {
      upcoming: (await api(app, 'owner').get('/membership-deadlines?view=upcoming&limit=6').expect(200)).body,
      expired: (await api(app, 'owner').get('/membership-deadlines?view=expired&limit=6').expect(200)).body,
      summary: (await api(app, 'owner').get('/payments/summary').expect(200)).body,
    };
    const sequentialProbe = captureDatabaseOperations();
    let sequential: Awaited<ReturnType<ReturnType<typeof api>['get']>>;
    try {
      sequential = await withDeadlineReads('sequential', () =>
        api(app, 'owner').get('/dashboard-overview').expect(200));
    } finally {
      sequentialProbe.restore();
    }
    const sequentialSections = overviewSections(sequential.text);
    expect(Object.keys(sequentialSections)).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
    for (const section of ['upcoming', 'expired', 'summary'] as const) {
      expect(sequentialSections[section]).toEqual(standalone[section]);
    }
    expect(sequentialProbe.names().filter((name) => name === 'dashboard_upcoming')).toHaveLength(1);
    expect(sequentialProbe.names().filter((name) => name === 'dashboard_expired')).toHaveLength(1);
    expect(sequentialProbe.names()).not.toContain('dashboard_deadlines_pair');

    const tx = vi.spyOn(database, 'withIdentity');
    const pairedProbe = captureDatabaseOperations();
    try {
      const overview = await withDeadlineReads('paired', () =>
        api(app, 'owner').get('/dashboard-overview')
          .expect(200)
          .expect('Cache-Control', 'private, no-store, no-transform')
          .expect('Content-Type', /application\/x-ndjson/));
      expect(tx).toHaveBeenCalledOnce();
      const lines = overview.text.trim().split('\n').filter(Boolean).map((line) => Object.keys(JSON.parse(line))[0]);
      expect(lines).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
      const pairedSections = overviewSections(overview.text);
      for (const section of ['upcoming', 'expired', 'summary'] as const) {
        expect(pairedSections[section]).toEqual(sequentialSections[section]);
        expect(pairedSections[section]).toEqual(standalone[section]);
      }
      const pairedNames = pairedProbe.names();
      const pairOperations = pairedProbe.operations.filter((operation) => operation.name === 'dashboard_deadlines_pair');
      expect(pairOperations).toHaveLength(1);
      expect(pairOperations[0]!.statements).toBe(1);
      expect(pairedNames).not.toContain('membership_deadline_rows');
      expect(pairedNames).not.toContain('dashboard_upcoming');
      expect(pairedNames).not.toContain('dashboard_expired');
      expect(pairedNames.filter((name) => name === 'identity_read')).toHaveLength(1);
      expect(pairedNames.indexOf('customer_workspace')).toBeGreaterThanOrEqual(0);
      expect(pairedNames.indexOf('customer_workspace')).toBeLessThan(pairedNames.indexOf('dashboard_deadlines_pair'));
      expect(pairedNames.indexOf('dashboard_deadlines_pair')).toBeLessThan(pairedNames.indexOf('dashboard_cash_summary'));
      expect(pairedProbe.statements()).toBe(sequentialProbe.statements() - 1);
    } finally {
      pairedProbe.restore();
      tx.mockRestore();
    }
  });

  it.each(['manager', 'deadlines'] as const)(
    'writes the final paired expired section after the transaction releases for %s',
    async (principal) => {
      const writes: Array<{ key: string; released: boolean }> = [];
      let released = false;
      const original = database.withIdentity.bind(database);
      const identity = vi.spyOn(database, 'withIdentity').mockImplementation(
        async <T>(
          authUserId: string,
          work: (tx: DatabaseTransaction) => Promise<T>,
          isolation?: 'repeatable read',
          budget?: IdentityReadBudget,
          lane?: ReadLane,
          bind?: IdentityBinder,
        ): Promise<T> => {
          try {
            return await original(authUserId, work, isolation, budget, lane, bind);
          } finally {
            released = true;
          }
        },
      );
      try {
        const response = observeResponse((serverResponse) => {
          writtenSectionKeys(serverResponse, (key) => writes.push({ key, released }));
        });
        const overview = await withDeadlineReads('paired', () =>
          api(app, principal).get('/dashboard-overview').expect(200));
        await response;
        expect(identity).toHaveBeenCalledOnce();
        expect(overview.headers['content-type']).toMatch(/application\/x-ndjson/);
        expect(writes.map((write) => write.key)).toEqual(['workspace', 'upcoming', 'expired']);
        expect(writes.find((write) => write.key === 'expired')?.released).toBe(true);
      } finally {
        identity.mockRestore();
      }
    },
  );

  it('keeps paired deadline previews independent from cash for Manager, summary-only and collect-only roles', async () => {
    const service = app.get(MembershipDeadlinesService);
    const pair = vi.spyOn(service, 'readDashboardPreviews');
    const deadlines = vi.spyOn(service, 'readPage');
    const cash = vi.spyOn(app.get(FinancialReadService), 'readDashboardCashSummary');
    try {
      const manager = await withDeadlineReads('paired', () =>
        api(app, 'manager').get('/dashboard-overview').expect(200));
      expect(Object.keys(overviewSections(manager.text))).toEqual(['workspace', 'upcoming', 'expired']);
      expect(pair).toHaveBeenCalledOnce();
      expect(deadlines).not.toHaveBeenCalled();
      expect(cash).not.toHaveBeenCalled();
      expect(overviewSections(manager.text).upcoming).toMatchObject({ items: expect.any(Array), hasMore: expect.any(Boolean) });
      expect(overviewSections(manager.text).expired).toMatchObject({ items: expect.any(Array), hasMore: expect.any(Boolean) });

      pair.mockClear();
      deadlines.mockClear();
      cash.mockClear();
      const summary = await withDeadlineReads('paired', () =>
        api(app, 'summary').get('/dashboard-overview').expect(200));
      expect(Object.keys(overviewSections(summary.text))).toEqual(['workspace', 'summary']);
      expect(pair).not.toHaveBeenCalled();
      expect(deadlines).not.toHaveBeenCalled();
      expect(cash).toHaveBeenCalledOnce();
      expect(overviewSections(summary.text).summary).toEqual(
        (await api(app, 'summary').get('/payments/summary').expect(200)).body,
      );

      pair.mockClear();
      deadlines.mockClear();
      cash.mockClear();
      const collect = await withDeadlineReads('paired', () =>
        api(app, 'collectOnly').get('/dashboard-overview').expect(200));
      expect(Object.keys(overviewSections(collect.text))).toEqual(['workspace']);
      expect(pair).not.toHaveBeenCalled();
      expect(deadlines).not.toHaveBeenCalled();
      expect(cash).not.toHaveBeenCalled();
    } finally {
      pair.mockRestore();
      deadlines.mockRestore();
      cash.mockRestore();
    }
  });

  it('streams paired deadline previews while a delayed cash summary is still pending', async () => {
    const financial = app.get(FinancialReadService);
    const original = financial.readDashboardCashSummary.bind(financial);
    const entered = deferred<void>();
    const release = deferred<void>();
    const summary = vi.spyOn(financial, 'readDashboardCashSummary').mockImplementationOnce(async (tx, scope, beforeRows) => {
      entered.resolve();
      await release.promise;
      return original(tx, scope, beforeRows);
    });
    const writes: string[] = [];
    const responseReady = observeResponse((serverResponse) => {
      writtenSectionKeys(serverResponse, (key) => writes.push(key));
    });
    const request = withDeadlineReads('paired', () =>
      api(app, 'owner').get('/dashboard-overview').expect(200));
    try {
      await responseReady;
      await entered.promise;
      await vi.waitFor(() => expect(writes).toEqual(['workspace', 'upcoming', 'expired']));
      expect(writes).not.toContain('summary');
      release.resolve();
      const overview = await request;
      expect(writes).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
      const sections = overviewSections(overview.text);
      const standalone = {
        summary: (await api(app, 'owner').get('/payments/summary').expect(200)).body,
      };
      expect(sections.summary).toEqual(standalone.summary);
    } finally {
      release.resolve();
      await request.catch(() => undefined);
      summary.mockRestore();
    }
  });

  it('keeps paired deadline previews usable when the cash summary fails', async () => {
    const initial = await runtimeState();
    const summary = vi.spyOn(app.get(FinancialReadService), 'readDashboardCashSummary')
      .mockImplementationOnce(async (tx) => {
        await tx.execute(sql`SELECT 1 / 0`);
        throw new Error('Expected cash summary failure');
      });
    try {
      const overview = await withDeadlineReads('paired', () =>
        api(app, 'owner').get('/dashboard-overview').expect(200));
      const sections = overviewSections(overview.text);
      expect(Object.keys(sections)).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
      for (const view of ['upcoming', 'expired'] as const) {
        const page = await api(app, 'owner')
          .get(`/membership-deadlines?view=${view}&limit=6`).expect(200);
        expect(sections[view]).toEqual(page.body);
      }
      expect(sections.summary).toBeNull();
    } finally {
      summary.mockRestore();
    }
    await expectHealthyNextRequest(initial);
  });

  it('serves paired deadline previews after a slow query within the section timeout', async () => {
    const service = app.get(MembershipDeadlinesService);
    const original = service.readDashboardPreviews.bind(service);
    const pair = vi.spyOn(service, 'readDashboardPreviews').mockImplementationOnce(async (tx, scope) => {
      await tx.execute(sql`SELECT pg_sleep(0.1)`);
      return original(tx, scope);
    });
    try {
      const overview = await withDeadlineReads('paired', () =>
        api(app, 'owner').get('/dashboard-overview').expect(200));
      const sections = overviewSections(overview.text);
      expect(Object.keys(sections)).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
      for (const view of ['upcoming', 'expired'] as const) {
        const page = await api(app, 'owner')
          .get(`/membership-deadlines?view=${view}&limit=6`).expect(200);
        expect(sections[view]).toEqual(page.body);
      }
      expect(sections.summary).toEqual(
        (await api(app, 'owner').get('/payments/summary').expect(200)).body,
      );
    } finally {
      pair.mockRestore();
    }
  });

  it.each([
    { name: 'recovers both deadline previews', failUpcoming: false, failExpired: false },
    { name: 'keeps upcoming when expired recovery fails', failUpcoming: false, failExpired: true },
    { name: 'keeps expired when upcoming recovery fails', failUpcoming: true, failExpired: false },
  ] as const)('falls back to the separate deadline readers once when paired fails and $name', async ({ failUpcoming, failExpired }) => {
    const service = app.get(MembershipDeadlinesService);
    const sequential = overviewSections((await withDeadlineReads('sequential', () =>
      api(app, 'owner').get('/dashboard-overview').expect(200))).text);
    const pair = vi.spyOn(service, 'readDashboardPreviews').mockImplementationOnce(async (tx) => {
      await tx.execute(sql`SELECT 1 / 0`);
      throw new Error('Expected paired read failure');
    });
    const original = service.readPage.bind(service);
    const reads = vi.spyOn(service, 'readPage').mockImplementation(async (tx, scope, filters, page, preview) => {
      if ((failUpcoming && filters.view === 'upcoming') || (failExpired && filters.view === 'expired')) {
        await tx.execute(sql`SELECT 1 / 0`);
        throw new Error('Expected recovery read failure');
      }
      return original(tx, scope, filters, page, preview);
    });
    const probe = captureDatabaseOperations();
    try {
      const overview = await withDeadlineReads('paired', () =>
        api(app, 'owner').get('/dashboard-overview').expect(200));
      const sections = overviewSections(overview.text);
      expect(Object.keys(sections)).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
      expect(pair).toHaveBeenCalledOnce();
      expect(reads.mock.calls.map(([, , filters]) => filters.view).sort()).toEqual(['expired', 'upcoming']);
      expect(sections.upcoming).toEqual(failUpcoming ? null : sequential.upcoming);
      expect(sections.expired).toEqual(failExpired ? null : sequential.expired);
      expect(sections.summary).toEqual(sequential.summary);
      const names = probe.names();
      const pairOperation = probe.operations.filter((operation) => operation.name === 'dashboard_deadlines_pair');
      expect(pairOperation).toHaveLength(1);
      expect(pairOperation[0]!.statements).toBe(1);
      for (const operation of ['dashboard_upcoming', 'dashboard_expired'] as const) {
        const observed = probe.operations.filter((candidate) => candidate.name === operation);
        expect(observed).toHaveLength(1);
        expect(observed[0]!.statements).toBeGreaterThanOrEqual(1);
      }
      expect(names.indexOf('dashboard_deadlines_pair')).toBeLessThan(names.indexOf('dashboard_upcoming'));
      expect(names.indexOf('dashboard_deadlines_pair')).toBeLessThan(names.indexOf('dashboard_expired'));
    } finally {
      probe.restore();
      reads.mockRestore();
      pair.mockRestore();
    }
  });

  it('keeps upcoming and cash usable when the sequential expired preview fails', async () => {
    const service = app.get(MembershipDeadlinesService);
    const original = service.readPage.bind(service);
    const reads = vi.spyOn(service, 'readPage').mockImplementation(async (tx, scope, filters, page, preview) => {
      if (filters.view === 'expired') {
        await tx.execute(sql`SELECT 1 / 0`);
        throw new Error('Expected expired read failure');
      }
      return original(tx, scope, filters, page, preview);
    });
    try {
      const overview = await withDeadlineReads('sequential', () =>
        api(app, 'owner').get('/dashboard-overview').expect(200));
      const views = reads.mock.calls.map(([, , filters]) => filters.view);
      const sections = overviewSections(overview.text);
      expect(Object.keys(sections)).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
      expect(sections.upcoming).toEqual(
        (await api(app, 'owner').get('/membership-deadlines?view=upcoming&limit=6').expect(200)).body,
      );
      expect(sections.expired).toBeNull();
      expect(sections.summary).toEqual(
        (await api(app, 'owner').get('/payments/summary').expect(200)).body,
      );
      expect(views).toEqual(['upcoming', 'expired']);
    } finally {
      reads.mockRestore();
    }
  });

  it('does not retry a paired statement timeout and serves the next tenant on the same backend', async () => {
    const initial = await runtimeState();
    const service = app.get(MembershipDeadlinesService);
    let statementTimeout: string | undefined;
    const timedOut = vi.fn();
    const pair = vi.spyOn(service, 'readDashboardPreviews').mockImplementationOnce(async (tx) => {
      const [settings] = await tx.execute<{ statement: string }>(
        sql`SELECT current_setting('statement_timeout') AS statement`,
      );
      statementTimeout = settings?.statement;
      try {
        await tx.execute(sql`SELECT pg_sleep(10)`);
      } catch (error) {
        timedOut(error);
        throw error;
      }
      throw new Error('Expected statement timeout');
    });
    const reads = vi.spyOn(service, 'readPage');
    const probe = captureDatabaseOperations();
    try {
      const overview = await withDeadlineReads('paired', () =>
        api(app, 'owner').get('/dashboard-overview').expect(200));
      const sections = overviewSections(overview.text);
      expect(Object.keys(sections)).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
      expect(sections.upcoming).toBeNull();
      expect(sections.expired).toBeNull();
      expect(sections.summary).toEqual(
        (await api(app, 'owner').get('/payments/summary').expect(200)).body,
      );
      expect(pair).toHaveBeenCalledOnce();
      expect(reads).not.toHaveBeenCalled();
      expect(statementTimeout).toBe('2s');
      expect(timedOut).toHaveBeenCalledOnce();
      expectDatabaseCode(timedOut.mock.calls[0]![0], '57014');
      expect(probe.metrics()).toContain('dashboard_section_timeouts');
      expect(probe.operations.filter((operation) => operation.name === 'dashboard_deadlines_pair')).toHaveLength(1);
      expect(probe.operations.filter((operation) => operation.name === 'membership_deadline_rows')).toHaveLength(0);
      expect(probe.names()).not.toContain('dashboard_upcoming');
      expect(probe.names()).not.toContain('dashboard_expired');
    } finally {
      probe.restore();
      reads.mockRestore();
      pair.mockRestore();
    }
    await expectHealthyNextRequest(initial);
  });

  it('does not retry a paired connection failure, authorization failure or exhausted budget', async () => {
    const initial = await runtimeState();
    const service = app.get(MembershipDeadlinesService);
    const failures = [
      Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      new CustomerDomainError('FORBIDDEN'),
      new ReadBudgetExhausted(),
    ];
    const pair = vi.spyOn(service, 'readDashboardPreviews');
    const reads = vi.spyOn(service, 'readPage');
    try {
      for (const failure of failures) {
        pair.mockRejectedValueOnce(failure);
        const probe = captureDatabaseOperations();
        try {
          const overview = await withDeadlineReads('paired', () =>
            api(app, 'owner').get('/dashboard-overview').expect(200));
          const sections = overviewSections(overview.text);
          expect(Object.keys(sections)).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
          expect(sections.upcoming).toBeNull();
          expect(sections.expired).toBeNull();
          expect(sections.summary).toMatchObject({ currency: 'MAD', today: expect.any(Object) });
          expect(probe.names().filter((name) => name === 'dashboard_deadlines_pair')).toHaveLength(1);
          expect(probe.names()).not.toContain('dashboard_upcoming');
          expect(probe.names()).not.toContain('dashboard_expired');
        } finally {
          probe.restore();
        }
      }
      expect(pair).toHaveBeenCalledTimes(3);
      expect(reads).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
      pair.mockRestore();
    }
    await expectHealthyNextRequest(initial);
  });

  it('does not retry a disconnected paired read and serves the next tenant after its SQL settles', async () => {
    const initial = await runtimeState();
    const service = app.get(MembershipDeadlinesService);
    const entered = deferred<void>();
    const settled = vi.fn();
    const timedOut = vi.fn();
    const pair = vi.spyOn(service, 'readDashboardPreviews').mockImplementationOnce(async (tx) => {
      entered.resolve();
      try {
        await tx.execute(sql`SELECT pg_sleep(10), 'paired-disconnect-probe'`);
      } catch (error) {
        timedOut(error);
        throw error;
      } finally {
        settled();
      }
      throw new Error('Expected statement timeout');
    });
    const reads = vi.spyOn(service, 'readPage');
    const probe = captureDatabaseOperations();
    const response = observeResponse(() => undefined);
    const request = withDeadlineReads('paired', () =>
      api(app, 'owner').get('/dashboard-overview')).then(
      (result) => result,
      (error: unknown) => error,
    );
    try {
      const serverResponse = await response;
      await entered.promise;
      await vi.waitFor(async () => {
        const active = await admin`
          SELECT pid FROM pg_stat_activity
          WHERE pid = ${initial.pid} AND usename = 'gymtrack_runtime'
            AND state = 'active' AND wait_event = 'PgSleep'
            AND query LIKE '%paired-disconnect-probe%'`;
        expect(active).toHaveLength(1);
      });
      serverResponse.destroy();
      expect(await request).toMatchObject({ code: 'ECONNRESET' });
      await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce(), { timeout: 5_000 });
      expect(timedOut).toHaveBeenCalledOnce();
      expectDatabaseCode(timedOut.mock.calls[0]![0], '57014');
      await vi.waitFor(() => expectStreamListenersRemoved(serverResponse), { timeout: 2_000 });
      await vi.waitFor(async () => {
        expect(await runtimeState()).toEqual(initial);
      });
      expect(pair).toHaveBeenCalledOnce();
      expect(reads).not.toHaveBeenCalled();
      expect(probe.operations.filter((operation) => operation.name === 'dashboard_deadlines_pair')).toHaveLength(1);
      expect(probe.names()).not.toContain('dashboard_upcoming');
      expect(probe.names()).not.toContain('dashboard_expired');
    } finally {
      probe.restore();
      reads.mockRestore();
      pair.mockRestore();
    }
    await expectHealthyNextRequest(initial);
  });

  it('keeps paired deadline previews isolated between the Owner and a foreign tenant', async () => {
    const owner = await withDeadlineReads('paired', () =>
      api(app, 'owner').get('/dashboard-overview').expect(200));
    const foreign = await withDeadlineReads('paired', () =>
      api(app, 'foreign', rif).get('/dashboard-overview').expect(200));
    const ownerSections = overviewSections(owner.text);
    const foreignSections = overviewSections(foreign.text);
    const ownerMembershipIds = new Set([
      membershipExpiredPaid,
      membershipSuperseded,
      membershipRecordedExpired,
      membershipActive,
      membershipOverdue,
      membershipExpiredSiteTwo,
      membershipSuccessor,
      membershipLedgerOne,
      membershipLedgerTwo,
      membershipLedgerTokyo,
    ]);
    for (const view of ['upcoming', 'expired'] as const) {
      const ownerPage = (await api(app, 'owner')
        .get(`/membership-deadlines?view=${view}&limit=6`).expect(200)).body;
      const foreignPage = (await api(app, 'foreign', rif)
        .get(`/membership-deadlines?view=${view}&limit=6`).expect(200)).body;
      expect(ownerSections[view]).toEqual(ownerPage);
      expect(foreignSections[view]).toEqual(foreignPage);
      expect(foreignPage.items.every((item: { membershipId: string }) => !ownerMembershipIds.has(item.membershipId))).toBe(true);
      expect(foreignPage.items.every((item: { site: string }) => item.site === 'Rif Only')).toBe(true);
    }
    expect(foreignSections.summary).toEqual(
      (await api(app, 'foreign', rif).get('/payments/summary').expect(200)).body,
    );
    expect(foreignSections.summary).toMatchObject({ today: { count: 0 }, sites: [] });
    expect(Object.keys(foreignSections)).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
  });

  it.each(['manager', 'deadlines', 'collectOnly'])(
    'returns no revenue and skips the financial query for %s',
    async (principal) => {
      const cash = vi.spyOn(app.get(FinancialReadService), 'readDashboardCashSummary');
      const deadlines = vi.spyOn(app.get(MembershipDeadlinesService), 'readPage');
      try {
        const overview = await api(app, principal).get('/dashboard-overview').expect(200);
        const sections = overviewSections(overview.text);
        expect(sections.summary).toBeUndefined();
        expect(cash).not.toHaveBeenCalled();
        if (principal === 'collectOnly') {
          expect(sections.upcoming).toBeUndefined();
          expect(sections.expired).toBeUndefined();
          expect(deadlines).not.toHaveBeenCalled();
        } else {
          expect(sections.upcoming).toMatchObject({ items: expect.any(Array), hasMore: expect.any(Boolean) });
          expect(sections.expired).toMatchObject({ items: expect.any(Array), hasMore: expect.any(Boolean) });
          expect(deadlines).toHaveBeenCalledTimes(2);
        }
      } finally {
        cash.mockRestore();
        deadlines.mockRestore();
      }
    },
  );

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
    const summary = vi.spyOn(app.get(FinancialReadService), 'readDashboardCashSummary').mockImplementationOnce(async (tx) => {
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
    const summary = vi.spyOn(financial, 'readDashboardCashSummary').mockImplementationOnce(async (tx, scope, beforeRows) => {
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
      });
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
        for (const view of ['upcoming', 'expired'] as const) {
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

  it.each(['sequential', 'paired'] as const)('denies a foreign organization before entering any section', async (strategy) => {
    const probe = captureDatabaseOperations();
    try {
      await withDeadlineReads(strategy, () =>
        api(app, 'foreign', atlas).get('/dashboard-overview').expect(403).expect(forbiddenBody));
      expect(probe.names()).not.toContain('dashboard_deadlines_pair');
      expect(probe.names()).not.toContain('dashboard_upcoming');
      expect(probe.names()).not.toContain('dashboard_expired');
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
    expect(response.body).toEqual(expectedSummary(fixturePayments, boundaries, emailOfForOwner));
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

  it('scopes a summary-granted custom role to its assigned collected sites', async () => {
    const response = await api(app, 'summary').get('/payments/summary').expect(200);
    const scoped = fixturePayments.filter((payment) => payment.siteId === atlasOne);
    expect(response.body).toEqual(expectedSummary(scoped, boundaries, () => null));
    for (const site of response.body.sites) {
      expect(site.siteId).toBe(atlasOne);
    }
  });

  it('denies a legacy Manager with 403 instead of zeroed totals', async () => {
    await api(app, 'manager').get('/payments/summary').expect(403).expect(forbiddenBody);
  });

  it('denies a payments.collect-only custom role with 403', async () => {
    await api(app, 'collectOnly').get('/payments/summary').expect(403).expect(forbiddenBody);
  });

  it('denies a custom role whose stored grant the rollout has not activated', async () => {
    await api(disabledApp, 'summary').get('/payments/summary').expect(403).expect(forbiddenBody);
  });

  it('denies a foreign organization header', async () => {
    await api(app, 'foreign', atlas).get('/payments/summary').expect(403).expect(forbiddenBody);
    await api(app, 'owner', rif).get('/payments/summary').expect(403).expect(forbiddenBody);
  });

  it('denies a revoked staff member', async () => {
    await api(app, 'revoked').get('/payments/summary').expect(403).expect(forbiddenBody);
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
    await api(app, 'owner')
      .get('/payments?receivedFrom=2026-01-10&receivedTo=2026-01-01')
      .expect(400);
    await api(app, 'owner').get('/payments?receivedFrom=not-a-date').expect(400);
    await api(app, 'owner').get('/payments?recordedByAuthUserId=not-a-uuid').expect(400);
    await api(app, 'owner').get('/membership-periods?receivedFrom=2026-01-01').expect(400);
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
      await api(app, 'owner').get('/membership-deadlines').expect(200).expect('Cache-Control', 'private, no-store');
      await api(app, 'owner').get('/membership-deadlines/export').expect(200);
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
    try { await api(app, 'owner').get('/membership-deadlines').expect(403); }
    finally {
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
      phone: '+212610000003',
      planId: planDeadlines,
      plan: 'Deadlines Monthly',
      paymentState: 'paid',
      name: 'Expired Paid',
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
    await api(app, 'deadlinesMinimal')
      .get('/membership-deadlines?view=overdue')
      .expect(403)
      .expect(forbiddenBody);
    await api(partialApp, 'deadlinesPartial')
      .get('/membership-deadlines?view=overdue')
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'collectDeadlines')
      .get('/membership-deadlines?view=overdue')
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'deadlines')
      .get('/membership-deadlines?view=overdue')
      .expect(200);
  });

  it('denies an unassigned site, a foreign organization and a revoked member', async () => {
    await api(app, 'deadlines')
      .get(`/membership-deadlines?view=expired&siteId=${atlasTwo}`)
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'manager')
      .get(`/membership-deadlines?view=expired&siteId=${atlasTwo}`)
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'foreign', atlas)
      .get('/membership-deadlines?view=expired')
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'owner', rif)
      .get('/membership-deadlines?view=expired')
      .expect(403)
      .expect(forbiddenBody);
    await api(app, 'revoked')
      .get('/membership-deadlines?view=expired')
      .expect(403)
      .expect(forbiddenBody);
  });

  it('denies a custom role without the members.read co-grant and unactivated grants', async () => {
    await api(app, 'membershipsOnly')
      .get('/membership-deadlines?view=expired')
      .expect(403)
      .expect(forbiddenBody);
    await api(disabledApp, 'deadlines')
      .get('/membership-deadlines?view=expired')
      .expect(403)
      .expect(forbiddenBody);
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
      siteId: incidentSiteCasablancaId,
      collectedSiteId: incidentSiteTokyoId,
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
