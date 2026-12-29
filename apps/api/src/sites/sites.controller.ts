import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { BadRequestException, Body, Controller, Get, Headers, Param, Patch, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { boundedRead } from '../database/read-budget.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { validateSiteCreate } from '../admin-provisioning/admin-provisioning.service.js';
import { CustomerDomainHttp, invalidRequest, queryRecord, rawCustomerQuery } from '../customer-domain/index.js';
import { SitesService } from './sites.service.js';

function siteInput(body: unknown) {
  try {
    const input = validateSiteCreate(body);
    if (input.name.includes('\0')) invalidRequest();
    return { ...input, name: input.name.trim() };
  } catch (error) {
    if (error instanceof BadRequestException) invalidRequest();
    throw error;
  }
}

@CustomerDomainHttp()
@Controller('sites')
export class SitesController {
  constructor(private readonly sites: SitesService) {}

  @CredentialGateInService()
  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.sites.list(
      user,
      organization,
      () => queryRecord(rawCustomerQuery(request.originalUrl), []),
      budget,
    ));
  }

  @CredentialGateInTransaction()
  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organization: unknown, @Body() body: unknown) {
    return this.sites.save(user, organization, null, () => siteInput(body));
  }

  @CredentialGateInTransaction()
  @Patch(':siteId')
  edit(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organization: unknown, @Param('siteId') siteId: unknown, @Body() body: unknown) {
    return this.sites.save(user, organization, siteId, () => siteInput(body));
  }
}
