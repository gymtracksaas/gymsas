import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PlatformAdminModule } from '../platform-admin/platform-admin.module.js';
import { AdminAuditService } from './admin-audit.service.js';
import { AdminProvisioningController } from './admin-provisioning.controller.js';
import { AdminProvisioningService } from './admin-provisioning.service.js';

@Module({
  imports: [AuthModule, PlatformAdminModule],
  controllers: [AdminProvisioningController],
  providers: [AdminProvisioningService, AdminAuditService],
  exports: [AdminProvisioningService, AdminAuditService],
})
export class AdminProvisioningModule {}
