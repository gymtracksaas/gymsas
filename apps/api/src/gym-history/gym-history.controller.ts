import { Controller, Get, Headers, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { organizationHeader } from '../customer-domain/validation/scalars.js';
import { boundedRead } from '../database/read-budget.js';
import { historyQuery } from './gym-history.query.js';
import { GymHistoryService } from './gym-history.service.js';

@CustomerDomainHttp()
@Controller('history')
export class GymHistoryController {
  constructor(private readonly history: GymHistoryService) {}

  @Get()
  @CredentialGateInService()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.history.list(user, () => ({
      organizationId: organizationHeader(organization),
      query: historyQuery(request.originalUrl),
    }), { ...budget, lane: 'heavy' }));
  }
}
