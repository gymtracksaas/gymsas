import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Put, Req, Res } from '@nestjs/common';
import type { Request } from 'express';
import type { Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { queryRecord, rawCustomerQuery } from '../customer-domain/validation/query.js';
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
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.texts.list(user, () => {
      const query = queryRecord(rawCustomerQuery(request.originalUrl), ['include']);
      if (query.include !== undefined && query.include !== 'closure') invalidRequest();
      return { organizationId: organizationHeader(organization), includeClosure: query.include === 'closure' };
    }, budget));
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
