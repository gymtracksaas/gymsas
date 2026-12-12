import { CredentialGateInTransaction } from '../auth/auth.module.js';
import { Body, Controller, Headers, Param, Patch, Post } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { CashCommandService } from './cash-command.service.js';

@CustomerDomainHttp()
@Controller('payments')
export class CashCommandController {
  constructor(private readonly cash: CashCommandService) {}

  @CredentialGateInTransaction()
  @Patch('cash-pin-policy')
  policy(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown, @Body() body: unknown) {
    return this.cash.setPolicy(user, org, body);
  }

  @CredentialGateInTransaction()
  @Post('cash-code')
  configure(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown, @Body() body: unknown) {
    return this.cash.configure(user, org, body);
  }

  @CredentialGateInTransaction()
  @Post()
  collect(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown) {
    return this.cash.collect(user, org, key, body);
  }

  @CredentialGateInTransaction()
  @Post(':id/reversals')
  correct(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown, @Param('id') id: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown) {
    return this.cash.correct(user, org, key, id, body);
  }
}
