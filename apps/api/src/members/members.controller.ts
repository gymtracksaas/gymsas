import { Body, Controller, Get, Header, Headers, HttpCode, HttpStatus, Optional, Param, Patch, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { CustomerDomainHttp, enumValue, memberQuery, organizationHeader, queryRecord, rawCustomerQuery, uuid } from '../customer-domain/index.js';
import { boundedRead } from '../database/read-budget.js';
import { MemberAutoArchiveService } from '../member-auto-archive/member-auto-archive.service.js';
import { reminderKind } from '../member-reminders/member-reminders.js';
import { memberIncludes, MembersReadService } from './members-read.service.js';
import { MembersWriteService } from './members-write.service.js';
import { isDuplicateWarning } from './possible-duplicates.js';
import { RegisterAndCollectService } from './register-and-collect.service.js';
import { isMembershipChanged } from '../memberships/membership-creation.js';

function memberInclude(request: Request) {
  const { include, insuranceAfterId, feeAfterId } = queryRecord(rawCustomerQuery(request.originalUrl), ['include', 'insuranceAfterId', 'feeAfterId']);
  const selected = include === undefined ? undefined : enumValue(memberIncludes)(include);
  if ((insuranceAfterId !== undefined || feeAfterId !== undefined) && selected !== 'profile') throw new CustomerDomainError('VALIDATION_ERROR');
  return { include: selected, ...(insuranceAfterId === undefined ? {} : { insuranceAfterId: uuid(insuranceAfterId) }), ...(feeAfterId === undefined ? {} : { feeAfterId: uuid(feeAfterId) }) };
}

async function withWarningStatus<T extends object>(response: Response, saved: Promise<T>): Promise<T> {
  const answer = await saved;
  if (isDuplicateWarning(answer) || isMembershipChanged(answer)) response.status(HttpStatus.OK);
  return answer;
}

@CustomerDomainHttp()
@Controller('members')
export class MembersController {
  constructor(
    private readonly reads: MembersReadService,
    private readonly writes: MembersWriteService,
    private readonly registerAndCollect: RegisterAndCollectService,
    @Optional() private readonly autoArchive?: MemberAutoArchiveService,
  ) {}

  private autoArchiveService(): MemberAutoArchiveService {
    if (!this.autoArchive) throw new CustomerDomainError('INTERNAL_ERROR');
    return this.autoArchive;
  }

  @Get()
  @CredentialGateInService()
  list(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Req() request: Request,
    @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, (budget) => this.reads.listForRequest(user, () => ({
      organizationId: organizationHeader(rawOrganizationId),
      query: memberQuery(rawCustomerQuery(request.originalUrl)),
    }), budget));
  }

  @Get('limit-candidates')
  @CredentialGateInService()
  @Header('Cache-Control', 'private, no-store')
  limitCandidates(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown,
    @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, (budget) => this.writes.limitCandidates(user, rawOrganizationId, budget));
  }

  @Get('register-and-collect/receipt')
  @CredentialGateInService()
  @Header('Cache-Control', 'private, no-store')
  lookupRegistrationReceipt(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown,
    @Headers('idempotency-key') key: unknown, @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, (budget) => this.registerAndCollect.lookupReceipt(user, rawOrganizationId, key, budget));
  }

  @Get('auto-archive/upcoming')
  @CredentialGateInService()
  @Header('Cache-Control', 'private, no-store')
  autoArchiveUpcoming(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown,
    @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, (budget) =>
      this.autoArchiveService().upcoming(user, rawOrganizationId, request.originalUrl, budget));
  }

  @Get('auto-archive/archived')
  @CredentialGateInService()
  @Header('Cache-Control', 'private, no-store')
  autoArchiveArchived(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown,
    @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, (budget) =>
      this.autoArchiveService().archived(user, rawOrganizationId, request.originalUrl, budget));
  }

  @CredentialGateInTransaction()
  @Post(':memberId/auto-archive/keep')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  keepMember(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('memberId') rawMemberId: unknown, @Body() body: unknown) {
    return this.autoArchiveService().keep(user, rawOrganizationId, rawMemberId, body);
  }

  @Get(':memberId')
  @CredentialGateInService()
  get(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Param('memberId') rawMemberId: unknown,
    @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, (budget) => this.reads.getForRequest(user, () => ({
      organizationId: organizationHeader(rawOrganizationId),
      memberId: uuid(rawMemberId),
      ...memberInclude(request),
    }), budget));
  }

  @Get(':memberId/last-reminder')
  @CredentialGateInService()
  lastReminder(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('memberId') rawMemberId: unknown, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return boundedRead(response, (budget) => this.reads.lastReminderForRequest(user, () => ({
      organizationId: organizationHeader(rawOrganizationId),
      memberId: uuid(rawMemberId),
      kind: reminderKind(queryRecord(rawCustomerQuery(request.originalUrl), ['kind']).kind),
    }), budget));
  }

  @CredentialGateInTransaction()
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    return withWarningStatus(response, this.writes.create(user, rawOrganizationId, body, key));
  }

  @CredentialGateInTransaction()
  @Post('archive-batch')
  @HttpCode(HttpStatus.OK)
  archiveBatch(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown) {
    return this.writes.archiveBatch(user, rawOrganizationId, key, body);
  }

  @CredentialGateInTransaction()
  @Post('limit-alert')
  @HttpCode(HttpStatus.OK)
  notifyLimitReached(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown,
    @Body() body: unknown) {
    return this.writes.notifyLimitReached(user, rawOrganizationId, body);
  }

  @CredentialGateInTransaction()
  @Post('register-and-collect')
  @HttpCode(HttpStatus.CREATED)
  register(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    return withWarningStatus(response, this.registerAndCollect.registerAndCollect(user, rawOrganizationId, key, body));
  }

  @CredentialGateInTransaction()
  @Post(':memberId/site')
  @HttpCode(HttpStatus.OK)
  moveSite(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('memberId') rawMemberId: unknown, @Headers('idempotency-key') key: unknown, @Body() body: unknown) {
    return this.writes.moveSite(user, rawOrganizationId, rawMemberId, key, body);
  }

  @CredentialGateInTransaction()
  @Post(':memberId/archive')
  @HttpCode(HttpStatus.OK)
  archive(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('memberId') rawMemberId: unknown, @Headers('idempotency-key') key: unknown, @Body() body: unknown) {
    return this.writes.setArchived(user, rawOrganizationId, rawMemberId, key, body, true);
  }

  @CredentialGateInTransaction()
  @Post(':memberId/return')
  @HttpCode(HttpStatus.OK)
  bringBack(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('memberId') rawMemberId: unknown, @Headers('idempotency-key') key: unknown, @Body() body: unknown) {
    return this.writes.setArchived(user, rawOrganizationId, rawMemberId, key, body, false);
  }

  @CredentialGateInTransaction()
  @Patch(':memberId')
  @HttpCode(HttpStatus.OK)
  patch(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Param('memberId') rawMemberId: unknown, @Body() body: unknown) {
    return this.writes.patch(user, rawOrganizationId, rawMemberId, body);
  }
}
