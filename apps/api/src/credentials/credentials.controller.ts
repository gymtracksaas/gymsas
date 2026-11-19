import {
  Body,
  BadRequestException,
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
 * The guard still verifies the JWT on every route; `@CredentialGateExempt()`
 * skips only the gate denial, and both commands re-read the gate themselves.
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

  @Post('password-change/resume')
  @CredentialGateExempt()
  @Header('Cache-Control', 'private, no-store')
  resume(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    if (body !== undefined && (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 0)) {
      throw new BadRequestException({ statusCode: 400, code: 'INVALID_PASSWORD_CHANGE', message: 'No input is accepted for reconciliation' });
    }
    return this.onboarding.resumePasswordChange(user);
  }
}
