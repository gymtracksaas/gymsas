import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { AuthAdminModule } from '../auth-admin/auth-admin.module.js';
import { AdminProvisioningModule } from '../admin-provisioning/admin-provisioning.module.js';
import { MailModule } from '../mail/mail.module.js';
import { CredentialsModule } from '../credentials/credentials.module.js';
import { PlatformAdminModule } from '../platform-admin/platform-admin.module.js';
import { StaffController } from './staff.controller.js';
import { StaffReadService } from './staff-read.service.js';
import { StaffWriteService } from './staff-write.service.js';

@Module({
  imports: [
    AuthModule,
    AuthorizationModule,
    AuthAdminModule,
    AdminProvisioningModule,
    MailModule,
    CredentialsModule,
    // The credential reissue route uses the Platform Admin guard.
    PlatformAdminModule,
  ],
  controllers: [StaffController],
  providers: [StaffReadService, StaffWriteService],
})
export class StaffModule {}
