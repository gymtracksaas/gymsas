import { Module } from '@nestjs/common';

import { AuthAdminService } from './auth-admin.service.js';

/**
 * The trusted Auth administration boundary (GYM-78).
 *
 * It is its own module so the server-only secret is read in exactly one
 * place and the adapter is never imported by a customer-facing path.
 */
@Module({
  providers: [AuthAdminService],
  exports: [AuthAdminService],
})
export class AuthAdminModule {}
