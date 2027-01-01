import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import {
  CredentialGateInService,
  CredentialGateInTransaction,
} from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { boundedRead } from '../database/read-budget.js';
import { MemberAnswersService } from './member-answers.service.js';
@CustomerDomainHttp()
@Controller('member-answers')
export class MemberAnswersController {
  constructor(private readonly answers: MemberAnswersService) {}
  @Get('totals')
  @CredentialGateInService()
  totals(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Query('month') month: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    return boundedRead(res, (budget) =>
      this.answers.totals(user, org, month, budget),
    );
  }
  @Get(':memberId')
  @CredentialGateInService()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Param('memberId') member: unknown,
    @Query('offset') offset: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    return boundedRead(res, (budget) =>
      this.answers.list(user, org, member, budget, offset),
    );
  }
  @Post(':memberId')
  @CredentialGateInTransaction()
  save(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Param('memberId') member: unknown,
    @Body() body: unknown,
  ) {
    return this.answers.save(user, org, member, body);
  }
  @Post(':memberId/:answerId/resolve')
  @CredentialGateInTransaction()
  resolve(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Param('memberId') member: unknown,
    @Param('answerId') answer: unknown,
    @Body() body: unknown,
  ) {
    return this.answers.resolve(user, org, member, answer, body);
  }
}
