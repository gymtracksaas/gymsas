import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { PlatformAdminModule } from '../platform-admin/platform-admin.module.js';
import { AdminProvisioningModule } from '../admin-provisioning/admin-provisioning.module.js';
import { AdminApplicationsController } from './admin-applications.controller.js';
import { AdminApplicationsService } from './admin-applications.service.js';

@Module({
  imports: [AuthModule, PlatformAdminModule, AdminProvisioningModule],
  controllers: [AdminApplicationsController],
  providers: [AdminApplicationsService],
})
export class AdminApplicationsModule {}
