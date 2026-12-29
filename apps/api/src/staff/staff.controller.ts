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
  Res,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CustomerDomainHttp, organizationHeader, uuid } from '../customer-domain/index.js';
import { boundedRead } from '../database/read-budget.js';
import { PlatformAdminDenied, PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import { StaffReadService } from './staff-read.service.js';
import { StaffWriteService } from './staff-write.service.js';
import { staffQuery } from './staff-scope.js';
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
    @Optional()
    private readonly credentialGate?: CredentialGateService,
    @Optional()
    private readonly platformAdmins?: PlatformAdminService,
  ) {}

  @CredentialGateInTransaction()
  @Post('operations/:operationId/credential/reissue')
  @HttpCode(HttpStatus.OK)
  async reissueCredential(
    @CurrentUser() user: AuthenticatedUser,
    @Param('operationId') rawOperationId: unknown,
  ) {
    if (!this.credentialReissue) {
      if (this.credentialGate && this.platformAdmins) {
        const platformAdmins = this.platformAdmins;
        await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
          if (!(await platformAdmins.isEligible(tx, user.id))) {
            throw new PlatformAdminDenied();
          }
        });
      }
      throw new ServiceUnavailableException();
    }
    return this.credentialReissue.reissue(user, rawOperationId);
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
    return this.writes.create(user, rawOrganizationId, body, rawIdempotencyKey);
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
    return this.writes.previewAssignment(user, rawOrganizationId, rawStaffMembershipId, body);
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
    return this.writes.confirmAssignment(user, rawOrganizationId, rawStaffMembershipId, body);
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
      organizationId: organizationHeader(rawOrganizationId),
      query: staffQuery(request.originalUrl),
    }), budget));
  }

  @Get(':staffMembershipId')
  @CredentialGateInService()
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('staffMembershipId') rawStaffMembershipId: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reads.get(user, () => ({
      organizationId: organizationHeader(rawOrganizationId),
      staffMembershipId: uuid(rawStaffMembershipId),
    }), budget));
  }

  @CredentialGateInTransaction()
  @Post(':staffMembershipId/deactivate')
  @HttpCode(HttpStatus.OK)
  deactivate(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('staffMembershipId') rawStaffMembershipId: unknown,
  ) {
    return this.writes.deactivate(user, rawOrganizationId, rawStaffMembershipId);
  }

  @CredentialGateInTransaction()
  @Post(':staffMembershipId/cash-pin/reset')
  @HttpCode(HttpStatus.OK)
  resetCashPin(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('staffMembershipId') rawStaffMembershipId: unknown,
  ) {
    return this.writes.resetCashPin(user, rawOrganizationId, rawStaffMembershipId);
  }
}
