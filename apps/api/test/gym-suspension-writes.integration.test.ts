import { StaffScheduleModule } from '../src/staff-schedule/staff-schedule.module.js';
import { type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdminLifecycleModule } from '../src/admin-lifecycle/admin-lifecycle.module.js';
import { AdminProvisioningModule } from '../src/admin-provisioning/admin-provisioning.module.js';
import { AnnouncementsModule } from '../src/announcements/announcements.module.js';
import { AuthModule } from '../src/auth/auth.module.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { AuthorizationModule } from '../src/authorization/authorization.module.js';
import { ClosuresModule } from '../src/closures/closures.module.js';
import { DashboardOverviewModule } from '../src/dashboard-overview/dashboard-overview.module.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { GymDetailsModule } from '../src/gym-details/gym-details.module.js';
import { GymExportModule } from '../src/gym-export/gym-export.module.js';
import { GymHistoryModule } from '../src/gym-history/gym-history.module.js';
import { GymSubscriptionsModule } from '../src/gym-subscriptions/gym-subscriptions.module.js';
import { MeModule } from '../src/me/me.module.js';
import { MemberAutoArchiveModule } from '../src/member-auto-archive/member-auto-archive.module.js';
import { MemberImportsModule } from '../src/member-imports/member-imports.module.js';
import { MembersModule } from '../src/members/members.module.js';
import { MembershipDeadlinesModule } from '../src/membership-deadlines/membership-deadlines.module.js';
import { MembershipPlansModule } from '../src/membership-plans/membership-plans.module.js';
import { MembershipsModule } from '../src/memberships/memberships.module.js';
import { MessageTextsModule } from '../src/message-texts/message-texts.module.js';
import { OffersModule } from '../src/offers/offers.module.js';
import { NotificationsModule } from '../src/notifications/notifications.module.js';
import { FeesModule } from '../src/fees/fees.module.js';
import { PaymentsModule } from '../src/payments/payments.module.js';
import { PlatformAdminModule } from '../src/platform-admin/platform-admin.module.js';
import { ProfilePhotosModule } from '../src/profile-photos/profile-photos.module.js';
import { SetupChecklistModule } from '../src/setup-checklist/setup-checklist.module.js';
import { SitesModule } from '../src/sites/sites.module.js';
import { StaffRolesModule } from '../src/staff-roles/staff-roles.module.js';
import { StaffModule } from '../src/staff/staff.module.js';
import { startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { writesGatedInTransaction } from './support/gated-write-routes.js';

type Admin = CustomerPostgresHarness['admin'];
type RouteCase = {
  method: 'get' | 'post' | 'patch' | 'put' | 'delete';
  path: string;
  body?: Record<string, unknown> | string;
  expected: 'refused' | 'allowed' | 'own-account';
  ownerStatus?: 403;
  proof?: string;
};

const PASSWORD = 'une bonne phrase de passe';
const BUSINESS_TABLES = [
  'announcement_people',
  'announcement_reads',
  'announcement_roles',
  'announcement_sites',
  'announcements',
  'cash_movements',
  'cash_handover_events', 'cash_sessions', 'cash_session_movements', 'cash_session_openings', 'cash_session_adjustments', 'cash_return_authorizations',
  'customers',
  'dashboard_cash_collectors',
  'dashboard_cash_daily',
  'dashboard_cash_site_state',
  'gym_subscriptions',
  'member_archive_events',
  'member_answers',
  'member_import_drafts',
  'member_import_rows',
  'member_insurance_periods',
  'member_fee_payments',
  'member_reminders',
  'member_site_moves',
  'membership_periods',
  'membership_plans',
  'memberships',
  'offer_plans',
  'offers',
  'organization_schedule_settings',
  'staff_schedule_shifts',
  'staff_schedule_exceptions',
  'staff_schedule_requests',
  'organization_cash_settings',
  'organization_insurance_settings',
  'organization_fees',
  'organization_message_texts',
  'organization_setup_checklists',
  'organizations',
  'payment_lines',
  'payment_receipts',
  'payment_replacements',
  'payment_reversals',
  'payments',
  'period_settlements',
  'site_assignments',
  'site_closure_extension_days',
  'site_closure_extension_periods',
  'site_closure_extensions',
  'site_closures',
  'sites',
  'staff_memberships',
  'staff_notifications',
  'staff_role_permissions',
  'staff_roles',
] as const;

const CASHIER_PERMISSIONS = [
  'closures.manage',
  'members.archive',
  'members.create',
  'members.move',
  'members.read',
  'members.update',
  'memberships.create',
  'memberships.read',
  'memberships.update',
  'payments.collect',
  'payments.read',
  'payments.summary.read',
  'periods.generate',
  'periods.read',
  'plans.read',
] as const;

const gym = {
  org: randomUUID(),
  owner: randomUUID(),
  manager: randomUUID(),
  cashier: randomUUID(),
  limited: randomUUID(),
  site: randomUUID(),
  secondSite: randomUUID(),
  cashierRole: randomUUID(),
  limitedRole: randomUUID(),
  ownerMembership: randomUUID(),
  managerMembership: randomUUID(),
  cashierMembership: randomUUID(),
  limitedMembership: randomUUID(),
  confirmedDraft: randomUUID(),
};

const passwordChecks = vi.fn<typeof fetch>(async (_url, init) => {
  const { email, password } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
    email: string;
    password: string;
  };
  return password === PASSWORD
    ? Response.json({ user: { id: email.replace('@example.test', '') } })
    : Response.json({ error_code: 'invalid_credentials' }, { status: 400 });
});

