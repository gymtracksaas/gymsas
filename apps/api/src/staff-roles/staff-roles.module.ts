import { Module } from '@nestjs/common';
import { AdminProvisioningModule } from '../admin-provisioning/admin-provisioning.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { StaffRolesController } from './staff-roles.controller.js';
import { StaffRolesReadService } from './staff-roles-read.service.js';
import { StaffRolesWriteService } from './staff-roles-write.service.js';

@Module({
  // AuthorizationModule exports the rollout state the catalogue metadata
  // reads. AdminProvisioningModule exports the audit service the create path
  // records its event with.
  imports: [AuthModule, AuthorizationModule, AdminProvisioningModule],
  controllers: [StaffRolesController],
  providers: [StaffRolesReadService, StaffRolesWriteService],
})
export class StaffRolesModule {}
