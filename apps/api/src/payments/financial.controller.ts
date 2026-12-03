import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateExempt } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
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
import { createPeriod, financialQuery, paymentsQuery, idempotencyKey } from './validation.js';

@CustomerDomainHttp()
@Controller('membership-periods')
export class MembershipPeriodsController {
  constructor(
    private readonly reads: FinancialReadService,
    private readonly writes: FinancialWriteService,
  ) {}

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Req() request: Request,
  ) {
    return this.reads.periods(
      user,
      organizationHeader(org),
      financialQuery(rawCustomerQuery(request.originalUrl)),
    );
  }

  @Get(':id')
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Param('id') id: unknown,
  ) {
    return this.reads.period(user, organizationHeader(org), uuid(id));
  }

  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Headers('idempotency-key') key: unknown,
    @Body() body: unknown,
  ) {
    return this.writes.period(
      user,
      organizationHeader(org),
      idempotencyKey(key),
      createPeriod(body),
    );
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
  ) {
    return this.reads.paymentsForRequest(user, () => ({
      organizationId: organizationHeader(org),
      query: paymentsQuery(rawCustomerQuery(request.originalUrl)),
    }));
  }

  @Get('summary')
  summary(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Req() request: Request,
  ) {
    queryRecord(rawCustomerQuery(request.originalUrl), []);
    return this.reads.summary(user, organizationHeader(org));
  }

  @Get(':id')
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Param('id') id: unknown,
  ) {
    return this.reads.payment(user, organizationHeader(org), uuid(id));
  }
}
