import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { PlatformAdminModule } from '../platform-admin/platform-admin.module.js';
import { AdminNotificationsController } from './admin-notifications.controller.js';
import { NotificationsController } from './notifications.controller.js';

@Module({
  imports: [AuthModule, AuthorizationModule, PlatformAdminModule],
  controllers: [NotificationsController, AdminNotificationsController],
})
export class NotificationsModule {}
