import { CredentialGateInTransaction } from '../auth/auth.module.js';
import { Body, Controller, Headers, HttpStatus, Param, Patch, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { CashCommandService } from './cash-command.service.js';
import { isMembershipChanged } from '../memberships/membership-creation.js';
import { isQuoteChanged } from './quote.js';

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
  async collect(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const answer = await this.cash.collect(user, org, key, body);
    if (isQuoteChanged(answer)) response.status(HttpStatus.OK);
    return answer;
  }

  @CredentialGateInTransaction()
  @Post('insurance')
  async collectInsurance(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const answer = await this.cash.collectInsurance(user, org, key, body);
    if (!('receipt' in answer)) response.status(HttpStatus.OK);
    return answer;
  }

  @CredentialGateInTransaction()
  @Post('fees')
  async collectFees(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const answer = await this.cash.collectFees(user, org, key, body);
    if (!('receipt' in answer)) response.status(HttpStatus.OK);
    return answer;
  }

  @CredentialGateInTransaction()
  @Post(':id/reversals')
  correct(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown, @Param('id') id: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown) {
    return this.cash.correct(user, org, key, id, body);
  }

  @CredentialGateInTransaction()
  @Post(':id/returns')
  giveBack(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown, @Param('id') id: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown) {
    return this.cash.giveBack(user, org, key, id, body);
  }

  @CredentialGateInTransaction()
  @Post(':id/replacements')
  async replace(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown, @Param('id') id: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const answer = await this.cash.replace(user, org, key, id, body);
    if (isMembershipChanged(answer)) response.status(HttpStatus.OK);
    return answer;
  }
}
