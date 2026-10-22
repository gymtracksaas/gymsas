import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CurrentUser } from './current-user.decorator.js';
import { CredentialGateService } from './credential-gate.service.js';
import { SupabaseJwtGuard } from './supabase-jwt.guard.js';
import { SupabaseJwtService } from './supabase-jwt.service.js';

@Module({
  imports: [ConfigModule],
  providers: [SupabaseJwtService, SupabaseJwtGuard, CredentialGateService],
  exports: [SupabaseJwtService, SupabaseJwtGuard, CredentialGateService],
})
export class AuthModule {}

export { CurrentUser };
export { CredentialGateExempt } from './credential-gate.decorator.js';
export { SupabaseJwtGuard } from './supabase-jwt.guard.js';
export { SupabaseJwtService } from './supabase-jwt.service.js';
export {
  CredentialGateService,
  decideGateAccess,
  PASSWORD_CHANGE_REQUIRED_CODE,
  PASSWORD_CHANGE_EXPIRED_CODE,
  CREDENTIAL_REVOKED_CODE,
  SESSION_INVALIDATED_CODE,
} from './credential-gate.service.js';
export type {
  CredentialGateDecision,
  CredentialGateRow,
  CredentialGateState,
} from './credential-gate.service.js';
export type { AuthUser, AuthenticatedUser } from './auth-user.js';
