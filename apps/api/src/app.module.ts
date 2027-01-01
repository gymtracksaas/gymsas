import { OwnerOnboardingModule } from './owner-onboarding/owner-onboarding.module.js';
import { ProfilePhotosModule } from './profile-photos/profile-photos.module.js';
import { MemberAutoArchiveModule } from './member-auto-archive/member-auto-archive.module.js';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { observeImports } from './observe.js';
import { validateRuntimeConfig } from './runtime-config.js';
import { DatabaseModule } from './database/database.module.js';
import { AuthModule } from './auth/auth.module.js';
import { MeModule } from './me/me.module.js';
import { AdminProvisioningModule } from './admin-provisioning/admin-provisioning.module.js';
import { AdminLifecycleModule } from './admin-lifecycle/admin-lifecycle.module.js';
import { OwnerInvitationsModule } from './owner-invitations/owner-invitations.module.js';
import { MembersModule } from './members/members.module.js';
import { MemberImportsModule } from './member-imports/member-imports.module.js';
import { AnnouncementsModule } from './announcements/announcements.module.js';
import { GymSubscriptionsModule } from './gym-subscriptions/gym-subscriptions.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { MembershipPlansModule } from './membership-plans/membership-plans.module.js';
import { MembershipDeadlinesModule } from './membership-deadlines/membership-deadlines.module.js';
import { MembershipsModule } from './memberships/memberships.module.js';
import { DashboardOverviewModule } from './dashboard-overview/dashboard-overview.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { GymDetailsModule } from './gym-details/gym-details.module.js';
import { MonthlyReportModule } from './monthly-report/monthly-report.module.js';
import { SetupChecklistModule } from './setup-checklist/setup-checklist.module.js';
import { GymExportModule } from './gym-export/gym-export.module.js';
import { GymHistoryModule } from './gym-history/gym-history.module.js';
import { MessageTextsModule } from './message-texts/message-texts.module.js';
import { OffersModule } from './offers/offers.module.js';
import { StaffScheduleModule } from './staff-schedule/staff-schedule.module.js';
import { FeesModule } from './fees/fees.module.js';
import { ClosuresModule } from './closures/closures.module.js';
import { SitesModule } from './sites/sites.module.js';
import { StaffModule } from './staff/staff.module.js';
import { StaffRolesModule } from './staff-roles/staff-roles.module.js';
import { DemoRequestsModule } from './demo-requests/demo-requests.module.js';
import { PasswordRecoveryModule } from './password-recovery/password-recovery.module.js';
import { AdminApplicationsModule } from './admin-applications/admin-applications.module.js';
import { AdminApprovalModule } from './admin-approval/admin-approval.module.js';
import { CredentialsModule } from './credentials/credentials.module.js';
import { DemoRequestScopedExceptionFilter } from './demo-requests/demo-requests.global-filter.js';
@Module({
  imports: [
    ...observeImports,
    ConfigModule.forRoot({ isGlobal: true, validate: validateRuntimeConfig }),
    DatabaseModule,
    AuthModule,
    MeModule,
    AdminProvisioningModule,
    AdminLifecycleModule,
    OwnerInvitationsModule,
    MembersModule,
    MemberImportsModule,
    AnnouncementsModule,
    GymSubscriptionsModule,
    NotificationsModule,
    MembershipPlansModule,
    MembershipsModule,
    MembershipDeadlinesModule,
    PaymentsModule,
    DashboardOverviewModule,
    StaffModule,
    SitesModule,
    GymDetailsModule,
    MonthlyReportModule,
    SetupChecklistModule,
    GymExportModule,
    GymHistoryModule,
    MessageTextsModule,
    OffersModule,
    FeesModule,
    StaffScheduleModule,
    ClosuresModule,
    StaffRolesModule,
    DemoRequestsModule,
    PasswordRecoveryModule,
    AdminApplicationsModule,
    AdminApprovalModule,
    CredentialsModule,
    OwnerOnboardingModule,
    ProfilePhotosModule,
    MemberAutoArchiveModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_FILTER, useClass: DemoRequestScopedExceptionFilter },
  ],
})
export class AppModule {}
