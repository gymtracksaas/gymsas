import { Readable } from 'node:stream';
import { Controller, Get, Headers, Req, StreamableFile } from '@nestjs/common';
import { deadlinesCsvChunks } from './deadlines-csv.js';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp, invalidRequest, pagination, queryRecord, rawCustomerQuery, uuid } from '../customer-domain/index.js';
import { MembershipDeadlinesService, type DeadlineFilters } from './membership-deadlines.service.js';

function deadlineFilters(query: Record<string, string>): DeadlineFilters {
  const view = query.view ?? 'today';
  if (view !== 'today' && view !== 'upcoming' && view !== 'overdue') invalidRequest();
  return { view, siteId: query.siteId === undefined ? undefined : uuid(query.siteId) };
}

@CustomerDomainHttp()
@Controller('membership-deadlines')
export class MembershipDeadlinesController {
  constructor(private readonly deadlines: MembershipDeadlinesService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organization: unknown, @Req() request: Request) {
    const query = queryRecord(rawCustomerQuery(request.originalUrl), ['view', 'siteId', 'offset', 'limit']);
    return this.deadlines.list(user, organization, deadlineFilters(query), pagination(query));
  }

  @Get('export')
  async export(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organization: unknown, @Req() request: Request) {
    const query = queryRecord(rawCustomerQuery(request.originalUrl), ['view', 'siteId']);
    const rows = await this.deadlines.export(user, organization, deadlineFilters(query));
    return new StreamableFile(Readable.from(deadlinesCsvChunks(rows), { objectMode: false, highWaterMark: 64 * 1024 }), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="gymtrack-echeances.csv"',
    });
  }
}
