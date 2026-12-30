import { Body, Controller, Get, Header, Param, Post, UseFilters, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService } from '../auth/auth.module.js';
import { CredentialGateReadFilter } from '../auth/credential-gate-read.filter.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import { AdminLifecycleService } from './admin-lifecycle.service.js';

@UseGuards(SupabaseJwtGuard)
@CredentialGateInService()
@UseFilters(CredentialGateReadFilter)
@Controller('v1/admin/organizations')
export class AdminLifecycleController {
  constructor(private readonly service: AdminLifecycleService) {}

  @Get(':organizationId/readiness')
  @Header('Cache-Control', 'private, no-store')
  getReadiness(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
  ) {
    return this.service.getReadiness(user, organizationId);
  }

  @Post(':organizationId/activate')
  @Header('Cache-Control', 'private, no-store')
  activate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
    @Body() raw: unknown,
  ) {
    return this.service.activate(user, organizationId, raw);
  }

  @Post(':organizationId/suspend')
  @Header('Cache-Control', 'private, no-store')
  suspend(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
    @Body() raw: unknown,
  ) {
    return this.service.suspend(user, organizationId, raw);
  }
}
