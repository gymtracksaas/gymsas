import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { pagination, queryRecord, rawCustomerQuery } from '../customer-domain/validation/query.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import { boundedRead } from '../database/read-budget.js';
import { OffersService } from './offers.service.js';

@CustomerDomainHttp()
@Controller('offers')
export class OffersController {
  constructor(private readonly offers: OffersService) {}

  @Get()
  @CredentialGateInService()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.offers.list(user, organization, () => {
      const query = queryRecord(rawCustomerQuery(request.originalUrl), ['siteId', 'limit', 'offset']);
      return { siteId: query.siteId === undefined ? undefined : uuid(query.siteId), page: pagination(query) };
    }, budget));
  }

  @Post()
  @CredentialGateInTransaction()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Body() body: unknown,
  ) {
    return this.offers.create(user, organization, body);
  }

  @Put(':offerId')
  @CredentialGateInTransaction()
  @HttpCode(204)
  async update(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Param('offerId') offerId: unknown,
    @Body() body: unknown,
  ) {
    await this.offers.update(user, organization, offerId, body);
  }

  @Put(':offerId/state')
  @CredentialGateInTransaction()
  @HttpCode(204)
  async changeState(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Param('offerId') offerId: unknown,
    @Body() body: unknown,
  ) {
    await this.offers.changeState(user, organization, offerId, body);
  }

  @Delete(':offerId')
  @CredentialGateInTransaction()
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Param('offerId') offerId: unknown,
  ) {
    await this.offers.remove(user, organization, offerId);
  }
}
