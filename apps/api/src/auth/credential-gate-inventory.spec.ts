import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';

import { AdminApplicationsController } from '../admin-applications/admin-applications.controller.js';
import { AdminApprovalController } from '../admin-approval/admin-approval.controller.js';
import { FirstOwnerController } from '../admin-approval/first-owner.controller.js';
import { AdminLifecycleController } from '../admin-lifecycle/admin-lifecycle.controller.js';
import { AdminProvisioningController } from '../admin-provisioning/admin-provisioning.controller.js';
import { OwnerInvitationsController } from '../owner-invitations/owner-invitations.controller.js';
import { GymDetailsController } from '../gym-details/gym-details.controller.js';
import { SetupChecklistController } from '../setup-checklist/setup-checklist.controller.js';
import { GymExportController } from '../gym-export/gym-export.controller.js';
import { GymHistoryController } from '../gym-history/gym-history.controller.js';
import { DashboardOverviewController } from '../dashboard-overview/dashboard-overview.controller.js';
import { AccessCheckController } from '../me/access-check.controller.js';
import { MemberImportsController } from '../member-imports/member-imports.controller.js';
import { MembersController } from '../members/members.controller.js';
import { MembershipDeadlinesController } from '../membership-deadlines/membership-deadlines.controller.js';
import { AnnouncementManagementController } from '../announcements/announcement-management.controller.js';
import { AnnouncementsController } from '../announcements/announcements.module.js';
import { GymSubscriptionsController } from '../gym-subscriptions/gym-subscriptions.controller.js';
import { GymtrackPlansController } from '../gym-subscriptions/gymtrack-plans.controller.js';
import { OwnerSubscriptionController } from '../gym-subscriptions/owner-subscription.controller.js';
import { AdminNotificationsController } from '../notifications/admin-notifications.controller.js';
import { NotificationsController } from '../notifications/notifications.controller.js';
import { MessageTextsController } from '../message-texts/message-texts.controller.js';
import { MembershipPlansController } from '../membership-plans/membership-plans.controller.js';
import { MembershipsController } from '../memberships/memberships.controller.js';
import { CashCommandController } from '../payments/cash-command.controller.js';
import { ClosuresController } from '../closures/closures.controller.js';
import { MembershipPeriodsController, PaymentsController } from '../payments/financial.controller.js';
import { SitesController } from '../sites/sites.controller.js';
import { StaffRolesController } from '../staff-roles/staff-roles.controller.js';
import { StaffController } from '../staff/staff.controller.js';
import { ProfilePhotosController } from '../profile-photos/profile-photos.controller.js';
import { OwnerOnboardingController } from '../owner-onboarding/owner-onboarding.controller.js';
import { CredentialsController } from '../credentials/credentials.controller.js';
import { MeController } from '../me/me.controller.js';
import { CREDENTIAL_GATE_EXEMPT, CREDENTIAL_GATE_IN_SERVICE, CREDENTIAL_GATE_IN_TRANSACTION } from './credential-gate.decorator.js';
import { SessionActivityController } from './session-activity.controller.js';
import { SupabaseJwtGuard } from './supabase-jwt.guard.js';

const controllers = [
  AccessCheckController, AnnouncementManagementController, AnnouncementsController, ClosuresController, DashboardOverviewController, MemberImportsController, MembersController, MembershipDeadlinesController, MembershipPlansController,
  MembershipsController, CashCommandController, MembershipPeriodsController, PaymentsController,
  SitesController, StaffRolesController, StaffController, ProfilePhotosController, SessionActivityController,
  GymDetailsController, SetupChecklistController, GymExportController, GymHistoryController, MessageTextsController, NotificationsController, OwnerSubscriptionController,
];

