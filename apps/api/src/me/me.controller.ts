import { Controller, Get, UseGuards } from '@nestjs/common';

// @ts-ignore: provided by Agent 2 (feat/auth-wave1-api-jwt) at
// src/auth/supabase-jwt.guard.js. ts-ignore keeps this module compilable
// standalone; Agent 6 removes the comment once the file lands.
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
// @ts-ignore: provided by Agent 2 (feat/auth-wave1-api-jwt) at
// src/auth/current-user.decorator.js. Expected to return { id, email? }
// where id is the verified Supabase auth user id.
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
 * NOTE: MeModule is NOT wired into AppModule here — module wiring is owned
 * by Agent 6 (integration) to avoid cross-agent conflicts in app.module.ts.
 */
@UseGuards(SupabaseJwtGuard)
@Controller('v1/me')
export class MeController {
  constructor(private readonly meService: MeService) {}

  @Get('context')
  getContext(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<MeContextResponse> {
    return this.meService.getContext(user);
  }
}
