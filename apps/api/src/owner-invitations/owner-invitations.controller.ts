import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { PlatformAdminGuard } from '../platform-admin/platform-admin.guard.js';
import { OwnerInvitationsService } from './owner-invitations.service.js';

@UseGuards(SupabaseJwtGuard, PlatformAdminGuard)
@Controller('v1/admin')
export class OwnerInvitationsController {
  constructor(private readonly service: OwnerInvitationsService) {}

  @Get('organizations/:organizationId/owner-invitations')
  @Header('Cache-Control', 'private, no-store')
  listPending(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
  ) {
    return this.service.listPending(user.id, organizationId);
  }

  @Post('organizations/:organizationId/owner-invitations')
  @Header('Cache-Control', 'private, no-store')
  issueOrReplace(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
    @Body() body: unknown,
  ) {
    return this.service.issueOrReplace(user.id, organizationId, body);
  }

  @Post('owner-invitations/:invitationId/revoke')
  @Header('Cache-Control', 'private, no-store')
  revoke(
    @CurrentUser() user: AuthenticatedUser,
    @Param('invitationId') invitationId: string,
  ) {
    return this.service.revoke(user.id, invitationId);
  }
}
