import { Controller, Get, Headers, Req } from '@nestjs/common';
import type { Request } from 'express';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CurrentUser, CredentialGateExempt } from '../auth/auth.module.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { DashboardOverviewService } from './dashboard-overview.service.js';

@CustomerDomainHttp()
@Controller('dashboard-overview')
export class DashboardOverviewController {
  constructor(private readonly overview: DashboardOverviewService) {}

  @Get()
  @CredentialGateExempt()
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Req() request: Request,
  ) {
    return this.overview.read(user, organization, request.originalUrl);
  }
}
