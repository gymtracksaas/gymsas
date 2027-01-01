import { Body, Controller, Get, Headers, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { rawCustomerQuery } from '../customer-domain/validation/query.js';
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
  @Post(':sessionId/adjustments')
  @CredentialGateInTransaction()
  adjust(@CurrentUser() user:AuthenticatedUser,@Headers('x-organization-id') org:unknown,@Param('sessionId') session:unknown,@Body() body:unknown) {
    return this.sessions.adjust(user,org,session,body);
  }
  @Post('returns/authorize')
  @CredentialGateInTransaction()
  authorizeReturn(@CurrentUser() user:AuthenticatedUser,@Headers('x-organization-id') org:unknown,@Body() body:unknown) {
    return this.sessions.authorizeReturn(user,org,body);
  }
  @Post('returns/:authorizationId/confirm')
  @CredentialGateInTransaction()
  confirmReturn(@CurrentUser() user:AuthenticatedUser,@Headers('x-organization-id') org:unknown,@Param('authorizationId') id:unknown,@Body() body:unknown) {
    return this.sessions.confirmReturn(user,org,id,body);
  }
  @Post('returns/:authorizationId/revoke')
  @CredentialGateInTransaction()
  revokeReturn(@CurrentUser() user:AuthenticatedUser,@Headers('x-organization-id') org:unknown,@Param('authorizationId') id:unknown,@Body() body:unknown) {
    return this.sessions.revokeReturn(user,org,id,body);
  }

  @Get('sites/:siteId/handovers')
  @CredentialGateInService()
  handovers(@CurrentUser() user: AuthenticatedUser,@Headers('x-organization-id') org: unknown,
    @Param('siteId') site: unknown,@Req() request: Request,@Res({passthrough:true}) response:Response) {
    return boundedRead(response,budget=>this.sessions.handovers(user,org,site,rawCustomerQuery(request.originalUrl),budget));
  }

  @Post(':sessionId/handover')
  @CredentialGateInTransaction()
  handover(@CurrentUser() user:AuthenticatedUser,@Headers('x-organization-id') org:unknown,
    @Param('sessionId') session:unknown,@Body() body:unknown) {
    return this.sessions.handover(user,org,session,body);
  }

  @Post('sites/:siteId/closing-time')
  @CredentialGateInTransaction()
  closingTime(@CurrentUser() user: AuthenticatedUser,@Headers('x-organization-id') org: unknown,
    @Param('siteId') site: unknown,@Body() body: unknown) {
    return this.sessions.closingTime(user,org,site,body);
  }

  @Post(':sessionId/exceptional')
  @CredentialGateInTransaction()
  exceptional(@CurrentUser() user: AuthenticatedUser,@Headers('x-organization-id') org: unknown,
    @Param('sessionId') session: unknown,@Body() body: unknown) {
    return this.sessions.exceptional(user,org,session,body);
  }

}
