import { Body, Controller, Get, Header, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateExempt } from '../auth/credential-gate.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import { OwnerOnboardingService } from './owner-onboarding.service.js';

// Setup is allowed while business access is closed. The service rechecks
// credential generation/cutoff; the command validates Owner provenance live.
@CredentialGateExempt()
@UseGuards(SupabaseJwtGuard)
@Controller('owner/onboarding/first-site')
export class OwnerOnboardingController {
  constructor(private readonly onboarding: OwnerOnboardingService) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  status(@CurrentUser() user: AuthenticatedUser) {
    return this.onboarding.status(user);
  }
  @Post()
  @Header('Cache-Control', 'private, no-store')
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.onboarding.create(user, body);
  }
}
