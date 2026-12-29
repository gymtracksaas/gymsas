import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp, organizationHeader, pagination, queryRecord, rawCustomerQuery, uuid } from '../customer-domain/index.js';
import { boundedRead } from '../database/read-budget.js';
import { ClosuresService } from './closures.service.js';

@CustomerDomainHttp()
@Controller('closures')
export class ClosuresController {
  constructor(private readonly closures: ClosuresService) {}

  @Get()
  @CredentialGateInService()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.closures.listForRequest(user, () => {
      const query = queryRecord(rawCustomerQuery(request.originalUrl), ['limit', 'offset', 'siteId']);
      const page = pagination(query);
      return {
        organizationId: organizationHeader(organization),
        page,
        ...(query.siteId === undefined ? {} : { siteId: uuid(query.siteId) }),
      };
    }, budget));
  }

  @Post('preview')
  @HttpCode(200)
  @CredentialGateInService()
  preview(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.closures.previewForRequest(user, () => {
      const query = queryRecord(rawCustomerQuery(request.originalUrl), ['limit', 'offset']);
      return {
        organizationId: organizationHeader(organization),
        raw: body,
        page: pagination(query),
      };
    }, budget));
  }

  @Post()
  @CredentialGateInTransaction()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Headers('idempotency-key') key: unknown,
    @Body() body: unknown,
  ) {
    return this.closures.create(user, organization, key, body);
  }

  @Get(':id')
  @CredentialGateInService()
  detail(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Param('id') id: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.closures.detailForRequest(user, () => {
      const query = queryRecord(rawCustomerQuery(request.originalUrl), ['limit', 'offset']);
      return {
        organizationId: organizationHeader(organization),
        id: uuid(id),
        page: pagination(query),
      };
    }, budget));
  }

  @Post(':id/extend')
  @HttpCode(200)
  @CredentialGateInTransaction()
  extend(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Param('id') id: unknown,
    @Headers('idempotency-key') key: unknown,
    @Body() body: unknown,
  ) {
    return this.closures.extend(user, organization, id, key, body);
  }

  @Post(':id/undo')
  @HttpCode(200)
  @CredentialGateInTransaction()
  undo(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Param('id') id: unknown,
    @Headers('idempotency-key') key: unknown,
    @Body() body: unknown,
  ) {
    return this.closures.undo(user, organization, id, key, body);
  }
}
