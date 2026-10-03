import { Module } from '@nestjs/common';
import { AdminProvisioningModule } from '../admin-provisioning/admin-provisioning.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { PlatformAdminModule } from '../platform-admin/platform-admin.module.js';
import { OwnerInvitationsController } from './owner-invitations.controller.js';
import { OwnerInvitationsService } from './owner-invitations.service.js';
import { OwnerInvitationAcceptanceController } from './owner-invitation-acceptance.controller.js';
import { OwnerInvitationAcceptanceService } from './owner-invitation-acceptance.service.js';
import { CurrentAuthAccountService } from './current-auth-account.service.js';

@Module({
  imports: [AdminProvisioningModule, AuthModule, PlatformAdminModule],
  controllers: [OwnerInvitationsController, OwnerInvitationAcceptanceController],
  providers: [
    OwnerInvitationsService,
    OwnerInvitationAcceptanceService,
    CurrentAuthAccountService,
  ],
  exports: [OwnerInvitationsService, OwnerInvitationAcceptanceService],
})
export class OwnerInvitationsModule {}
