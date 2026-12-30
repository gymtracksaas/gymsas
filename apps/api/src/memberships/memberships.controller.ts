import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { boundedRead } from '../database/read-budget.js';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import {
  CustomerDomainHttp,
  membershipDetailQuery,
  membershipQuery,
  organizationHeader,
  rawCustomerQuery,
  uuid,
} from '../customer-domain/index.js';
import type {
  MembershipDetailQuery,
  MembershipQuery,
} from '../customer-domain/index.js';
import { CoverageBatchService } from './coverage-batch.service.js';
import { isQuoteChanged } from '../payments/quote.js';
import { isMembershipChanged } from './membership-creation.js';
import { MembershipPaymentService } from './membership-payment.service.js';
import { MembershipsReadService } from './memberships-read.service.js';
import { MembershipsWriteService } from './memberships-write.service.js';

@CustomerDomainHttp()
@Controller('memberships')
export class MembershipsController {
  constructor(
    private readonly reads: MembershipsReadService,
    private readonly writes: MembershipsWriteService,
    private readonly payments: MembershipPaymentService,
    private readonly coverage: CoverageBatchService,
  ) {}

  private organizationId(rawOrganizationId: unknown): string {
    return organizationHeader(rawOrganizationId);
  }

  private membershipId(rawMembershipId: unknown): string {
    return uuid(rawMembershipId);
  }

  private listQuery(request: Request): MembershipQuery {
    return membershipQuery(rawCustomerQuery(request.originalUrl));
  }

  private detailQuery(request: Request): MembershipDetailQuery {
    return membershipDetailQuery(rawCustomerQuery(request.originalUrl));
  }

  @Get()
  @CredentialGateInService()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reads.listForRequest(user, () => ({
      organizationId: this.organizationId(rawOrganizationId),
      query: this.listQuery(request),
    }), budget));
  }

  @CredentialGateInService()
  @Post('coverage-batch/preview')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  previewCoverageBatch(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.coverage.preview(user, {
      organizationHeader: rawOrganizationId,
      body,
    }, budget));
  }

  @Get(':membershipId')
  @CredentialGateInService()
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('membershipId') rawMembershipId: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.reads.getForRequest(user, () => ({
      organizationId: this.organizationId(rawOrganizationId),
      membershipId: this.membershipId(rawMembershipId),
      query: this.detailQuery(request),
    }), budget));
  }

  @CredentialGateInTransaction()
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Body() body: unknown,
  ) {
    return this.writes.create(user, rawOrganizationId, body);
  }

  @CredentialGateInTransaction()
  @Post('record')
  @HttpCode(HttpStatus.CREATED)
  async record(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Headers('idempotency-key') key: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const answer = await this.payments.record(user, rawOrganizationId, key, body);
    if (isMembershipChanged(answer)) response.status(HttpStatus.OK);
    return answer;
  }

  @CredentialGateInTransaction()
  @Post('coverage-batch')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  assignCoverageBatch(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Headers('idempotency-key') key: unknown,
    @Body() body: unknown,
  ) {
    return this.coverage.assign(user, {
      organizationHeader: rawOrganizationId,
      key,
      body,
    });
  }

  @CredentialGateInTransaction()
  @Post(':membershipId/settlement')
  @HttpCode(HttpStatus.CREATED)
  async settle(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationHeader: unknown,
    @Param('membershipId') membershipId: unknown,
    @Headers('idempotency-key') key: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const answer = await this.payments.settle(user, { organizationHeader, membershipId, key, body });
    if (isQuoteChanged(answer)) response.status(HttpStatus.OK);
    return answer;
  }

  @CredentialGateInTransaction()
  @Post(':membershipId/cancel-unpaid')
  @HttpCode(HttpStatus.OK)
  cancelUnpaid(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationHeader: unknown,
    @Param('membershipId') membershipId: unknown,
    @Headers('idempotency-key') key: unknown,
    @Body() body: unknown,
  ) {
    return this.payments.cancelUnpaid(user, { organizationHeader, membershipId, key, body });
  }

  @CredentialGateInTransaction()
  @Post(':membershipId/correct-import')
  @HttpCode(HttpStatus.OK)
  correctImport(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationHeader: unknown,
    @Param('membershipId') membershipId: unknown,
    @Headers('idempotency-key') key: unknown,
    @Body() body: unknown,
  ) {
    return this.payments.correctImport(user, { organizationHeader, membershipId, key, body });
  }

  @CredentialGateInTransaction()
  @Patch(':membershipId')
  @HttpCode(HttpStatus.OK)
  patch(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') rawOrganizationId: unknown,
    @Param('membershipId') rawMembershipId: unknown,
    @Body() body: unknown,
  ) {
    return this.writes.patch(user, rawOrganizationId, rawMembershipId, body);
  }
}
