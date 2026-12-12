import {
  Controller,
  Get,
  Headers,
  Body,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Optional,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { CredentialGateExempt, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import {
  CustomerDomainHttp,
  organizationHeader,
  uuid,
} from '../customer-domain/index.js';
import { StaffReadService } from './staff-read.service.js';
import { StaffWriteService } from './staff-write.service.js';
import { staffQuery } from './staff-scope.js';
import { createStaffMember } from './staff-create.validation.js';
import {
  confirmStaffAssignment,
  updateStaffAssignment,
} from './staff-assignment.validation.js';
import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { PlatformAdminGuard } from '../platform-admin/platform-admin.guard.js';
import { StaffCredentialReissueService } from '../credentials/staff-credential-reissue.service.js';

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
    @Optional()
    private readonly credentialReissue?: StaffCredentialReissueService,
  ) {}

  @Post('operations/:operationId/credential/reissue')
  @UseGuards(PlatformAdminGuard)
  @HttpCode(HttpStatus.OK)
  reissueCredential(
    @CurrentUser() user: AuthenticatedUser,
    @Param('operationId') rawOperationId: unknown,
  ) {
    if (!this.credentialReissue) throw new ServiceUnavailableException();
    return this.credentialReissue.reissue(user, uuid(rawOperationId));
  }

  @CredentialGateInTransaction()
  @Post()
  @HttpCode(HttpStatus.OK)
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Headers('idempotency-key') rawIdempotencyKey: unknown,
    @Body() body: unknown,
  ) {
    const organizationId = organizationHeader(rawOrganizationId);
    if (
      typeof rawIdempotencyKey !== 'string' ||
      rawIdempotencyKey.length < 16 ||
      rawIdempotencyKey.length > 200
    ) {
      invalidRequest();
    }
    return this.writes.create(
      user,
      organizationId,
      createStaffMember(body),
      rawIdempotencyKey,
    );
  }

  @CredentialGateInTransaction()
  @Post(':staffMembershipId/assignment-edits')
  @HttpCode(HttpStatus.OK)
  previewAssignment(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('staffMembershipId') rawStaffMembershipId: unknown,
    @Body() body: unknown,
  ) {
    const organizationId = organizationHeader(rawOrganizationId);
    return this.writes.previewAssignment(
      user,
      organizationId,
      uuid(rawStaffMembershipId),
      updateStaffAssignment(body),
    );
  }

  @CredentialGateInTransaction()
  @Post(':staffMembershipId/assignment-edits/confirm')
  @HttpCode(HttpStatus.OK)
  confirmAssignment(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('staffMembershipId') rawStaffMembershipId: unknown,
    @Body() body: unknown,
  ) {
    const organizationId = organizationHeader(rawOrganizationId);
    return this.writes.confirmAssignment(
      user,
      organizationId,
      uuid(rawStaffMembershipId),
      confirmStaffAssignment(body).intent,
    );
  }

  @Get()
  @CredentialGateExempt()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Req() request: Request,
  ) {
    return this.reads.listForRequest(user, () => ({
      organizationId: organizationHeader(rawOrganizationId),
      query: staffQuery(request.originalUrl),
    }));
  }

  @Get(':staffMembershipId')
  @CredentialGateExempt()
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('staffMembershipId') rawStaffMembershipId: unknown,
  ) {
    return this.reads.get(user, () => ({
      organizationId: organizationHeader(rawOrganizationId),
      staffMembershipId: uuid(rawStaffMembershipId),
    }));
  }

  @CredentialGateInTransaction()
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

  @CredentialGateInTransaction()
  @Post(':staffMembershipId/cash-pin/reset')
  @HttpCode(HttpStatus.OK)
  resetCashPin(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('staffMembershipId') rawStaffMembershipId: unknown,
  ) {
    const organizationId = organizationHeader(rawOrganizationId);
    const staffMembershipId = uuid(rawStaffMembershipId);
    return this.writes.resetCashPin(user, organizationId, staffMembershipId);
  }
}
