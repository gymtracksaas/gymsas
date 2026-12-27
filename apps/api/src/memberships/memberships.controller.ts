import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { boundedRead } from '../database/read-budget.js';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import {
  CustomerDomainHttp,
  membershipDetailQuery,
  membershipQuery,
  organizationHeader,
  rawCustomerQuery,
  uuid,
} from '../customer-domain/index.js';
import type {
  MembershipDetailQuery,
  MembershipQuery,
} from '../customer-domain/index.js';
import { MembershipsReadService } from './memberships-read.service.js';
import { MembershipsWriteService } from './memberships-write.service.js';

@CustomerDomainHttp()
@Controller('memberships')
export class MembershipsController {
  constructor(
    private readonly reads: MembershipsReadService,
    private readonly writes: MembershipsWriteService,
  ) {}

  private organizationId(rawOrganizationId: unknown): string {
    return organizationHeader(rawOrganizationId);
  }

  private membershipId(rawMembershipId: unknown): string {
    return uuid(rawMembershipId);
  }

  private listQuery(request: Request): MembershipQuery {
    return membershipQuery(rawCustomerQuery(request.originalUrl));
  }

  private detailQuery(request: Request): MembershipDetailQuery {
    return membershipDetailQuery(rawCustomerQuery(request.originalUrl));
  }

  @Get()
  @CredentialGateInService()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reads.listForRequest(user, () => ({
      organizationId: this.organizationId(rawOrganizationId),
      query: this.listQuery(request),
    }), budget));
  }

  @Get(':membershipId')
  @CredentialGateInService()
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('membershipId') rawMembershipId: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reads.getForRequest(user, () => ({
      organizationId: this.organizationId(rawOrganizationId),
      membershipId: this.membershipId(rawMembershipId),
      query: this.detailQuery(request),
    }), budget));
  }

  @CredentialGateInTransaction()
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Body() body: unknown,
  ) {
    return this.writes.create(user, rawOrganizationId, body);
  }

  @CredentialGateInTransaction()
  @Patch(':membershipId')
  @HttpCode(HttpStatus.OK)
  patch(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('membershipId') rawMembershipId: unknown,
    @Body() body: unknown,
  ) {
    return this.writes.patch(user, rawOrganizationId, rawMembershipId, body);
  }
}
