import { CredentialGateExempt, CredentialGateInTransaction } from '../auth/auth.module.js';
import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Patch, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CustomerDomainHttp, createPlan, organizationHeader, patchPlan, planQuery, rawCustomerQuery, uuid } from '../customer-domain/index.js';
import type { CreateMembershipPlan, PatchMembershipPlan } from '../customer-domain/index.js';
import { MembershipPlansReadService } from './membership-plans-read.service.js';
import { MembershipPlansWriteService } from './membership-plans-write.service.js';

@CustomerDomainHttp()
@Controller('membership-plans')
export class MembershipPlansController {
  constructor(private readonly reads: MembershipPlansReadService, private readonly writes: MembershipPlansWriteService) {}

  @CredentialGateExempt()
  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Req() request: Request) {
    return this.reads.list(user, rawOrganizationId, () => planQuery(rawCustomerQuery(request.originalUrl)));
  }

  @CredentialGateExempt()
  @Get(':planId')
  get(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Param('planId') rawPlanId: unknown) {
    return this.reads.get(user, rawOrganizationId, () => uuid(rawPlanId));
  }

  @CredentialGateInTransaction()
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Body() body: unknown) {
    const organizationId = organizationHeader(rawOrganizationId);
    const input: CreateMembershipPlan = createPlan(body);
    return this.writes.create(user, organizationId, input);
  }

  @CredentialGateInTransaction()
  @Patch(':planId')
  @HttpCode(HttpStatus.OK)
  patch(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Param('planId') rawPlanId: unknown, @Body() body: unknown) {
    const organizationId = organizationHeader(rawOrganizationId);
    const planId = uuid(rawPlanId);
    const input: PatchMembershipPlan = patchPlan(body);
    return this.writes.patch(user, organizationId, planId, input);
  }
}
