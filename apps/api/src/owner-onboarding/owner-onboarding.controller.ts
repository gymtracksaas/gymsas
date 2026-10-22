import { Body, Controller, Get, Header, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import { OwnerOnboardingService } from './owner-onboarding.service.js';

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
