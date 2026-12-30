import { Controller, Get, Headers, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { rawCustomerQuery } from '../customer-domain/validation/query.js';
import { boundedRead } from '../database/read-budget.js';
import { ReceiptSearchService } from './receipt-search.js';

@CustomerDomainHttp()
@Controller('receipts')
export class ReceiptSearchController {
  constructor(private readonly receipts: ReceiptSearchService) {}

  @Get()
  @CredentialGateInService()
  search(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown,
    @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, budget => this.receipts.search(user, org, () => rawCustomerQuery(request.originalUrl), budget));
  }
}
