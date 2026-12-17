import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateExempt, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { boundedRead } from '../database/read-budget.js';
import {
  organizationHeader,
  uuid,
} from '../customer-domain/validation/scalars.js';
import {
  queryRecord,
  rawCustomerQuery,
} from '../customer-domain/validation/query.js';
import { FinancialReadService } from './financial-read.service.js';
import { FinancialWriteService } from './financial-write.service.js';
import { financialQuery, paymentsQuery } from './validation.js';

@CustomerDomainHttp()
@Controller('membership-periods')
export class MembershipPeriodsController {
  constructor(
    private readonly reads: FinancialReadService,
    private readonly writes: FinancialWriteService,
  ) {}

  @Get()
  @CredentialGateExempt()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Req() request: Request,
  ) {
    return this.reads.periodsForRequest(user, () => ({
      organizationId: organizationHeader(org),
      query: financialQuery(rawCustomerQuery(request.originalUrl)),
    }));
  }

  @Get(':id')
  @CredentialGateExempt()
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Param('id') id: unknown,
  ) {
    return this.reads.periodForRequest(user, () => ({
      organizationId: organizationHeader(org),
      id: uuid(id),
    }));
  }

  @Get(':id/checkout')
  @CredentialGateExempt()
  checkout(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Param('id') id: unknown,
  ) {
    return this.reads.periodForRequest(user, () => ({
      organizationId: organizationHeader(org),
      id: uuid(id),
    }), true);
  }

  @CredentialGateInTransaction()
  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Headers('idempotency-key') key: unknown,
    @Body() body: unknown,
  ) {
    return this.writes.period(user, org, key, body);
  }
}

@CustomerDomainHttp()
@Controller('payments')
export class PaymentsController {
  constructor(private readonly reads: FinancialReadService) {}

  @Get()
  @CredentialGateExempt()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reads.paymentsForRequest(user, () => ({
      organizationId: organizationHeader(org),
      query: paymentsQuery(rawCustomerQuery(request.originalUrl)),
    }), budget));
  }

  @Get('summary')
  @CredentialGateExempt()
  summary(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Req() request: Request,
  ) {
    return this.reads.summaryForRequest(user, () => {
      queryRecord(rawCustomerQuery(request.originalUrl), []);
      return organizationHeader(org);
    });
  }

  @Get(':id')
  @CredentialGateExempt()
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Param('id') id: unknown,
  ) {
    return this.reads.paymentForRequest(user, () => ({
      organizationId: organizationHeader(org),
      id: uuid(id),
    }));
  }
}
