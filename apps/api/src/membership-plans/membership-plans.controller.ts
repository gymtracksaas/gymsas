import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Patch, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CustomerDomainHttp, planQuery, rawCustomerQuery, uuid } from '../customer-domain/index.js';
import { boundedRead } from '../database/read-budget.js';
import { MembershipPlansReadService } from './membership-plans-read.service.js';
import { MembershipPlansWriteService } from './membership-plans-write.service.js';

@CustomerDomainHttp()
@Controller('membership-plans')
export class MembershipPlansController {
  constructor(private readonly reads: MembershipPlansReadService, private readonly writes: MembershipPlansWriteService) {}

  @CredentialGateInService()
  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Req() request: Request,
    @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, (budget) => this.reads.list(user, rawOrganizationId, () => planQuery(rawCustomerQuery(request.originalUrl)), budget));
  }

  @CredentialGateInService()
  @Get(':planId')
  get(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Param('planId') rawPlanId: unknown,
    @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, (budget) => this.reads.get(user, rawOrganizationId, () => uuid(rawPlanId), budget));
  }

  @CredentialGateInTransaction()
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Body() body: unknown) {
    return this.writes.create(user, rawOrganizationId, body);
  }

  @CredentialGateInTransaction()
  @Patch(':planId')
  @HttpCode(HttpStatus.OK)
  patch(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Param('planId') rawPlanId: unknown, @Body() body: unknown) {
    return this.writes.patch(user, rawOrganizationId, rawPlanId, body);
  }
}
