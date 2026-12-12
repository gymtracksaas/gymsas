import {
  applyDecorators,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { CredentialGatePrecedenceInterceptor } from '../../auth/credential-gate-precedence.interceptor.js';
import { SupabaseJwtGuard } from '../../auth/supabase-jwt.guard.js';
import { CustomerDomainExceptionFilter } from '../errors/customer-domain.filter.js';
import { CustomerCacheInterceptor } from './customer-cache.interceptor.js';

// Apply to future customer controllers; CurrentUser supplies the verified identity.
export function CustomerDomainHttp() {
  return applyDecorators(
    UseGuards(SupabaseJwtGuard),
    UseFilters(CustomerDomainExceptionFilter),
    UseInterceptors(CustomerCacheInterceptor, CredentialGatePrecedenceInterceptor),
  );
}
