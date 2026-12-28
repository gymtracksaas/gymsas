import { Module } from '@nestjs/common';
import { AdminProvisioningModule } from '../admin-provisioning/admin-provisioning.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { PlatformAdminModule } from '../platform-admin/platform-admin.module.js';
import { GymSubscriptionsController } from './gym-subscriptions.controller.js';
import { GymtrackPlansController } from './gymtrack-plans.controller.js';

@Module({
  imports: [AdminProvisioningModule, AuthModule, PlatformAdminModule],
  controllers: [GymtrackPlansController, GymSubscriptionsController],
})
export class GymSubscriptionsModule {}
