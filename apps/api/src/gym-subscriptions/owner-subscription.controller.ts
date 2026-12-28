import { Controller, Get, Headers, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { organizationHeader } from '../customer-domain/validation/scalars.js';
import { boundedRead } from '../database/read-budget.js';
import { OwnerSubscriptionService } from './owner-subscription.service.js';

@CustomerDomainHttp()
@Controller('subscription')
export class OwnerSubscriptionController {
  constructor(private readonly ownerSubscription: OwnerSubscriptionService) {}

  @Get()
  @CredentialGateInService()
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => {
      const organizationId = organizationHeader(organization);
      return this.ownerSubscription.getForOwner(user, organizationId, budget);
    });
  }
}
