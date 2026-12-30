import { Body, Controller, Get, Headers, Param, Patch, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { pagination, queryRecord, rawCustomerQuery } from '../customer-domain/validation/query.js';
import { boundedRead } from '../database/read-budget.js';
import { FeesService } from './fees.service.js';

@CustomerDomainHttp()
@Controller('fees')
export class FeesController {
  constructor(private readonly fees: FeesService) {}

  @Get()
  @CredentialGateInService()
  list(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown,
    @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, budget => this.fees.list(user, org,
      () => pagination(queryRecord(rawCustomerQuery(request.originalUrl), ['limit', 'offset'])), budget));
  }

  @Get('totals')
  @CredentialGateInService()
  totals(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown,
    @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, budget => this.fees.totals(user, org,
      () => pagination(queryRecord(rawCustomerQuery(request.originalUrl), ['limit', 'offset'])), budget));
  }

  @Post()
  @CredentialGateInTransaction()
  create(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown, @Body() body: unknown) {
    return this.fees.create(user, org, body);
  }

  @Patch(':id')
  @CredentialGateInTransaction()
  update(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown,
    @Param('id') id: unknown, @Body() body: unknown) {
    return this.fees.update(user, org, id, body);
  }
}
