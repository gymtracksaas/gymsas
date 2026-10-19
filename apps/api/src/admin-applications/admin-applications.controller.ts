import {
  BadRequestException,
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

@UseGuards(SupabaseJwtGuard, PlatformAdminGuard)
@Controller('demo-requests')
export class AdminApplicationsController {
  constructor(private readonly service: AdminApplicationsService) {}

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query('status') status?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const normalizedStatus = status ?? 'pending';
    const allowed = new Set(['pending', 'rejected', 'approved', 'all']);
    if (!allowed.has(normalizedStatus)) {
      throw new BadRequestException('Invalid status');
    }
    const limit = Math.min(Math.max(Number(limitRaw ?? 20) || 20, 1), 100);
    const offset = Math.max(Number(offsetRaw ?? 0) || 0, 0);
    return this.service.list(user.id, normalizedStatus, limit, offset);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.service.get(user.id, id);
  }

  @Post(':id/reject')
  reject(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const raw =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    const versionCandidate =
      raw.decisionVersion ?? raw.expectedDecisionVersion;
    const expectedDecisionVersion =
      typeof versionCandidate === 'number' ? versionCandidate : undefined;
    return this.service.reject(user.id, id, expectedDecisionVersion);
  }
}
