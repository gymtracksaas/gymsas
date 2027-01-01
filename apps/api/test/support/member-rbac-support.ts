import { StaffScheduleController } from '../../src/staff-schedule/staff-schedule.controller.js';
import { StaffScheduleService } from '../../src/staff-schedule/staff-schedule.service.js';
import { MemberAnswersController } from '../../src/members/member-answers.controller.js';
import { MemberAnswersService } from '../../src/members/member-answers.service.js';
import { ReceiptSearchController } from '../../src/payments/receipt-search.controller.js';
import { ReceiptSearchService } from '../../src/payments/receipt-search.js';
import { FeesController } from '../../src/fees/fees.controller.js';
import { FeesService } from '../../src/fees/fees.service.js';
import { CredentialGateService } from '../../src/auth/credential-gate.service.js';
/**
 * Shared setup for the custom-role acceptance suites.
 *
 * The Member read canary (GYM-81), the Member action suite (GYM-90) and the
 * Membership action suite (GYM-92) prove the same rollout behaviour on
 * different routes, so the request client, the error contract they assert and
 * the application they exercise live here once.
 */
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import { SupabaseJwtGuard } from '../../src/auth/supabase-jwt.guard.js';
import { DashboardOverviewController } from '../../src/dashboard-overview/dashboard-overview.controller.js';
import { DashboardOverviewService } from '../../src/dashboard-overview/dashboard-overview.service.js';
import { SupabaseJwtService } from '../../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../../src/database/database.service.js';
import { realCredentialGateProvider } from './credential-gate-test-double.js';
import { MembersController } from '../../src/members/members.controller.js';
import { MembersReadService } from '../../src/members/members-read.service.js';
import { MembersWriteService } from '../../src/members/members-write.service.js';
import { RegisterAndCollectService } from '../../src/members/register-and-collect.service.js';
import { MembershipDeadlinesController } from '../../src/membership-deadlines/membership-deadlines.controller.js';
import { MembershipDeadlinesService } from '../../src/membership-deadlines/membership-deadlines.service.js';
import { RenewalService } from '../../src/membership-deadlines/renewal.service.js';
import { MessageTextsController } from '../../src/message-texts/message-texts.controller.js';
import { MessageTextsService } from '../../src/message-texts/message-texts.service.js';
import { OffersController } from '../../src/offers/offers.controller.js';
import { OffersService } from '../../src/offers/offers.service.js';
import { MembershipPlansController } from '../../src/membership-plans/membership-plans.controller.js';
import { MembershipPlansReadService } from '../../src/membership-plans/membership-plans-read.service.js';
import { MembershipPlansWriteService } from '../../src/membership-plans/membership-plans-write.service.js';
import { MembershipsController } from '../../src/memberships/memberships.controller.js';
import { MembershipsReadService } from '../../src/memberships/memberships-read.service.js';
import { MembershipsWriteService } from '../../src/memberships/memberships-write.service.js';
import { MembershipPaymentService } from '../../src/memberships/membership-payment.service.js';
import { CoverageBatchService } from '../../src/memberships/coverage-batch.service.js';
import { MeController } from '../../src/me/me.controller.js';
import { MeService } from '../../src/me/me.service.js';
import { PlatformAdminService } from '../../src/platform-admin/platform-admin.service.js';
import { StaffController } from '../../src/staff/staff.controller.js';
import { StaffReadService } from '../../src/staff/staff-read.service.js';
import { StaffWriteService } from '../../src/staff/staff-write.service.js';
import { FinancialReadService } from '../../src/payments/financial-read.service.js';
import { FinancialWriteService } from '../../src/payments/financial-write.service.js';
import { MembershipPeriodsController, PaymentsController } from '../../src/payments/financial.controller.js';
import { CashSessionController } from '../../src/payments/cash-session.controller.js';
import { CashSessionService } from '../../src/payments/cash-session.service.js';
import { CashCommandController } from '../../src/payments/cash-command.controller.js';
import { CashCommandService } from '../../src/payments/cash-command.service.js';
import { ClosuresController } from '../../src/closures/closures.controller.js';
import { ClosuresService } from '../../src/closures/closures.service.js';
import { MemberAutoArchiveService } from '../../src/member-auto-archive/member-auto-archive.service.js';

import { customerFixture } from './customer-postgres-harness.js';

const { atlas } = customerFixture;

/** A 403 denial body, identical for every denied action. */
export const forbiddenBody = {
  statusCode: 403,
  error: 'Forbidden',
  code: 'FORBIDDEN',
  message: 'Access denied',
};

/** A 404 body, used where an authorized caller must not learn of the row. */
export const notFoundBody = {
  statusCode: 404,
  error: 'Not Found',
  code: 'NOT_FOUND',
  message: 'Resource not found',
};

