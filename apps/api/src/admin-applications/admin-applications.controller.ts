import { CredentialGateReadFilter } from '../auth/credential-gate-read.filter.js';
import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CredentialGateExempt } from '../auth/auth.module.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { PlatformAdminGuard } from '../platform-admin/platform-admin.guard.js';
import { AdminApplicationsService } from './admin-applications.service.js';
import {
  adminApplicationId,
  adminRejectBody,
} from './admin-applications.validation.js';

@UseGuards(SupabaseJwtGuard)
@Controller('admin/applications')
export class AdminApplicationsController {
  constructor(private readonly service: AdminApplicationsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @CredentialGateExempt()
  @UseFilters(CredentialGateReadFilter)
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: { status?: unknown; limit?: unknown; offset?: unknown },
  ) {
    return this.service.list(user, query);
  }

  @Get(':id')
  @UseGuards(PlatformAdminGuard)
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.service.get(user.id, adminApplicationId(id));
  }

  @Post(':id/reject')
  @UseGuards(PlatformAdminGuard)
  reject(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const { decisionVersion } = adminRejectBody(body);
    return this.service.reject(user.id, adminApplicationId(id), decisionVersion);
  }
}
