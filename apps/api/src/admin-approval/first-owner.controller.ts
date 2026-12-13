import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import { PlatformAdminGuard } from '../platform-admin/platform-admin.guard.js';
import { AdminApprovalService } from './admin-approval.service.js';

@UseGuards(SupabaseJwtGuard, PlatformAdminGuard)
@Controller('admin/organizations/:organizationId/first-owner')
export class FirstOwnerController {
  constructor(private readonly approval: AdminApprovalService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  status(@CurrentUser() user: AuthenticatedUser, @Param('organizationId', ParseUUIDPipe) id: string) {
    return this.approval.getFirstOwner(user.id, id);
  }

  @Post()
  @Header('Cache-Control', 'private, no-store')
  create(@CurrentUser() user: AuthenticatedUser, @Param('organizationId', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.approval.createFirstOwner(user.id, id, body);
  }

  @Post('retry')
  @Header('Cache-Control', 'private, no-store')
  retry(@CurrentUser() user: AuthenticatedUser, @Param('organizationId', ParseUUIDPipe) id: string) {
    return this.approval.retryFirstOwner(user.id, id);
  }

  @Post('reissue')
  @Header('Cache-Control', 'private, no-store')
  reissue(@CurrentUser() user: AuthenticatedUser, @Param('organizationId', ParseUUIDPipe) id: string) {
    return this.approval.reissueFirstOwner(user.id, id);
  }
}
