import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Post,
  UseGuards,
} from '@nestjs/common';

import { CurrentUser } from '../auth/current-user.decorator.js';
import { CredentialGateExempt } from '../auth/credential-gate.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import { extractBearerToken } from '../auth/supabase-jwt.guard.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import {
  CredentialOnboardingService,
} from './credential-onboarding.service.js';

/**
 * The only authenticated routes reachable while the credential gate is set
 * (GYM-79).
 *
 * The guard still verifies the JWT on both routes; `@CredentialGateExempt()`
 * skips only the gate denial, and the change command re-reads the gate itself.
 * No business, Admin or context route is exempted.
 */
@UseGuards(SupabaseJwtGuard)
@Controller('v1/me')
export class CredentialsController {
  constructor(private readonly onboarding: CredentialOnboardingService) {}

  @Get('onboarding')
  @CredentialGateExempt()
  @Header('Cache-Control', 'private, no-store')
  status(@CurrentUser() user: AuthenticatedUser) {
    return this.onboarding.getStatus(user);
  }

  @Post('password-change')
  @CredentialGateExempt()
  @Header('Cache-Control', 'private, no-store')
  change(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: unknown,
  ) {
    return this.onboarding.changePassword(
      user,
      extractBearerToken(authorization),
      body,
    );
  }
}
