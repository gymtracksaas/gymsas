import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CurrentUser } from './current-user.decorator.js';
import { CredentialGateService } from './credential-gate.service.js';
import { SupabaseJwtGuard } from './supabase-jwt.guard.js';
import { SupabaseJwtService } from './supabase-jwt.service.js';
import { SessionActivityController } from './session-activity.controller.js';
import { SessionActivityService } from './session-activity.service.js';

@Module({
  imports: [ConfigModule],
  controllers: [SessionActivityController],
  providers: [SupabaseJwtService, SupabaseJwtGuard, CredentialGateService, SessionActivityService],
  exports: [SupabaseJwtService, SupabaseJwtGuard, CredentialGateService],
})
export class AuthModule {}

export { CurrentUser };
export { CredentialGateInService, CredentialGateInTransaction } from './credential-gate.decorator.js';
export type {
  CredentialGateDecision,
  CredentialGateRow,
  CredentialGateState,
} from './credential-gate.service.js';
export type { AuthUser, AuthenticatedUser } from './auth-user.js';