const writesGatedInTransaction = [
  'AnnouncementManagementController.publish', 'AnnouncementManagementController.withdraw', 'AnnouncementsController.markRead',
  'CashCommandController.collect', 'CashCommandController.configure', 'CashCommandController.correct',
  'CashCommandController.policy', 'ClosuresController.create', 'ClosuresController.extend', 'ClosuresController.undo', 'MembersController.archive', 'MembersController.archiveBatch', 'MembersController.bringBack', 'MembersController.keepMember', 'MembersController.notifyLimitReached', 'MembersController.create', 'MembersController.moveSite', 'MembersController.patch',
  'MembersController.register', 'MemberImportsController.cancelDraft', 'MemberImportsController.confirmImport',
  'MemberImportsController.continueImport', 'MemberImportsController.createDraft', 'MemberImportsController.getImportResult',
  'MemberImportsController.getImportUndoPreview', 'MemberImportsController.patchRow', 'MemberImportsController.saveDraft',
  'MemberImportsController.undoImport', 'MemberImportsController.updateSelection',
  'MembershipDeadlinesController.confirmReminder', 'MembershipDeadlinesController.renew', 'MembershipPeriodsController.create',
  'MembershipPlansController.create', 'MembershipPlansController.patch', 'MembershipsController.cancelUnpaid', 'MembershipsController.correctImport', 'MembershipsController.create',
  'MembershipsController.patch', 'MembershipsController.record', 'MembershipsController.settle', 'MessageTextsController.restore', 'MessageTextsController.save', 'NotificationsController.markAllRead', 'NotificationsController.markRead', 'SitesController.create', 'SitesController.edit',
  'StaffController.confirmAssignment', 'StaffController.create', 'StaffController.deactivate',
  'StaffController.previewAssignment', 'StaffController.reissueCredential', 'StaffController.resetCashPin', 'StaffRolesController.confirmEdit',
  'StaffRolesController.create', 'StaffRolesController.previewEdit',
  'ProfilePhotosController.writeMember', 'ProfilePhotosController.removeMember',
  'GymDetailsController.update', 'GymExportController.create', 'SetupChecklistController.update',
  'ProfilePhotosController.writeOwn', 'ProfilePhotosController.removeOwn',
  'ProfilePhotosController.writeOrganization', 'ProfilePhotosController.removeOrganization',
  'SessionActivityController.renew',
];

const guardGated: string[] = [];

const readsByPost = ['ClosuresController.preview', 'MembershipDeadlinesController.checkMessage', 'MemberImportsController.inspect'];

const adminControllers = [
  AdminApplicationsController, AdminApprovalController, AdminLifecycleController, AdminProvisioningController,
  FirstOwnerController, OwnerInvitationsController, AdminNotificationsController,
  GymSubscriptionsController, GymtrackPlansController,
];

const adminRoutesGatedByTheirService = [
  'AdminApplicationsController.get', 'AdminApplicationsController.list', 'AdminApplicationsController.reject',
  'AdminApprovalController.approve', 'AdminApprovalController.provisioning',
  'AdminApprovalController.reissueCredential', 'AdminApprovalController.retry',
  'AdminLifecycleController.activate', 'AdminLifecycleController.getReadiness', 'AdminLifecycleController.suspend',
  'AdminNotificationsController.list', 'AdminNotificationsController.markAllRead', 'AdminNotificationsController.markRead',
  'AdminProvisioningController.create', 'AdminProvisioningController.createSite', 'AdminProvisioningController.get',
  'AdminProvisioningController.getSite', 'AdminProvisioningController.list', 'AdminProvisioningController.listSites',
  'AdminProvisioningController.summary', 'AdminProvisioningController.update',
  'AdminProvisioningController.updateSite', 'AdminProvisioningController.workspace',
  'FirstOwnerController.create', 'FirstOwnerController.reissue', 'FirstOwnerController.retry',
  'FirstOwnerController.status',
  'GymSubscriptionsController.assign', 'GymSubscriptionsController.cancel', 'GymSubscriptionsController.cancelPayment',
  'GymSubscriptionsController.changeEnd', 'GymSubscriptionsController.previewCancelPayment',
  'GymSubscriptionsController.recordPayment', 'GymSubscriptionsController.whatsappCheck',
  'GymtrackPlansController.create', 'GymtrackPlansController.list', 'GymtrackPlansController.update',
  'OwnerInvitationsController.issueOrReplace', 'OwnerInvitationsController.listPending',
  'OwnerInvitationsController.revoke',
];

