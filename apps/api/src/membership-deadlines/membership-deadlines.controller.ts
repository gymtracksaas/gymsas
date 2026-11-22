import { Controller, Get, Headers, Req } from '@nestjs/common';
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
  export(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organization: unknown, @Req() request: Request) {
    const query = queryRecord(rawCustomerQuery(request.originalUrl), ['view', 'siteId']);
    return this.deadlines.export(user, organization, deadlineFilters(query));
  }
}
