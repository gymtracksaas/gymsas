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
} from '@nestjs/common';
import type { Request } from 'express';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CredentialGateExempt, CredentialGateInTransaction } from '../auth/auth.module.js';
import {
  createMembership,
  CustomerDomainHttp,
  membershipDetailQuery,
  membershipQuery,
  organizationHeader,
  patchMembership,
  rawCustomerQuery,
  uuid,
} from '../customer-domain/index.js';
import type {
  CreateMembership,
  MembershipDetailQuery,
  MembershipQuery,
  PatchMembership,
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
  @CredentialGateExempt()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Req() request: Request,
  ) {
    return this.reads.listForRequest(user, () => ({
      organizationId: this.organizationId(rawOrganizationId),
      query: this.listQuery(request),
    }));
  }

  @Get(':membershipId')
  @CredentialGateExempt()
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('membershipId') rawMembershipId: unknown,
    @Req() request: Request,
  ) {
    return this.reads.getForRequest(user, () => ({
      organizationId: this.organizationId(rawOrganizationId),
      membershipId: this.membershipId(rawMembershipId),
      query: this.detailQuery(request),
    }));
  }

  @CredentialGateInTransaction()
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Body() body: unknown,
  ) {
    const input: CreateMembership = createMembership(body);
    return this.writes.create(
      user,
      this.organizationId(rawOrganizationId),
      input,
    );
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
    const input: PatchMembership = patchMembership(body);
    return this.writes.patch(
      user,
      this.organizationId(rawOrganizationId),
      this.membershipId(rawMembershipId),
      input,
    );
  }
}
