import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Put, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { organizationHeader } from '../customer-domain/validation/scalars.js';
import { boundedRead } from '../database/read-budget.js';
import { MessageTextsService } from './message-texts.service.js';

@CustomerDomainHttp()
@Controller('message-texts')
export class MessageTextsController {
  constructor(private readonly texts: MessageTextsService) {}

  @Get()
  @CredentialGateInService()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.texts.list(user, () => organizationHeader(organization), budget));
  }

  @Put(':message/:language')
  @CredentialGateInTransaction()
  save(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Param('message') message: unknown,
    @Param('language') language: unknown,
    @Body() body: unknown,
  ) {
    return this.texts.save(user, organization, message, language, body);
  }

  @Delete(':message/:language')
  @CredentialGateInTransaction()
  @HttpCode(204)
  async restore(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Param('message') message: unknown,
    @Param('language') language: unknown,
  ) {
    await this.texts.restore(user, organization, message, language);
  }
}
