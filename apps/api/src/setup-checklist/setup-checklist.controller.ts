import { Body, Controller, Headers, Patch } from '@nestjs/common';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { SetupChecklistService } from './setup-checklist.service.js';

@CustomerDomainHttp()
@Controller('setup-checklist')
export class SetupChecklistController {
  constructor(private readonly checklist: SetupChecklistService) {}

  @Patch()
  @CredentialGateInTransaction()
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Body() body: unknown,
  ) {
    return this.checklist.update(user, organization, body);
  }
}
