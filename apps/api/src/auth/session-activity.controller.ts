import { Controller, Get, Header, HttpCode, Post, UseGuards } from '@nestjs/common';

import type { AuthenticatedUser } from './auth-user.js';
import { CredentialGateInService, CredentialGateInTransaction } from './credential-gate.decorator.js';
import { CurrentUser } from './current-user.decorator.js';
import { SessionActivityService, type SessionActivityResponse } from './session-activity.service.js';
import { SupabaseJwtGuard } from './supabase-jwt.guard.js';

@UseGuards(SupabaseJwtGuard)
@Controller('session')
export class SessionActivityController {
  constructor(private readonly activity: SessionActivityService) {}

  @Get('activity')
  @CredentialGateInService()
  @Header('Cache-Control', 'private, no-store')
  remaining(@CurrentUser() user: AuthenticatedUser): Promise<SessionActivityResponse> {
    return this.activity.remaining(user);
  }

  @Post('activity')
  @HttpCode(200)
  @CredentialGateInTransaction()
  @Header('Cache-Control', 'private, no-store')
  renew(@CurrentUser() user: AuthenticatedUser): Promise<SessionActivityResponse> {
    return this.activity.renew(user);
  }
}