const routes: Record<string, RouteCase> = ((): Record<string, RouteCase> => {
  const memberId = randomUUID();
  const otherMemberId = randomUUID();
  const planId = randomUUID();
  const offerId = randomUUID();
  const membershipId = randomUUID();
  const periodId = randomUUID();
  const paymentId = randomUUID();
  const closureId = randomUUID();
  const announcementId = randomUUID();
  const notificationId = randomUUID();
  const draftId = randomUUID();
  const staffMembershipId = randomUUID();
  const roleId = randomUUID();
  const operationId = randomUUID();
  const until = new Date(Date.now() + 60_000).toISOString();
  return {
    'StaffScheduleController.configure': {
      method: 'post',
      path: '/staff-schedule/settings',
      body: { enabled: true },
      expected: 'refused',
    },
    'StaffScheduleController.create': {
      method: 'post',
      path: '/staff-schedule/shifts',
      body: {
        siteId: gym.site,
        staffId: staffMembershipId,
        id: randomUUID(),
        day: '2027-01-04',
        start: '08:00',
        end: '16:00',
        weekly: true,
      },
      expected: 'refused',
    },
    'StaffScheduleController.change': {
      method: 'post',
      path: '/staff-schedule/shifts/change',
      body: {
        siteId: gym.site,
        seriesId: randomUUID(),
        day: '2027-01-04',
        start: '08:00',
        end: '16:00',
        future: false,
        remove: false,
      },
      expected: 'refused',
    },
    'StaffScheduleController.propose': {method:'post',path:'/staff-schedule/requests',body:{id:operationId,kind:'replacement',siteId:gym.site,seriesId:randomUUID(),day:'2090-01-02',recipientId:staffMembershipId,start:'10:00',end:'12:00'},expected:'refused'},
    'StaffScheduleController.respond': {method:'post',path:'/staff-schedule/requests/respond',body:{id:operationId,action:'accept'},expected:'refused'},
    'StaffScheduleController.copy': {
      method: 'post',
      path: '/staff-schedule/copy',
      body: { siteId: gym.site, week: '2027-01-04' },
      expected: 'refused',
    },
    'MemberAnswersController.save': {
      method: 'post',
      path: `/member-answers/${memberId}`,
      body: { id: randomUUID(), answer: 'will_pay' },
      expected: 'refused',
    },
    'MemberAnswersController.resolve': {
      method: 'post',
      path: `/member-answers/${memberId}/${randomUUID()}/resolve`,
      body: { archive: true },
      expected: 'refused',
    },
    'AnnouncementManagementController.publish': {
      method: 'post',
      path: '/announcements',
      body: { title: 'Annonce', body: 'Message', priority: 'normal', audience: { kind: 'everyone' } },
      expected: 'refused',
    },
    'AnnouncementManagementController.withdraw': {
      method: 'post',
      path: `/announcements/${announcementId}/withdraw`,
      body: { confirm: true },
      expected: 'refused',
    },
    'AnnouncementsController.markRead': {
      method: 'post',
      path: `/announcements/${announcementId}/read`,
      body: { read: true },
      expected: 'refused',
    },
    'CashCommandController.collect': {
      method: 'post',
      path: '/payments',
      body: { periodId, amountMinor: '25000' },
      expected: 'refused',
    },
    'CashCommandController.collectInsurance': {
      method: 'post',
      path: '/payments/insurance',
      body: { memberId, siteId: gym.site },
      expected: 'refused',
    },
    'CashCommandController.collectFees': { method: 'post', path: '/payments/fees', body: { memberId, siteId: gym.site, feeSelections: [] }, expected: 'refused' },
    'CashCommandController.configure': {
      method: 'post',
      path: '/payments/cash-code',
      body: { pin: '1234', password: PASSWORD },
      expected: 'refused',
    },
    'CashCommandController.correct': {
      method: 'post',
      path: `/payments/${paymentId}/reversals`,
      body: { reason: 'Erreur' },
      expected: 'refused',
    },
    'CashCommandController.giveBack': {
      method: 'post',
      path: `/payments/${paymentId}/returns`,
      body: { amountMinor: '25000', staffMembershipId, source: 'drawer' },
      expected: 'refused',
    },
    'CashSessionController.closingTime': {method:'post',path:`/cash-sessions/sites/${gym.site}/closing-time`,body:{closingTime:'01:00'},expected:'refused'},
    'CashSessionController.exceptional': {method:'post',path:`/cash-sessions/${operationId}/exceptional`,body:{action:'count',amountMinor:'0'},expected:'refused'},
    'CashSessionController.handover': {method:'post',path:`/cash-sessions/${operationId}/handover`,body:{requestId:operationId,round:1,action:'confirmed'},expected:'refused'},
    'CashSessionController.opening': {method:'post',path:`/cash-sessions/sites/${gym.site}/opening`,body:{amountMinor:'0'},expected:'refused'},
    'CashSessionController.count': {method:'post',path:`/cash-sessions/${operationId}/count`,body:{amountMinor:'0'},expected:'refused'},
    'CashSessionController.note': {method:'post',path:`/cash-sessions/${operationId}/note`,body:{note:'Test'},expected:'refused'},
    'CashSessionController.adjust': {method:'post',path:`/cash-sessions/${operationId}/adjustments`,body:{requestId:operationId,action:'added',giverId:staffMembershipId,amountMinor:'100',reason:'Test'},expected:'refused'},
    'CashSessionController.authorizeReturn': {method:'post',path:'/cash-sessions/returns/authorize',body:{requestId:operationId,paymentId,staffMembershipId,siteId:gym.site,amountMinor:'25000'},expected:'refused'},
    'CashSessionController.confirmReturn': {method:'post',path:`/cash-sessions/returns/${operationId}/confirm`,body:{},expected:'refused'},
    'CashSessionController.revokeReturn': {method:'post',path:`/cash-sessions/returns/${operationId}/revoke`,body:{},expected:'refused'},
    'CashCommandController.replace': {
      method: 'post',
      path: `/payments/${paymentId}/replacements`,
      body: { planId, startDate: '2026-12-01', endDate: '2026-12-31', price: '250.00', heldMinor: '25000' },
      expected: 'refused',
    },
    'CashCommandController.policy': {
      method: 'patch',
      path: '/payments/cash-pin-policy',
      body: { cashPinRequired: true },
      expected: 'refused',
    },
    'ClosuresController.create': {
      method: 'post',
      path: '/closures',
      body: { siteId: gym.site, startsOn: '2027-01-01', endsOn: '2027-01-02', reason: 'Travaux' },
      expected: 'refused',
    },
    'ClosuresController.extend': {
      method: 'post',
      path: `/closures/${closureId}/extend`,
      body: {},
      expected: 'refused',
    },
    'ClosuresController.undo': {
      method: 'post',
      path: `/closures/${closureId}/undo`,
      body: {},
      expected: 'refused',
    },
    'MembersController.archive': {
      method: 'post',
      path: `/members/${memberId}/archive`,
      body: { confirmsRunningMembership: false },
      expected: 'refused',
    },
    'MembersController.archiveBatch': {
      method: 'post',
      path: '/members/archive-batch',
      body: { memberIds: [memberId] },
      expected: 'refused',
    },
    'MembersController.bringBack': {
      method: 'post',
      path: `/members/${memberId}/return`,
      body: {},
      expected: 'refused',
    },
    'MembersController.keepMember': {
      method: 'post',
      path: `/members/${memberId}/auto-archive/keep`,
      body: {},
      expected: 'refused',
    },
    'MembersController.notifyLimitReached': {
      method: 'post',
      path: '/members/limit-alert',
      body: { siteId: gym.site },
      expected: 'refused',
    },
    'MembersController.create': {
      method: 'post',
      path: '/members',
      body: { siteId: gym.site, firstName: 'Test', lastName: 'Membre' },
      expected: 'refused',
    },
    'MembersController.moveSite': {
      method: 'post',
      path: `/members/${memberId}/site`,
      body: { fromSiteId: gym.site, toSiteId: gym.secondSite, reason: 'Raison' },
      expected: 'refused',
    },
    'MembersController.patch': {
      method: 'patch',
      path: `/members/${memberId}`,
      body: { firstName: 'Test' },
      expected: 'refused',
    },
    'MembersController.register': {
      method: 'post',
      path: '/members/register-and-collect',
      body: { siteId: gym.site, planId, firstName: 'Test', lastName: 'Membre' },
      expected: 'refused',
    },
    'MemberImportsController.cancelDraft': {
      method: 'post',
      path: `/member-imports/drafts/${draftId}/cancel`,
      expected: 'refused',
    },
    'MemberImportsController.confirmImport': {
      method: 'post',
      path: `/member-imports/drafts/${draftId}/import`,
      expected: 'refused',
    },
    'MemberImportsController.continueImport': {
      method: 'post',
      path: `/member-imports/drafts/${draftId}/continue`,
      expected: 'refused',
    },
    'MemberImportsController.createDraft': {
      method: 'post',
      path: `/member-imports/drafts?siteId=${gym.site}`,
      body: 'Nom complet,Téléphone\nMembre,+212600000099\n',
      expected: 'refused',
    },
    'MemberImportsController.getImportResult': {
      method: 'get',
      path: `/member-imports/drafts/${draftId}/result`,
      expected: 'refused',
    },
    'MemberImportsController.getImportUndoPreview': {
      method: 'get',
      path: `/member-imports/drafts/${gym.confirmedDraft}/undo-preview?group=kept&after=0`,
      expected: 'refused',
    },
    'MemberImportsController.patchRow': {
      method: 'patch',
      path: `/member-imports/drafts/${draftId}/rows/2`,
      body: { phone: '+212600000099' },
      expected: 'refused',
    },
    'MemberImportsController.saveDraft': {
      method: 'post',
      path: `/member-imports/drafts/${draftId}/save`,
      expected: 'refused',
    },
    'MemberImportsController.undoImport': {
      method: 'post',
      path: `/member-imports/drafts/${draftId}/undo`,
      expected: 'refused',
    },
    'MemberImportsController.updateSelection': {
      method: 'patch',
      path: `/member-imports/drafts/${draftId}/selection`,
      body: { selectedRowNumbers: [2] },
      expected: 'refused',
    },
    'MembershipDeadlinesController.confirmReminder': {
      method: 'post',
      path: `/membership-deadlines/${membershipId}/reminders`,
      body: { kind: 'expiring', language: 'fr', periodId: null },
      expected: 'refused',
    },
    'MembershipDeadlinesController.renew': {
      method: 'post',
      path: `/membership-deadlines/${membershipId}/renewal`,
      body: {
        planId,
        startDate: '2027-01-01',
        endDate: '2027-01-31',
        price: '250.00',
        collectCash: false,
      },
      expected: 'refused',
    },
    'MembershipPeriodsController.create': {
      method: 'post',
      path: '/membership-periods',
      body: { membershipId, periodIndex: 0 },
      expected: 'refused',
    },
    'MembershipPlansController.create': {
      method: 'post',
      path: '/membership-plans',
      body: { name: 'Formule', durationMonths: 1, price: '250.00' },
      expected: 'refused',
    },
    'MembershipPlansController.patch': {
      method: 'patch',
      path: `/membership-plans/${planId}`,
      body: { name: 'Formule' },
      expected: 'refused',
    },
    'MembershipsController.assignCoverageBatch': {
      method: 'post',
      path: '/memberships/coverage-batch',
      body: { planId, endDate: '2027-04-30', memberIds: [memberId] },
      expected: 'refused',
    },
    'MembershipsController.cancelUnpaid': {
      method: 'post',
      path: `/memberships/${membershipId}/cancel-unpaid`,
      body: { reason: 'Erreur' },
      expected: 'refused',
    },
    'MembershipsController.correctImport': {
      method: 'post',
      path: `/memberships/${membershipId}/correct-import`,
      body: { expectedEndDate: '2027-01-31', endDate: '2027-02-28', reason: 'Erreur' },
      expected: 'refused',
    },
    'MembershipsController.create': {
      method: 'post',
      path: '/memberships',
      body: {
        siteId: gym.site,
        memberId,
        planId,
        startDate: '2027-01-01',
        endDate: '2027-01-31',
      },
      expected: 'refused',
    },
    'MembershipsController.patch': {
      method: 'patch',
      path: `/memberships/${membershipId}`,
      body: { status: 'active' },
      expected: 'refused',
    },
    'MembershipsController.record': {
      method: 'post',
      path: '/memberships/record',
      body: {
        memberId,
        siteId: gym.site,
        planId,
        startDate: '2027-01-01',
        endDate: '2027-01-31',
        price: '250.00',
        payment: 'later',
      },
      expected: 'refused',
    },
    'MembershipsController.settle': {
      method: 'post',
      path: `/memberships/${membershipId}/settlement`,
      body: { price: '250.00', payment: 'later' },
      expected: 'refused',
    },
    'MessageTextsController.restore': {
      method: 'delete',
      path: '/message-texts/welcome/fr',
      expected: 'refused',
    },
    'MessageTextsController.save': {
      method: 'put',
      path: '/message-texts/welcome/fr',
      body: { body: 'Bonjour', closing: null },
      expected: 'refused',
    },
    'NotificationsController.markAllRead': {
      method: 'post',
      path: '/notifications/read-all',
      body: { until },
      expected: 'allowed',
      proof: 'notifications.integration.test.ts refuses to add an item outside the actor gym, and refuses direct changes; gym-suspension.integration.test.ts keeps a suspended owner and staff able to read and mark their notifications',
    },
    'NotificationsController.markRead': {
      method: 'post',
      path: `/notifications/${notificationId}/read`,
      body: { read: true },
      expected: 'allowed',
      proof: 'gym-suspension.integration.test.ts keeps a suspended owner and staff able to read and mark their notifications',
    },
    'OffersController.changeState': {
      method: 'put',
      path: `/offers/${offerId}/state`,
      body: { state: 'ended' },
      expected: 'refused',
    },
    'OffersController.create': {
      method: 'post',
      path: '/offers',
      body: { name: 'Rentrée', audience: 'all', reduction: 'percent', amount: null, percentOff: 20, startsOn: null, endsOn: null, planIds: [planId] },
      expected: 'refused',
    },
    'OffersController.remove': {
      method: 'delete',
      path: `/offers/${offerId}`,
      expected: 'refused',
    },
    'OffersController.update': {
      method: 'put',
      path: `/offers/${offerId}`,
      body: { name: 'Rentrée', audience: 'all', reduction: 'percent', amount: null, percentOff: 20, startsOn: null, endsOn: null, planIds: [planId] },
      expected: 'refused',
    },
    'SitesController.create': {
      method: 'post',
      path: '/sites',
      body: { name: 'Salle' },
      expected: 'refused',
    },
    'SitesController.edit': {
      method: 'patch',
      path: `/sites/${gym.site}`,
      body: { name: 'Salle' },
      expected: 'refused',
    },
    'StaffController.confirmAssignment': {
      method: 'post',
      path: `/staff/${staffMembershipId}/assignment-edits/confirm`,
      body: { intent: randomUUID() },
      expected: 'refused',
    },
    'StaffController.create': {
      method: 'post',
      path: '/staff',
      body: {
        displayName: 'Test',
        email: 'test@example.test',
        rolePreset: 'cashier',
        siteIds: [gym.site],
      },
      expected: 'refused',
    },
    'StaffController.deactivate': {
      method: 'post',
      path: `/staff/${staffMembershipId}/deactivate`,
      expected: 'refused',
    },
    'StaffController.previewAssignment': {
      method: 'post',
      path: `/staff/${staffMembershipId}/assignment-edits`,
      body: { customRoleId: gym.cashierRole, siteIds: [gym.site] },
      expected: 'refused',
    },
    'StaffController.reissueCredential': {
      method: 'post',
      path: `/staff/operations/${operationId}/credential/reissue`,
      expected: 'refused',
      ownerStatus: 403,
    },
    'StaffController.resetCashPin': {
      method: 'post',
      path: `/staff/${staffMembershipId}/cash-pin/reset`,
      expected: 'refused',
    },
    'StaffRolesController.confirmEdit': {
      method: 'post',
      path: `/staff-roles/${roleId}/permission-edits/confirm`,
      body: { intent: randomUUID() },
      expected: 'refused',
    },
    'StaffRolesController.create': {
      method: 'post',
      path: '/staff-roles',
      body: { name: 'Rôle', permissions: [] },
      expected: 'refused',
    },
    'StaffRolesController.previewEdit': {
      method: 'post',
      path: `/staff-roles/${roleId}/permission-edits`,
      body: { permissions: [] },
      expected: 'refused',
    },
    'ProfilePhotosController.writeMember': {
      method: 'put',
      path: `/profile-photos/members/${otherMemberId}`,
      expected: 'refused',
    },
    'ProfilePhotosController.removeMember': {
      method: 'delete',
      path: `/profile-photos/members/${otherMemberId}`,
      expected: 'refused',
    },
    'GymDetailsController.updateInsurance': {
      method: 'patch',
      path: '/gym-details/insurance',
      body: { enabled: true, kind: 'yearly', priceMinor: '10000', required: true },
      expected: 'refused',
    },
    'FeesController.create': {
      method: 'post', path: '/fees', body: { name: 'Carte', priceMinor: '2000', required: false, repeatable: true, active: true }, expected: 'refused',
    },
    'FeesController.update': {
      method: 'patch', path: `/fees/${operationId}`, body: { name: 'Carte', priceMinor: '2500', required: false, repeatable: true, active: true }, expected: 'refused',
    },
    'GymDetailsController.update': {
      method: 'patch',
      path: '/gym-details',
      body: { name: 'Atlas Gym' },
      expected: 'refused',
    },
    'GymExportController.create': {
      method: 'post',
      path: '/gym-export',
      body: { password: PASSWORD },
      expected: 'allowed',
      proof: 'gym-export.integration.test.ts still works for a suspended gym',
    },
    'MonthlyReportController.file': {
      method: 'post',
      path: '/monthly-report/file',
      body: { month: '2026-08', format: 'csv' },
      expected: 'allowed',
      proof: 'monthly-report.integration.test.ts still gives the files of a suspended gym',
    },
    'SetupChecklistController.update': {
      method: 'patch',
      path: '/setup-checklist',
      body: { action: 'hide' },
      expected: 'refused',
    },
    'ProfilePhotosController.writeOwn': {
      method: 'put',
      path: '/profile-photos/me',
      expected: 'own-account',
      proof: 'profile-photos.integration.test.ts stores one small WebP version and revalidates it without reading storage; lets an account without a gym manage only its own photo',
    },
    'ProfilePhotosController.removeOwn': {
      method: 'delete',
      path: '/profile-photos/me',
      expected: 'own-account',
      proof: 'profile-photos.integration.test.ts lets an account without a gym manage only its own photo',
    },
    'ProfilePhotosController.writeOrganization': {
      method: 'put',
      path: '/profile-photos/organization',
      expected: 'refused',
    },
    'ProfilePhotosController.removeOrganization': {
      method: 'delete',
      path: '/profile-photos/organization',
      expected: 'refused',
    },
    'SessionActivityController.renew': {
      method: 'post',
      path: '/session/activity',
      expected: 'own-account',
      proof: 'session-expiry.integration.test.ts extends idle time without moving the eight hour limit',
    },
  };
})();

