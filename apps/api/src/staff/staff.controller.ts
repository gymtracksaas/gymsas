import {
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CustomerDomainHttp, organizationHeader, uuid } from '../customer-domain/index.js';
import { StaffReadService } from './staff-read.service.js';
import { StaffWriteService } from './staff-write.service.js';
import { staffQuery } from './staff-scope.js';

/**
 * Owner staff administration (GYM-85).
 *
 * Unversioned application routes, matching the other staff-facing controllers.
 * Every handler receives identity only from SupabaseJwtGuard + CurrentUser and
 * the organization only from the `x-organization-id` header; the service
 * resolves live membership + role and the RLS policies re-check the tenant.
 */
@CustomerDomainHttp()
@Controller('staff')
export class StaffController {
  constructor(
    private readonly reads: StaffReadService,
    private readonly writes: StaffWriteService,
  ) {}

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Req() request: Request,
  ) {
    const organizationId = organizationHeader(rawOrganizationId);
    return this.reads.list(user, organizationId, staffQuery(request.originalUrl));
  }

  @Get(':staffMembershipId')
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('staffMembershipId') rawStaffMembershipId: unknown,
  ) {
    const organizationId = organizationHeader(rawOrganizationId);
    const staffMembershipId = uuid(rawStaffMembershipId);
    return this.reads.get(user, organizationId, staffMembershipId);
  }

  @Post(':staffMembershipId/deactivate')
  @HttpCode(HttpStatus.OK)
  deactivate(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('staffMembershipId') rawStaffMembershipId: unknown,
  ) {
    const organizationId = organizationHeader(rawOrganizationId);
    const staffMembershipId = uuid(rawStaffMembershipId);
    return this.writes.deactivate(user, organizationId, staffMembershipId);
  }
}
