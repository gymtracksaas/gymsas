import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CurrentUser } from './current-user.decorator.js';
import { SupabaseJwtGuard } from './supabase-jwt.guard.js';
import { SupabaseJwtService } from './supabase-jwt.service.js';

@Module({
  imports: [ConfigModule],
  providers: [SupabaseJwtService, SupabaseJwtGuard],
  exports: [SupabaseJwtService, SupabaseJwtGuard],
})
export class AuthModule {}

export { CurrentUser };
export { SupabaseJwtGuard } from './supabase-jwt.guard.js';
export { SupabaseJwtService } from './supabase-jwt.service.js';
export type { AuthUser, AuthenticatedUser } from './auth-user.js';
