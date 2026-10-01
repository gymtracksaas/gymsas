import { Body, Controller, Get, Header, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { PlatformAdminGuard } from '../metadata/platform-admin.guard.js';
import { SitesService } from './sites.service.js';

@Controller('organizations/:organizationId/sites')
@UseGuards(SupabaseJwtGuard)
export class SitesController {
  constructor(private readonly service: SitesService) {}

  @Post()
  @UseGuards(PlatformAdminGuard)
  create(@CurrentUser() user: AuthenticatedUser, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.service.create(user.id, orgId, body);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  findAll(@CurrentUser() user: AuthenticatedUser, @Param('organizationId') orgId: string) {
    return this.service.findAll(user.id, orgId);
  }

  @Get(':siteId')
  @Header('Cache-Control', 'private, no-store')
  findById(@CurrentUser() user: AuthenticatedUser, @Param('organizationId') orgId: string,
    @Param('siteId') siteId: string) {
    return this.service.findById(user.id, orgId, siteId);
  }

  @Patch(':siteId')
  @UseGuards(PlatformAdminGuard)
  update(@CurrentUser() user: AuthenticatedUser, @Param('organizationId') orgId: string,
    @Param('siteId') siteId: string, @Body() body: unknown) {
    return this.service.update(user.id, orgId, siteId, body);
  }
}