function handlerNames(controller: { name: string; prototype: object }) {
  const prototype = controller.prototype as unknown as Record<string, unknown>;
  return Object.getOwnPropertyNames(prototype)
    .filter((name) => name !== 'constructor' && typeof prototype[name] === 'function' && Reflect.hasMetadata(PATH_METADATA, prototype[name] as object));
}

function routes() {
  return controllers.flatMap((controller) => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, controller) as unknown[] | undefined;
    expect(guards, controller.name).toContain(SupabaseJwtGuard);
    const prototype = controller.prototype as unknown as Record<string, unknown>;
    return handlerNames(controller)
      .map((name) => {
        const handler = prototype[name] as object;
        return {
          name: `${controller.name}.${name}`,
          method: Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod,
          exempt: Reflect.getMetadata(CREDENTIAL_GATE_EXEMPT, handler) === true,
          inService: Reflect.getMetadata(CREDENTIAL_GATE_IN_SERVICE, handler) === true,
          inTransaction: Reflect.getMetadata(CREDENTIAL_GATE_IN_TRANSACTION, handler) === true,
        };
      });
  });
}

describe('customer route credential gate inventory', () => {
  it('checks the live gate exactly once per customer request', () => {
    const all = routes();
    expect(all.filter((route) => route.inTransaction).map((route) => route.name).sort()).toEqual([...writesGatedInTransaction].sort());
    expect(all.filter((route) => !route.exempt).map((route) => route.name).sort()).toEqual(guardGated);
    expect(all.filter((route) => route.exempt && !route.inService)).toEqual([]);
    for (const route of all.filter((route) => route.exempt && !route.inTransaction)) {
      expect(route.method, `${route.name} reads gate inside its read transaction`)
        .toBe(readsByPost.includes(route.name) ? RequestMethod.POST : RequestMethod.GET);
    }
  });

  it('lists every class-exempt admin route, so a new one cannot skip the service gate unnoticed', () => {
    for (const controller of adminControllers) {
      expect(Reflect.getMetadata(GUARDS_METADATA, controller), controller.name).toContain(SupabaseJwtGuard);
      expect(Reflect.getMetadata(CREDENTIAL_GATE_EXEMPT, controller), controller.name).toBe(true);
      expect(Reflect.getMetadata(CREDENTIAL_GATE_IN_SERVICE, controller), controller.name).toBe(true);
    }
    const names = adminControllers.flatMap((controller) =>
      handlerNames(controller).map((name) => `${controller.name}.${name}`));
    expect(names.sort()).toEqual([...adminRoutesGatedByTheirService].sort());
  });

  it('leaves the session check to the guard only on the reviewed exempt routes', () => {
    const guardChecked = [CredentialsController, OwnerOnboardingController, MeController].flatMap((controller) => {
      const prototype = controller.prototype as unknown as Record<string, object>;
      const marked = (key: string, name: string) =>
        Reflect.getMetadata(key, prototype[name] as object) === true || Reflect.getMetadata(key, controller) === true;
      return handlerNames(controller)
        .filter((name) => marked(CREDENTIAL_GATE_EXEMPT, name) && !marked(CREDENTIAL_GATE_IN_SERVICE, name))
        .map((name) => `${controller.name}.${name}`);
    });
    expect(guardChecked.sort()).toEqual([
      'CredentialsController.change', 'CredentialsController.resume', 'CredentialsController.status',
      'OwnerOnboardingController.create', 'OwnerOnboardingController.status',
    ]);
  });
});