async function seedSuspendedGym(admin: Admin): Promise<void> {
  await admin`INSERT INTO auth.users(id) VALUES
    (${gym.owner}), (${gym.manager}), (${gym.cashier}), (${gym.limited})`;
  await admin`INSERT INTO app.organizations(id, name, slug, status)
    VALUES (${gym.org}, 'Suspension Writes', ${`suspension-writes-${gym.org}`}, 'suspended')`;
  await admin`INSERT INTO app.sites(id, organization_id, name) VALUES
    (${gym.site}, ${gym.org}, 'Centre'), (${gym.secondSite}, ${gym.org}, 'Annexe')`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
    (${gym.cashierRole}, ${gym.org}, 'Caisse écrite', 1),
    (${gym.limitedRole}, ${gym.org}, 'Lecture seule', 1)`;
  for (const permission of CASHIER_PERMISSIONS) {
    await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES (${gym.cashierRole}, ${permission})`;
  }
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
    VALUES (${gym.limitedRole}, 'members.read')`;
  await admin`INSERT INTO app.staff_memberships(
      id, organization_id, auth_user_id, role, custom_role_id, display_name, contact_email
    ) VALUES
    (${gym.ownerMembership}, ${gym.org}, ${gym.owner}, 'owner', NULL, 'Propriétaire Test', 'owner@example.test'),
    (${gym.managerMembership}, ${gym.org}, ${gym.manager}, 'manager', NULL, 'Gérant Test', 'manager@example.test'),
    (${gym.cashierMembership}, ${gym.org}, ${gym.cashier}, NULL, ${gym.cashierRole}, 'Caisse Test', 'cashier@example.test'),
    (${gym.limitedMembership}, ${gym.org}, ${gym.limited}, NULL, ${gym.limitedRole}, 'Limité Test', 'limited@example.test')`;
  await admin`INSERT INTO app.site_assignments(organization_id, staff_membership_id, site_id) VALUES
    (${gym.org}, ${gym.managerMembership}, ${gym.site}),
    (${gym.org}, ${gym.cashierMembership}, ${gym.site}),
    (${gym.org}, ${gym.managerMembership}, ${gym.secondSite}),
    (${gym.org}, ${gym.cashierMembership}, ${gym.secondSite}),
    (${gym.org}, ${gym.limitedMembership}, ${gym.site})`;
  await admin`INSERT INTO app.member_import_drafts(
      id, organization_id, site_id, created_by_auth_user_id, status, total_rows, expires_at, confirmed_at
    ) VALUES (
      ${gym.confirmedDraft}, ${gym.org}, ${gym.site}, ${gym.owner}, 'imported', 1,
      now() + interval '1 day', now()
    )`;
}

async function businessRowCounts(admin: Admin): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of BUSINESS_TABLES) {
    const [row] = await admin<{ count: number }[]>`SELECT count(*)::int AS count FROM ${admin(`app.${table}`)}`;
    counts[table] = row?.count ?? 0;
  }
  return counts;
}

describe('suspended gym write routes', () => {
  let harness: CustomerPostgresHarness;
  let app: INestApplication;
  let admin: Admin;

  beforeAll(async () => {
    vi.stubGlobal('fetch', passwordChecks);
    harness = await startCustomerPostgres({ isolation: 'template' });
    admin = harness.admin;
    await seedSuspendedGym(admin);
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ({
            SUPABASE_URL: 'https://auth.example.test',
            SUPABASE_PUBLISHABLE_KEY: 'synthetic',
            SUPABASE_SECRET_KEY: 'sb_secret_synthetic',
            RBAC_CUSTOM_ROLE_ACTIONS: '*',
            AUTO_ARCHIVE_ENABLED: 'true',
            CRON_SECRET: 'synthetic-cron-secret-1234',
          })],
        }),
        DatabaseModule,
        AuthModule,
        AuthorizationModule,
        AdminProvisioningModule,
        AdminLifecycleModule,
        PlatformAdminModule,
        MeModule,
        AnnouncementsModule,
        ClosuresModule,
        DashboardOverviewModule,
        GymDetailsModule,
        GymExportModule,
        GymHistoryModule,
        GymSubscriptionsModule,
        MemberImportsModule,
        MembersModule,
        MembershipDeadlinesModule,
        MembershipPlansModule,
        MembershipsModule,
        MessageTextsModule,
        NotificationsModule,
        OffersModule,
        PaymentsModule,
        FeesModule,
        ProfilePhotosModule,
        SetupChecklistModule,
        StaffScheduleModule,
        SitesModule,
        StaffModule,
        StaffRolesModule,
        MemberAutoArchiveModule,
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue(harness.database)
      .overrideProvider(SupabaseJwtService)
      .useValue({
        verify: async (token: string) => ({ id: token, email: `${token}@example.test` }),
      })
      .compile();
    app = module.createNestApplication();
    await app.init();
  }, 180_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    try {
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  function send(user: string, name: string, route: RouteCase) {
    const client = request(app.getHttpServer());
    const call = route.method === 'get'
      ? client.get(route.path)
      : route.method === 'post'
        ? client.post(route.path)
        : route.method === 'patch'
          ? client.patch(route.path)
          : route.method === 'put'
            ? client.put(route.path)
            : client.delete(route.path);
    call
      .set('Authorization', `Bearer ${user}`)
      .set('X-Organization-Id', gym.org)
      .set('Idempotency-Key', randomUUID());
    if (name === 'MemberImportsController.createDraft') {
      return call
        .set('Content-Type', 'text/csv')
        .set('X-Import-Filename', 'membres.csv')
        .send(route.body);
    }
    return route.body === undefined ? call : call.send(route.body);
  }

  it('classifies every route in the shared write inventory', () => {
    expect(Object.keys(routes).sort()).toEqual([...writesGatedInTransaction].sort());
  });

  it('refuses every classified write for the owner without changing any business row', async () => {
    const before = await businessRowCounts(admin);
    for (const [name, route] of Object.entries(routes)) {
      if (route.expected !== 'refused') continue;
      const response = await send(gym.owner, name, route);
      if (route.ownerStatus !== undefined) {
        expect(response.status, name).toBe(route.ownerStatus);
        expect(response.body, name).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
      } else {
        expect(response.status, name).toBe(409);
        expect(response.body, name).toMatchObject({ statusCode: 409, code: 'ORGANIZATION_NOT_ACTIVE' });
      }
    }
    expect(await businessRowCounts(admin)).toEqual(before);
  });

  for (const [label, user] of [
    ['manager', gym.manager],
    ['cashier', gym.cashier],
    ['limited', gym.limited],
  ] as const) {
    it(`refuses every classified write for the ${label} without changing any business row`, async () => {
      const before = await businessRowCounts(admin);
      for (const [name, route] of Object.entries(routes)) {
        if (route.expected !== 'refused') continue;
        const response = await send(user, name, route);
        expect([403, 409], name).toContain(response.status);
        if (response.status === 409) {
          expect(response.body, name).toMatchObject({ statusCode: 409, code: 'ORGANIZATION_NOT_ACTIVE' });
        } else {
          expect(response.body, name).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
        }
      }
      expect(await businessRowCounts(admin)).toEqual(before);
    });
  }
});
