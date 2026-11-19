import { Module } from '@nestjs/common';

import { AdminProvisioningModule } from '../admin-provisioning/admin-provisioning.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthAdminModule } from '../auth-admin/auth-admin.module.js';
import { MailModule } from '../mail/mail.module.js';
import { PlatformAdminModule } from '../platform-admin/platform-admin.module.js';
import { CredentialIssuanceService } from './credential-issuance.service.js';
import { CredentialOnboardingService } from './credential-onboarding.service.js';
import { StaffCredentialReissueService } from './staff-credential-reissue.service.js';
import { CredentialsController } from './credentials.controller.js';

/**
 * Owner credential delivery and mandatory first change (GYM-79).
 *
 * The issuance saga is exported because the approval flow calls it after it
 * finalizes the Owner; the onboarding routes are the only allowlisted
 * authenticated surface while a gate is set.
 */
@Module({
  imports: [
    AuthModule,
    AuthAdminModule,
    MailModule,
    PlatformAdminModule,
    AdminProvisioningModule,
  ],
  controllers: [CredentialsController],
  providers: [
    CredentialIssuanceService,
    CredentialOnboardingService,
    StaffCredentialReissueService,
  ],
  exports: [CredentialIssuanceService, StaffCredentialReissueService],
})
export class CredentialsModule {}
