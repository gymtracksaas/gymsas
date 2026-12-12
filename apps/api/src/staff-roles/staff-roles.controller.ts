import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Req,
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
import { StaffRolesReadService } from './staff-roles-read.service.js';
import { StaffRolesWriteService } from './staff-roles-write.service.js';
import {
  createStaffRole,
  confirmStaffRoleEdit,
  editStaffRolePermissions,
  staffRoleQuery,
} from './staff-roles.validation.js';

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
  @CredentialGateExempt()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Req() request: Request,
  ) {
    return this.reads.listForRequest(user, () => ({
      organizationId: organizationHeader(rawOrganizationId),
      query: staffRoleQuery(request.originalUrl),
    }));
  }

  @Get('permissions')
  @CredentialGateExempt()
  permissions(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
  ) {
    return this.reads.permissionCatalogMetadata(user, () => organizationHeader(rawOrganizationId));
  }

  @Get(':roleId')
  @CredentialGateExempt()
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('roleId') rawRoleId: unknown,
  ) {
    return this.reads.get(user, () => ({
      organizationId: organizationHeader(rawOrganizationId),
      roleId: uuid(rawRoleId),
    }));
  }

  @CredentialGateInTransaction()
  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Body() body: unknown,
  ) {
    const organizationId = organizationHeader(rawOrganizationId);
    return this.writes.create(user, organizationId, createStaffRole(body));
  }

  @CredentialGateInTransaction()
  @Post(':roleId/permission-edits')
  previewEdit(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('roleId') rawRoleId: unknown,
    @Body() body: unknown,
  ) {
    return this.writes.previewEdit(user, organizationHeader(rawOrganizationId), uuid(rawRoleId), editStaffRolePermissions(body));
  }

  @CredentialGateInTransaction()
  @Post(':roleId/permission-edits/confirm')
  confirmEdit(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('roleId') rawRoleId: unknown,
    @Body() body: unknown,
  ) {
    return this.writes.confirmEdit(user, organizationHeader(rawOrganizationId), uuid(rawRoleId), confirmStaffRoleEdit(body));
  }
}
