import { Body, Controller, Get, Headers, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { boundedRead } from '../database/read-budget.js';
import { CashSessionService } from './cash-session.service.js';

@CustomerDomainHttp()
@Controller('cash-sessions')
export class CashSessionController {
  constructor(private readonly sessions: CashSessionService) {}
  @Get('sites/:siteId')
  @CredentialGateInService()
  current(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown,
    @Param('siteId') site: unknown, @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, budget => this.sessions.current(user, org, site, budget));
  }
  @Post('sites/:siteId/opening')
  @CredentialGateInTransaction()
  opening(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown, @Param('siteId') site: unknown, @Body() body: unknown) {
    return this.sessions.opening(user, org, site, body);
  }
  @Post(':sessionId/count')
  @CredentialGateInTransaction()
  count(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown, @Param('sessionId') session: unknown, @Body() body: unknown) {
    return this.sessions.count(user, org, session, body);
  }
  @Post(':sessionId/note')
  @CredentialGateInTransaction()
  note(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown, @Param('sessionId') session: unknown, @Body() body: unknown) {
    return this.sessions.note(user, org, session, body);
  }
}
