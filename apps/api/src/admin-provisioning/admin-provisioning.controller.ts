import { CredentialGateReadFilter } from '../auth/credential-gate-read.filter.js';
import { CredentialGateExempt } from '../auth/auth.module.js';
import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { PlatformAdminGuard } from '../platform-admin/platform-admin.guard.js';
import { AdminProvisioningService } from './admin-provisioning.service.js';

@UseGuards(SupabaseJwtGuard)
@Controller('v1/admin/organizations')
export class AdminProvisioningController {
  constructor(private readonly service: AdminProvisioningService) {}

  @Get()
  @UseGuards(PlatformAdminGuard)
  @Header('Cache-Control', 'private, no-store')
  @Header('Deprecation', '@1796428800')
  @Header(
    'Link',
    '<https://gitlab.com/trackgym101/gymsas/-/blob/develop/docs/api-notes.md#deprecated-admin-organization-list>; rel="deprecation"',
  )
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.service.listOrganizations(user.id);
  }

  @Get('summary')
  @CredentialGateExempt()
  @UseFilters(CredentialGateReadFilter)
  @Header('Cache-Control', 'private, no-store')
  summary(
    @CurrentUser() user: AuthenticatedUser,
    @Query('page') page: unknown,
    @Query('query') query: unknown,
    @Query('status') status: unknown,
  ) {
    return this.service.listOrganizationSummaries(user, {
      page,
      query,
      status,
    });
  }

  @Post()
  @UseGuards(PlatformAdminGuard)
  @Header('Cache-Control', 'private, no-store')
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.service.createOrganization(user.id, body);
  }

  @Get(':organizationId')
  @UseGuards(PlatformAdminGuard)
  @Header('Cache-Control', 'private, no-store')
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
  ) {
    return this.service.getOrganization(user.id, organizationId);
  }

  @Get(':organizationId/workspace')
  @CredentialGateExempt()
  @UseFilters(CredentialGateReadFilter)
  @Header('Cache-Control', 'private, no-store')
  workspace(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
  ) {
    return this.service.getOrganizationWorkspace(user, organizationId);
  }

  @Patch(':organizationId')
  @UseGuards(PlatformAdminGuard)
  @Header('Cache-Control', 'private, no-store')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
    @Body() body: unknown,
  ) {
    return this.service.updateOrganization(user.id, organizationId, body);
  }

  @Get(':organizationId/sites')
  @UseGuards(PlatformAdminGuard)
  @Header('Cache-Control', 'private, no-store')
  listSites(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
  ) {
    return this.service.listSites(user.id, organizationId);
  }

  @Post(':organizationId/sites')
  @UseGuards(PlatformAdminGuard)
  @Header('Cache-Control', 'private, no-store')
  createSite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
    @Body() body: unknown,
  ) {
    return this.service.createSite(user.id, organizationId, body);
  }

  @Get(':organizationId/sites/:siteId')
  @UseGuards(PlatformAdminGuard)
  @Header('Cache-Control', 'private, no-store')
  getSite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
    @Param('siteId') siteId: string,
  ) {
    return this.service.getSite(user.id, organizationId, siteId);
  }

  @Patch(':organizationId/sites/:siteId')
  @UseGuards(PlatformAdminGuard)
  @Header('Cache-Control', 'private, no-store')
  updateSite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
    @Param('siteId') siteId: string,
    @Body() body: unknown,
  ) {
    return this.service.updateSite(user.id, organizationId, siteId, body);
  }
}
