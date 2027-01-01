import { Body, Controller, Get, Headers, HttpCode, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { boundedRead } from '../database/read-budget.js';
import { MonthlyReportService } from './monthly-report.service.js';

@CustomerDomainHttp()
@Controller('monthly-report')
export class MonthlyReportController {
  constructor(private readonly reports: MonthlyReportService) {}

  @Get()
  @CredentialGateInService()
  read(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Query('month') month: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reports.read(user, organization, month, budget));
  }

  @Get('list')
  @CredentialGateInService()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reports.list(user, organization, query, budget));
  }

  @Post('file')
  @HttpCode(200)
  @CredentialGateInTransaction()
  async file(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { bytes, format, month } = await boundedRead(response, (budget) => this.reports.file(user, organization, body, budget));
    return new StreamableFile(bytes, {
      type: format === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8',
      disposition: `attachment; filename="gymtrack-rapport-${month}.${format}"`,
      length: bytes.length,
    });
  }
}
