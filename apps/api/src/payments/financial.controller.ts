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
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { boundedRead, ReadDeadlineExceeded } from '../database/read-budget.js';
import {
  organizationHeader,
  uuid,
} from '../customer-domain/validation/scalars.js';
import {
  queryRecord,
  rawCustomerQuery,
} from '../customer-domain/validation/query.js';
import { StreamWorkspaceProjection } from '../me/selected-workspace.js';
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
  @CredentialGateInService()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reads.periodsForRequest(user, () => ({
      organizationId: organizationHeader(org),
      query: financialQuery(rawCustomerQuery(request.originalUrl)),
    }), budget));
  }

  @Get(':id')
  @CredentialGateInService()
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Param('id') id: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reads.periodForRequest(user, () => ({
      organizationId: organizationHeader(org),
      id: uuid(id),
    }), false, budget));
  }

  @Get(':id/checkout')
  @CredentialGateInService()
  checkout(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Param('id') id: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reads.periodForRequest(user, () => ({
      organizationId: organizationHeader(org),
      id: uuid(id),
    }), true, budget));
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
  @CredentialGateInService()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const lane = new URLSearchParams(request.originalUrl.split('?')[1] ?? '').get('view') === 'ledger' ? 'heavy' : 'light';
    return boundedRead(response, (budget) => this.reads.paymentsForRequest(user, () => ({
      organizationId: organizationHeader(org),
      query: paymentsQuery(rawCustomerQuery(request.originalUrl)),
    }), { ...budget, lane }));
  }

  @Get('ledger-stream')
  @StreamWorkspaceProjection()
  @CredentialGateInService()
  async ledgerStream(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    try {
      await boundedRead(response, async (budget) => {
        const closePublishedStream = () => {
          if (response.headersSent && !response.writableEnded) response.destroy();
        };
        budget.signal.addEventListener('abort', closePublishedStream, { once: true });
        try {
          const ledger = await this.reads.paymentsForRequest(user, () => ({
            organizationId: organizationHeader(org),
            query: paymentsQuery(rawCustomerQuery(request.originalUrl)),
          }), budget, (workspace) => {
            budget.signal.throwIfAborted();
            response.status(200).set({
              'Content-Type': 'application/x-ndjson',
              'X-Accel-Buffering': 'no',
              'Cache-Control': 'private, no-store, no-transform',
            });
            response.write(JSON.stringify({ workspace }) + '\n');
          });
          budget.signal.throwIfAborted();
          response.end(JSON.stringify({ ledger }) + '\n');
        } finally {
          budget.signal.removeEventListener('abort', closePublishedStream);
        }
      });
    } catch (error) {
      if (response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof ReadDeadlineExceeded) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
      throw error;
    }
  }

  @Get('summary')
  @CredentialGateInService()
  summary(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reads.summaryForRequest(user, () => {
      queryRecord(rawCustomerQuery(request.originalUrl), []);
      return organizationHeader(org);
    }, { ...budget, lane: 'heavy' }));
  }

  @Get(':id/correction')
  @CredentialGateInService()
  correction(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Param('id') id: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reads.correctionForRequest(user, () => ({
      organizationId: organizationHeader(org),
      id: uuid(id),
    }), budget));
  }

  @Get(':id')
  @CredentialGateInService()
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Param('id') id: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reads.paymentForRequest(user, () => ({
      organizationId: organizationHeader(org),
      id: uuid(id),
    }), budget));
  }
}
