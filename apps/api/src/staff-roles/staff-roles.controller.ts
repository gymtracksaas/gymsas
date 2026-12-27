import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { boundedRead } from '../database/read-budget.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import {
  CustomerDomainHttp,
  organizationHeader,
  uuid,
} from '../customer-domain/index.js';
import { StaffRolesReadService } from './staff-roles-read.service.js';
import { StaffRolesWriteService } from './staff-roles-write.service.js';
import { staffRoleQuery } from './staff-roles.validation.js';

/**
 * Owner role directory (GYM-82).
 *
 * Unversioned tenant-scoped routes, matching the other staff-facing
 * controllers. Identity comes only from the JWT guard; the organization comes
 * only from the `x-organization-id` header and is resolved against the live
 * caller's membership, never trusted as entitlement.
 *
 * The static `/permissions` route is declared before `/:roleId` on purpose:
 * the parameter route would otherwise swallow it.
 */
@CustomerDomainHttp()
@Controller('staff-roles')
export class StaffRolesController {
  constructor(
    private readonly reads: StaffRolesReadService,
    private readonly writes: StaffRolesWriteService,
  ) {}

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
      query: staffRoleQuery(request.originalUrl),
    }), budget));
  }

  @Get('permissions')
  @CredentialGateInService()
  permissions(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reads.permissionCatalogMetadata(
      user,
      () => organizationHeader(rawOrganizationId),
      budget,
    ));
  }

  @Get(':roleId')
  @CredentialGateInService()
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('roleId') rawRoleId: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reads.get(user, () => ({
      organizationId: organizationHeader(rawOrganizationId),
      roleId: uuid(rawRoleId),
    }), budget));
  }

  @CredentialGateInTransaction()
  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Body() body: unknown,
  ) {
    return this.writes.create(user, rawOrganizationId, body);
  }

  @CredentialGateInTransaction()
  @Post(':roleId/permission-edits')
  previewEdit(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('roleId') rawRoleId: unknown,
    @Body() body: unknown,
  ) {
    return this.writes.previewEdit(user, rawOrganizationId, rawRoleId, body);
  }

  @CredentialGateInTransaction()
  @Post(':roleId/permission-edits/confirm')
  confirmEdit(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('roleId') rawRoleId: unknown,
    @Body() body: unknown,
  ) {
    return this.writes.confirmEdit(user, rawOrganizationId, rawRoleId, body);
  }
}
