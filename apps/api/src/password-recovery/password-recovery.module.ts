import { Module } from '@nestjs/common';

import { AuthAdminModule } from '../auth-admin/auth-admin.module.js';
import { MailModule } from '../mail/mail.module.js';
import { PasswordRecoveryController } from './password-recovery.controller.js';
import { PasswordRecoveryService } from './password-recovery.service.js';

@Module({
  imports: [AuthAdminModule, MailModule],
  controllers: [PasswordRecoveryController],
  providers: [PasswordRecoveryService],
})
export class PasswordRecoveryModule {}
