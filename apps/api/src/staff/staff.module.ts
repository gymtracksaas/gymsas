import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthAdminModule } from '../auth-admin/auth-admin.module.js';
import { AdminProvisioningModule } from '../admin-provisioning/admin-provisioning.module.js';
import { MailModule } from '../mail/mail.module.js';
import { CredentialsModule } from '../credentials/credentials.module.js';
import { StaffController } from './staff.controller.js';
import { StaffReadService } from './staff-read.service.js';
import { StaffWriteService } from './staff-write.service.js';

@Module({
  imports: [
    AuthModule,
    AuthAdminModule,
    AdminProvisioningModule,
    MailModule,
    CredentialsModule,
  ],
  controllers: [StaffController],
  providers: [StaffReadService, StaffWriteService],
})
export class StaffModule {}
