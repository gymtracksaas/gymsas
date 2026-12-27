import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CurrentUser } from './current-user.decorator.js';
import { CredentialGateService } from './credential-gate.service.js';
import { SupabaseJwtGuard } from './supabase-jwt.guard.js';
import { SupabaseJwtService } from './supabase-jwt.service.js';
import { SessionTimeoutService } from './session-timeout.service.js';

@Module({
  imports: [ConfigModule],
  providers: [SupabaseJwtService, SupabaseJwtGuard, CredentialGateService, SessionTimeoutService],
  exports: [SupabaseJwtService, SupabaseJwtGuard, CredentialGateService, SessionTimeoutService],
})
export class AuthModule {}

export { CurrentUser };
export { CredentialGateExempt, CredentialGateInTransaction } from './credential-gate.decorator.js';
export type {
  CredentialGateDecision,
  CredentialGateRow,
  CredentialGateState,
} from './credential-gate.service.js';
export type { AuthUser, AuthenticatedUser } from './auth-user.js';
