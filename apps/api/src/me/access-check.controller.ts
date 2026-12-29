import { Controller, Get, Header, Headers, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService } from '../auth/credential-gate.decorator.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import { CustomerDomainExceptionFilter } from '../customer-domain/errors/customer-domain.filter.js';
import { boundedRead } from '../database/read-budget.js';
import { AccessCheckService, type AccessCheckResponse } from './access-check.service.js';

@UseGuards(SupabaseJwtGuard)
@Controller('access-check')
export class AccessCheckController {
  constructor(private readonly accessCheck: AccessCheckService) {}

  @Get()
  @CredentialGateInService()
  @UseFilters(CustomerDomainExceptionFilter)
  @Header('Cache-Control', 'private, no-store')
  check(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AccessCheckResponse> {
    return boundedRead(response, (budget) => this.accessCheck.check(user, organization, request.originalUrl, budget));
  }
}