/** A 409 body, used where the organization is not active for writes. */
export const inactiveBody = {
  statusCode: 409,
  error: 'Conflict',
  code: 'ORGANIZATION_NOT_ACTIVE',
  message: 'Organization is not active',
};

/**
 * A request client bound to one synthetic token and organization.
 *
 * The token is the synthetic subject the test server resolves; the
 * organization header is only ever the caller's own organization, because the
 * server binds it to the live membership.
 */
export const memberApi = (
  target: INestApplication,
  token: string,
  organizationId: string = atlas,
) => ({
  get: (path: string) =>
    request(target.getHttpServer())
      .get(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
  post: (path: string) =>
    request(target.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
  patch: (path: string) =>
    request(target.getHttpServer())
      .patch(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
  put: (path: string) =>
    request(target.getHttpServer())
      .put(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
  delete: (path: string) =>
    request(target.getHttpServer())
      .delete(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
});

/**
 * Build the application the custom-role suites exercise.
 *
 * Every business route is registered, including the ones a given suite does
 * not assert, so an unmigrated route is demonstrably denied rather than
 * absent.
 */
export async function buildRbacTestApp(options: {
  database: DatabaseService;
  rollout: RbacRolloutState;
  verifyJwt: (token: string) => Promise<{ id: string }>;
  config?: ConfigService;
}): Promise<INestApplication> {
  const { database, rollout, verifyJwt, config } = options;
  const module = await Test.createTestingModule({
    controllers: [
      ClosuresController,
      DashboardOverviewController,
      MembersController,
      StaffScheduleController,
      MemberAnswersController,
      MembershipDeadlinesController,
      MembershipPlansController,
      MembershipsController,
      MembershipPeriodsController,
      PaymentsController,
      CashCommandController,
      CashSessionController,
      MessageTextsController,
      OffersController,
      FeesController, ReceiptSearchController,
      StaffController,
      MeController,
    ],
    providers: [
      SupabaseJwtGuard,
      DashboardOverviewService,
      PlatformAdminService,
      { provide: DatabaseService, useValue: database },
      realCredentialGateProvider(database),
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: RbacRolloutState, useValue: rollout },
      { provide: ClosuresService, useValue: new ClosuresService(database, new CredentialGateService(database), rollout, config) },
      { provide: StaffScheduleService, useValue: new StaffScheduleService(new CredentialGateService(database),rollout) },
      { provide: MemberAnswersService, useValue: new MemberAnswersService(new CredentialGateService(database),rollout) },
      { provide: MembersReadService, useValue: new MembersReadService(database, rollout, new CredentialGateService(database), config) },
      { provide: MembersWriteService, useValue: new MembersWriteService(database, rollout, config) },
      { provide: RegisterAndCollectService, useValue: new RegisterAndCollectService(database, rollout) },
      { provide: MemberAutoArchiveService, useValue: new MemberAutoArchiveService(database, config) },
      { provide: MembershipDeadlinesService, useValue: new MembershipDeadlinesService(database, rollout) },
      { provide: MessageTextsService, useValue: new MessageTextsService(database, new CredentialGateService(database), rollout) },
      { provide: ReceiptSearchService, useValue: new ReceiptSearchService(database, rollout) },
      { provide: FeesService, useValue: new FeesService(database, rollout) },
      { provide: OffersService, useValue: new OffersService(database, new CredentialGateService(database), rollout) },
      { provide: RenewalService, useValue: new RenewalService(database, rollout) },
      { provide: MembershipPlansReadService, useValue: new MembershipPlansReadService(database, rollout) },
      { provide: MembershipPlansWriteService, useValue: new MembershipPlansWriteService(database) },
      { provide: MembershipsReadService, useValue: new MembershipsReadService(database, rollout) },
      { provide: MembershipsWriteService, useValue: new MembershipsWriteService(database, rollout, config) },
      { provide: MembershipPaymentService, useValue: new MembershipPaymentService(database, rollout, config) },
      { provide: CoverageBatchService, useValue: new CoverageBatchService(database, rollout, config) },
      { provide: FinancialReadService, useValue: new FinancialReadService(database, rollout) },
      { provide: FinancialWriteService, useValue: new FinancialWriteService(database, rollout) },
      { provide: CashSessionService, useValue: new CashSessionService(database, rollout) },
      { provide: CashCommandService, useValue: new CashCommandService(database, new ConfigService({}), rollout) },
      { provide: StaffReadService, useValue: new StaffReadService(database) },
      { provide: StaffWriteService, useValue: new StaffWriteService(database) },
      { provide: MeService, useValue: new MeService(new CredentialGateService(database), rollout) },
    ],
  }).compile();
  const target = module.createNestApplication();
  await target.init();
  return target;
}
