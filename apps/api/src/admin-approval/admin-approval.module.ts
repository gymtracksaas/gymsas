import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { AuthAdminModule } from '../auth-admin/auth-admin.module.js';
import { CredentialsModule } from '../credentials/credentials.module.js';
import { PlatformAdminModule } from '../platform-admin/platform-admin.module.js';
import { AdminProvisioningModule } from '../admin-provisioning/admin-provisioning.module.js';
import { AdminApprovalController } from './admin-approval.controller.js';
import { FirstOwnerController } from './first-owner.controller.js';
import { AdminApprovalService } from './admin-approval.service.js';

@Module({
  imports: [
    AuthModule,
    AuthAdminModule,
    CredentialsModule,
    PlatformAdminModule,
    AdminProvisioningModule,
  ],
  controllers: [AdminApprovalController, FirstOwnerController],
  providers: [AdminApprovalService],
})
export class AdminApprovalModule {}
