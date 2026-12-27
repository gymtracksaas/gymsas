import { Controller, Get, Header, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Response } from 'express';

import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService } from '../auth/credential-gate.decorator.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainExceptionFilter } from '../customer-domain/errors/customer-domain.filter.js';

import type {
  MeContextResponse,
} from './me-context.types.js';
import { boundedRead } from '../database/read-budget.js';
import { MeService } from './me.service.js';

@UseGuards(SupabaseJwtGuard)
@Controller('v1/me')
export class MeController {
  constructor(private readonly meService: MeService) {}

  @Get('context')
  @CredentialGateInService()
  @UseFilters(CustomerDomainExceptionFilter)
  @Header('Cache-Control', 'private, no-store')
  getContext(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MeContextResponse> {
    return boundedRead(response, (budget) => this.meService.getContext(user, budget));
  }
}
