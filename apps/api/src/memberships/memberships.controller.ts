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
import {
  createMembership,
  CustomerDomainHttp,
  membershipQuery,
  organizationHeader,
  patchMembership,
  rawCustomerQuery,
  uuid,
} from '../customer-domain/index.js';
import type {
  CreateMembership,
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

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Req() request: Request,
  ) {
    const organizationId = organizationHeader(rawOrganizationId);
    const query: MembershipQuery = membershipQuery(
      rawCustomerQuery(request.originalUrl),
    );

    return this.reads.list(user, organizationId, query);
  }

  @Get(':membershipId')
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('membershipId') rawMembershipId: unknown,
  ) {
    const organizationId = organizationHeader(rawOrganizationId);
    const membershipId = uuid(rawMembershipId);

    return this.reads.get(user, organizationId, membershipId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Body() body: unknown,
  ) {
    const organizationId = organizationHeader(rawOrganizationId);
    const input: CreateMembership = createMembership(body);

    return this.writes.create(user, organizationId, input);
  }

  @Patch(':membershipId')
  @HttpCode(HttpStatus.OK)
  patch(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('membershipId') rawMembershipId: unknown,
    @Body() body: unknown,
  ) {
    const organizationId = organizationHeader(rawOrganizationId);
    const membershipId = uuid(rawMembershipId);
    const input: PatchMembership = patchMembership(body);

    return this.writes.patch(user, organizationId, membershipId, input);
  }
}