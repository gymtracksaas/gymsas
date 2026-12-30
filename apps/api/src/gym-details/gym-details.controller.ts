import { Body, Controller, Get, Headers, Patch, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { organizationHeader } from '../customer-domain/validation/scalars.js';
import { boundedRead } from '../database/read-budget.js';
import { GymDetailsService } from './gym-details.service.js';

@CustomerDomainHttp()
@Controller('gym-details')
export class GymDetailsController {
  constructor(private readonly details: GymDetailsService) {}

  @Get()
  @CredentialGateInService()
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) =>
      this.details.get(user, () => organizationHeader(organization), budget),
    );
  }

  @Patch('insurance')
  @CredentialGateInTransaction()
  updateInsurance(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Body() body: unknown,
  ) {
    return this.details.updateInsurance(user, organization, body);
  }

  @Patch()
  @CredentialGateInTransaction()
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Body() body: unknown,
  ) {
    return this.details.update(user, organization, body);
  }
}
