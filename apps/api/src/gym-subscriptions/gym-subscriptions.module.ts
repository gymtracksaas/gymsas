import { Module } from '@nestjs/common';
import { AdminProvisioningModule } from '../admin-provisioning/admin-provisioning.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { PlatformAdminModule } from '../platform-admin/platform-admin.module.js';
import { GymSubscriptionsController } from './gym-subscriptions.controller.js';
import { GymtrackPlansController } from './gymtrack-plans.controller.js';
import { OwnerSubscriptionController } from './owner-subscription.controller.js';
import { OwnerSubscriptionService } from './owner-subscription.service.js';

@Module({
  imports: [AdminProvisioningModule, AuthModule, PlatformAdminModule],
  controllers: [GymtrackPlansController, GymSubscriptionsController, OwnerSubscriptionController],
  providers: [OwnerSubscriptionService],
  exports: [OwnerSubscriptionService],
})
export class GymSubscriptionsModule {}
