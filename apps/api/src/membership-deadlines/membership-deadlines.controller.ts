import { Readable } from 'node:stream';
import { Body, Controller, Get, Headers, Param, Post, Req, StreamableFile } from '@nestjs/common';
import { organizationHeader } from '../customer-domain/validation/scalars.js';
import { RenewalService } from './renewal.service.js';
import { deadlinesCsvChunks } from './deadlines-csv.js';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CredentialGateExempt } from '../auth/auth.module.js';
import { CustomerDomainHttp, invalidRequest, pagination, queryRecord, rawCustomerQuery, uuid } from '../customer-domain/index.js';
import { MembershipDeadlinesService, type DeadlineFilters } from './membership-deadlines.service.js';

function deadlineFilters(query: Record<string, string>): DeadlineFilters {
  const view = query.view ?? 'today';
  if (view !== 'today' && view !== 'upcoming' && view !== 'overdue' && view !== 'expired') invalidRequest();
  return { view, siteId: query.siteId === undefined ? undefined : uuid(query.siteId) };
}

@CustomerDomainHttp()
@Controller('membership-deadlines')
export class MembershipDeadlinesController {
  constructor(private readonly deadlines: MembershipDeadlinesService, private readonly renewals: RenewalService) {}

  @Get(':id/renewal')
  @CredentialGateExempt()
  options(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown, @Param('id') id: unknown) {
    return this.renewals.optionsForRequest(user, () => ({
      organizationId: organizationHeader(org),
      id: uuid(id),
    }));
  }

  @Post(':id/renewal')
  renew(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown, @Param('id') id: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown) {
    return this.renewals.renew(user, organizationHeader(org), uuid(id), body, key);
  }

  @Get()
  @CredentialGateExempt()
  list(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organization: unknown, @Req() request: Request) {
    return this.deadlines.listForRequest(user, () => {
      const query = queryRecord(rawCustomerQuery(request.originalUrl), ['view', 'siteId', 'offset', 'limit']);
      const filters = deadlineFilters(query);
      const page = pagination(query);
      return { organizationId: organizationHeader(organization), filters, page };
    });
  }

  @Get('export')
  @CredentialGateExempt()
  async export(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organization: unknown, @Req() request: Request) {
    const rows = await this.deadlines.exportForRequest(user, () => {
      const query = queryRecord(rawCustomerQuery(request.originalUrl), ['view', 'siteId']);
      const filters = deadlineFilters(query);
      return { organizationId: organizationHeader(organization), filters };
    });
    return new StreamableFile(Readable.from(deadlinesCsvChunks(rows), { objectMode: false, highWaterMark: 64 * 1024 }), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="gymtrack-echeances.csv"',
    });
  }
}
