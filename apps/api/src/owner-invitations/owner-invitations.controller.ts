import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CredentialGateInService } from '../auth/auth.module.js';
import { CredentialGateReadFilter } from '../auth/credential-gate-read.filter.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { OwnerInvitationsService } from './owner-invitations.service.js';

@UseGuards(SupabaseJwtGuard)
@CredentialGateInService()
@UseFilters(CredentialGateReadFilter)
@Controller('v1/admin')
export class OwnerInvitationsController {
  constructor(private readonly service: OwnerInvitationsService) {}

  @Get('organizations/:organizationId/owner-invitations')
  @Header('Cache-Control', 'private, no-store')
  listPending(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
  ) {
    return this.service.listPending(user, organizationId);
  }

  @Post('organizations/:organizationId/owner-invitations')
  @Header('Cache-Control', 'private, no-store')
  issueOrReplace(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: string,
    @Body() body: unknown,
  ) {
    return this.service.issueOrReplace(user, organizationId, body);
  }

  @Post('owner-invitations/:invitationId/revoke')
  @Header('Cache-Control', 'private, no-store')
  revoke(
    @CurrentUser() user: AuthenticatedUser,
    @Param('invitationId') invitationId: string,
  ) {
    return this.service.revoke(user, invitationId);
  }
}
