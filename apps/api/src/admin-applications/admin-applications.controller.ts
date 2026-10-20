import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { PlatformAdminGuard } from '../platform-admin/platform-admin.guard.js';
import { AdminApplicationsService } from './admin-applications.service.js';
import {
  adminApplicationId,
  adminApplicationPagination,
  adminApplicationStatusFilter,
  adminRejectBody,
} from './admin-applications.validation.js';

/**
 * Platform Admin review of Book a Demo applications.
 *
 * The review routes live under `/admin/applications`, not under the public
 * `/demo-requests` intake path: the public surface stays a single anonymous
 * submission and never gains a read, list or update route.
 *
 * Every input is validated here instead of being coerced: an invalid
 * identifier, status, page window or decision version is a 400, an
 * unauthenticated caller is a 401, a caller without current Platform Admin
 * eligibility is a 403, a genuinely missing application is a 404 and a stale
 * or already decided application is a 409.
 */
@UseGuards(SupabaseJwtGuard, PlatformAdminGuard)
@Controller('admin/applications')
export class AdminApplicationsController {
  constructor(private readonly service: AdminApplicationsService) {}

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: { status?: unknown; limit?: unknown; offset?: unknown },
  ) {
    const status = adminApplicationStatusFilter(query.status);
    const { limit, offset } = adminApplicationPagination(query);
    return this.service.list(user.id, status, limit, offset);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.service.get(user.id, adminApplicationId(id));
  }

  @Post(':id/reject')
  reject(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const { decisionVersion } = adminRejectBody(body);
    return this.service.reject(user.id, adminApplicationId(id), decisionVersion);
  }
}
