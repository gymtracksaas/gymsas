import { Body, Controller, Get, Header, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { PlatformAdminGuard } from '../metadata/platform-admin.guard.js';
import { OrganizationsService } from './organizations.service.js';

@Controller('organizations')
@UseGuards(SupabaseJwtGuard)
export class OrganizationsController {
  constructor(private readonly service: OrganizationsService) {}

  @Post()
  @UseGuards(PlatformAdminGuard)
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.service.create(user.id, body);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  findAll(@CurrentUser() user: AuthenticatedUser) {
    return this.service.findAll(user.id);
  }

  @Get(':organizationId')
  @Header('Cache-Control', 'private, no-store')
  findById(@CurrentUser() user: AuthenticatedUser, @Param('organizationId') id: string) {
    return this.service.findById(user.id, id);
  }

  @Patch(':organizationId')
  @UseGuards(PlatformAdminGuard)
  update(@CurrentUser() user: AuthenticatedUser, @Param('organizationId') id: string, @Body() body: unknown) {
    return this.service.update(user.id, id, body);
  }
}
