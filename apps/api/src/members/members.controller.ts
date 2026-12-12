import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Patch, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CredentialGateExempt, CredentialGateInTransaction } from '../auth/auth.module.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CustomerDomainHttp, createMember, memberQuery, organizationHeader, patchMember, rawCustomerQuery, uuid } from '../customer-domain/index.js';
import type { CreateMember, PatchMember } from '../customer-domain/index.js';
import { MembersReadService } from './members-read.service.js';
import { MembersWriteService } from './members-write.service.js';
import { RegisterAndCollectService } from './register-and-collect.service.js';

@CustomerDomainHttp()
@Controller('members')
export class MembersController {
  constructor(
    private readonly reads: MembersReadService,
    private readonly writes: MembersWriteService,
    private readonly registerAndCollect: RegisterAndCollectService,
  ) {}

  @Get()
  @CredentialGateExempt()
  list(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Req() request: Request) {
    return this.reads.listForRequest(user, () => ({
      organizationId: organizationHeader(rawOrganizationId),
      query: memberQuery(rawCustomerQuery(request.originalUrl)),
    }));
  }

  @Get(':memberId')
  @CredentialGateExempt()
  get(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Param('memberId') rawMemberId: unknown) {
    return this.reads.getForRequest(user, () => ({
      organizationId: organizationHeader(rawOrganizationId),
      memberId: uuid(rawMemberId),
    }));
  }

  @CredentialGateInTransaction()
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Body() body: unknown) {
    const organizationId = organizationHeader(rawOrganizationId);
    const input: CreateMember = createMember(body);
    return this.writes.create(user, organizationId, input);
  }

  @CredentialGateInTransaction()
  @Post('register-and-collect')
  @HttpCode(HttpStatus.CREATED)
  register(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown,
    @Headers('idempotency-key') key: unknown, @Body() body: unknown) {
    const organizationId = organizationHeader(rawOrganizationId);
    return this.registerAndCollect.registerAndCollect(user, organizationId, key, body);
  }

  @CredentialGateInTransaction()
  @Patch(':memberId')
  @HttpCode(HttpStatus.OK)
  patch(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') rawOrganizationId: unknown, @Param('memberId') rawMemberId: unknown, @Body() body: unknown) {
    const organizationId = organizationHeader(rawOrganizationId);
    const memberId = uuid(rawMemberId);
    const input: PatchMember = patchMember(body);
    return this.writes.patch(user, organizationId, memberId, input);
  }
}
