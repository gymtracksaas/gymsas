import { Controller, Get, Header, UseGuards } from '@nestjs/common';

import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateExempt } from '../auth/credential-gate.decorator.js';
import { CurrentUser } from '../auth/current-user.decorator.js';

import type {
  MeContextResponse,
} from './me-context.types.js';
import { MeService } from './me.service.js';

@UseGuards(SupabaseJwtGuard)
@Controller('v1/me')
export class MeController {
  constructor(private readonly meService: MeService) {}

  @Get('context')
  @CredentialGateExempt()
  @Header('Cache-Control', 'private, no-store')
  getContext(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<MeContextResponse> {
    return this.meService.getContext(user);
  }
}
