import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AdminProvisioningModule } from '../admin-provisioning/admin-provisioning.module.js';
import { PlatformAdminModule } from '../platform-admin/platform-admin.module.js';
import { AdminLifecycleController } from './admin-lifecycle.controller.js';
import { AdminLifecycleService } from './admin-lifecycle.service.js';

@Module({
  imports: [AuthModule, PlatformAdminModule, AdminProvisioningModule],
  controllers: [AdminLifecycleController],
  providers: [AdminLifecycleService],
})
export class AdminLifecycleModule {}
