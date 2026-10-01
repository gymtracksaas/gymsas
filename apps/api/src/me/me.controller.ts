import { Controller, Get, Header, UseGuards } from '@nestjs/common';

import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';

import type {
  AuthenticatedUser,
  MeContextResponse,
} from './me-context.types.js';
import { MeService } from './me.service.js';

/**
 * GET /v1/me/context — live user access context (rendering summary).
 *
 * Guarded by SupabaseJwtGuard: missing/invalid identity is rejected with 401
 * before this handler runs. A valid identity with no staff memberships gets
 * 200 with `organizations: []` (never 401/403). Existing health/root routes
 * on AppController are untouched.
 *
 * NOTE: MeModule is wired into AppModule by the integration-contracts
 * branch (Agent 6) on feat/auth-role-dashboard-wave1.
 */
@UseGuards(SupabaseJwtGuard)
@Controller('v1/me')
export class MeController {
  constructor(private readonly meService: MeService) {}

  @Get('context')
  @Header('Cache-Control', 'private, no-store')
  getContext(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<MeContextResponse> {
    return this.meService.getContext(user);
  }
}
