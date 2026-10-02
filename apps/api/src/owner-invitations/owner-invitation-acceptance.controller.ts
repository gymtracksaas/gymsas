import {
  BadRequestException,
  Body,
  Controller,
  Header,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { OwnerInvitationAcceptanceService } from './owner-invitation-acceptance.service.js';

function bearerToken(request: Request): string {
  const value = request.headers.authorization;
  const match = typeof value === 'string' ? value.match(/^Bearer\s+(.+)$/i) : null;
  const token = match?.[1]?.trim();
  if (!token) throw new BadRequestException('Not authenticated');
  return token;
}

function requestToken(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('Invalid request body');
  }
  const record = body as Record<string, unknown>;
  if (Object.keys(record).length !== 1 || !('token' in record)) {
    throw new BadRequestException('Only token is supported');
  }
  return record.token;
}

@UseGuards(SupabaseJwtGuard)
@Controller('v1/staff-invitations')
export class OwnerInvitationAcceptanceController {
  constructor(private readonly service: OwnerInvitationAcceptanceService) {}

  @Post('resolve')
  @Header('Cache-Control', 'private, no-store')
  resolve(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Body() body: unknown,
  ) {
    return this.service.resolve(
      bearerToken(request),
      user.id,
      requestToken(body),
    );
  }

  @Post('accept')
  @Header('Cache-Control', 'private, no-store')
  accept(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Body() body: unknown,
  ) {
    return this.service.accept(
      bearerToken(request),
      user.id,
      requestToken(body),
    );
  }
}
