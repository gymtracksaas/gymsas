import { Readable } from 'node:stream';
import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req, Res, StreamableFile } from '@nestjs/common';
import { enumValue, organizationHeader } from '../customer-domain/validation/scalars.js';
import { RenewalService } from './renewal.service.js';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CustomerDomainHttp, invalidRequest, pagination, queryRecord, rawCustomerQuery, uuid } from '../customer-domain/index.js';
import { boundedRead, EXPORT_READ_LIMITS } from '../database/read-budget.js';
import { isMembershipChanged } from '../memberships/membership-creation.js';
import { DEADLINE_VIEWS, LATE_RANGES, RENEWAL_ENDS, type DeadlineFilters } from './deadline-views.js';
import { MembershipDeadlinesService } from './membership-deadlines.service.js';
import { messageCheckInput } from './message-check.js';
import { REMINDER_STATE_QUERY, reminderStateInput } from './reminder-queue.js';

const FILTER_QUERY = ['view', 'siteId', 'late', 'ends'];

function deadlineFilters(query: Record<string, string>): DeadlineFilters {
  const view = enumValue(DEADLINE_VIEWS)(query.view ?? 'today');
  if ((query.late !== undefined && view !== 'unpaid') || (query.ends !== undefined && view !== 'renewal')) invalidRequest();
  return {
    view,
    siteId: query.siteId === undefined ? undefined : uuid(query.siteId),
    late: query.late === undefined ? undefined : enumValue(LATE_RANGES)(query.late),
    ends: query.ends === undefined ? undefined : enumValue(RENEWAL_ENDS)(query.ends),
  };
}

@CustomerDomainHttp()
@Controller('membership-deadlines')
export class MembershipDeadlinesController {
  constructor(private readonly deadlines: MembershipDeadlinesService, private readonly renewals: RenewalService) {}

  @Get('reminder-queue')
  @CredentialGateInService()
  reminderQueue(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organization: unknown, @Req() request: Request,
    @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, (budget) => this.deadlines.reminderQueueForRequest(user, () => {
      const filters = deadlineFilters(queryRecord(rawCustomerQuery(request.originalUrl), FILTER_QUERY));
      return { organizationId: organizationHeader(organization), filters };
    }, budget));
  }

  @Get(':id/reminder-state')
  @CredentialGateInService()
  reminderState(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Param('id') id: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.deadlines.reminderStateForRequest(user, () => ({
      organizationId: organizationHeader(organization),
      id: uuid(id),
      subject: reminderStateInput(queryRecord(rawCustomerQuery(request.originalUrl), REMINDER_STATE_QUERY)),
    }), budget));
  }

  @Get(':id/renewal')
  @CredentialGateInService()
  options(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Param('id') id: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.renewals.optionsForRequest(user, () => ({
      organizationId: organizationHeader(org),
      id: uuid(id),
    }), budget));
  }

  @CredentialGateInTransaction()
  @Post(':id/renewal')
  async renew(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown, @Param('id') id: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const answer = await this.renewals.renew(user, org, id, body, key);
    if (isMembershipChanged(answer)) response.status(200);
    return answer;
  }

  @CredentialGateInTransaction()
  @Post(':id/reminders')
  confirmReminder(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') org: unknown, @Param('id') id: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown) {
    return this.deadlines.confirmReminder(user, org, id, key, body);
  }

  @Post(':id/message-check')
  @HttpCode(200)
  @CredentialGateInService()
  checkMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Param('id') id: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.deadlines.checkMessageForRequest(user, () => ({
      organizationId: organizationHeader(org),
      id: uuid(id),
      check: messageCheckInput(body),
    }), budget));
  }

  @Get()
  @CredentialGateInService()
  list(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organization: unknown, @Req() request: Request,
    @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, (budget) => this.deadlines.listForRequest(user, () => {
      const query = queryRecord(rawCustomerQuery(request.originalUrl), [...FILTER_QUERY, 'offset', 'limit']);
      const filters = deadlineFilters(query);
      const page = pagination(query);
      return { organizationId: organizationHeader(organization), filters, page };
    }, budget));
  }

  @Get('export')
  @CredentialGateInService()
  async export(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const chunks = await boundedRead(response, (budget) => this.deadlines.exportForRequest(user, () => {
      const query = queryRecord(rawCustomerQuery(request.originalUrl), FILTER_QUERY);
      const filters = deadlineFilters(query);
      return { organizationId: organizationHeader(organization), filters };
    }, { ...budget, lane: 'heavy' }), EXPORT_READ_LIMITS);
    return new StreamableFile(Readable.from(chunks, { objectMode: false, highWaterMark: 64 * 1024 }), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="gymtrack-echeances.csv"',
    });
  }
}
