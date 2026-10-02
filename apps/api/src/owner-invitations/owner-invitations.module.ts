import { Module } from '@nestjs/common';
import { AdminProvisioningModule } from '../admin-provisioning/admin-provisioning.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { PlatformAdminModule } from '../platform-admin/platform-admin.module.js';
import { OwnerInvitationsController } from './owner-invitations.controller.js';
import { OwnerInvitationsService } from './owner-invitations.service.js';

@Module({
  imports: [AdminProvisioningModule, AuthModule, PlatformAdminModule],
  controllers: [OwnerInvitationsController],
  providers: [OwnerInvitationsService],
  exports: [OwnerInvitationsService],
})
export class OwnerInvitationsModule {}
