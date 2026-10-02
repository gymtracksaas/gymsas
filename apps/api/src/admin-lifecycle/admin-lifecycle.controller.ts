import { Controller, Get, Header, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import { PlatformAdminGuard } from '../platform-admin/platform-admin.guard.js';
import { AdminLifecycleService } from './admin-lifecycle.service.js';

@UseGuards(SupabaseJwtGuard, PlatformAdminGuard)
@Controller('v1/admin/organizations')
export class AdminLifecycleController {
  constructor(private readonly service: AdminLifecycleService) {}

  @Get(':organizationId/readiness')
  @Header('Cache-Control', 'private, no-store')
  getReadiness(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
  ) {
    return this.service.getReadiness(user.id, organizationId);
  }

  @Post(':organizationId/activate')
  @Header('Cache-Control', 'private, no-store')
  activate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
  ) {
    return this.service.activate(user.id, organizationId);
  }

  @Post(':organizationId/suspend')
  @Header('Cache-Control', 'private, no-store')
  suspend(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
  ) {
    return this.service.suspend(user.id, organizationId);
  }
}
