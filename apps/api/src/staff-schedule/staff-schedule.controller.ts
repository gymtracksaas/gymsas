import {
  Body,
  Controller,
  Get,
  Headers,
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
import { StaffScheduleService } from './staff-schedule.service.js';

@CustomerDomainHttp()
@Controller('staff-schedule')
export class StaffScheduleController {
  constructor(private readonly schedule: StaffScheduleService) {}
  @Get()
  @CredentialGateInService()
  week(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Query('siteId') site: unknown,
    @Query('week') week: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    return boundedRead(res, (budget) =>
      this.schedule.read(user, org, site, week, budget),
    );
  }
  @Post('settings')
  @CredentialGateInTransaction()
  configure(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Body() body: unknown,
  ) {
    return this.schedule.configure(user, org, body);
  }
  @Post('shifts')
  @CredentialGateInTransaction()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Body() body: unknown,
  ) {
    return this.schedule.create(user, org, body);
  }
  @Post('shifts/change')
  @CredentialGateInTransaction()
  change(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Body() body: unknown,
  ) {
    return this.schedule.change(user, org, body);
  }

  @Post('copy')
  @CredentialGateInTransaction()
  copy(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') org: unknown,
    @Body() body: unknown,
  ) {
    return this.schedule.copy(user, org, body);
  }
  @Get('history')
  @CredentialGateInService()
  history(@CurrentUser() user:AuthenticatedUser,@Headers('x-organization-id') org:unknown,@Query('siteId') site:unknown,@Query('personId') person:unknown,@Query('seriesId') series:unknown,@Query('from') from:unknown,@Query('until') until:unknown,@Res({passthrough:true}) res:Response){
    return boundedRead(res,budget=>this.schedule.history(user,org,site,person,series,from,until,budget));
  }
  @Get('requests')
  @CredentialGateInService()
  requests(@CurrentUser() user:AuthenticatedUser,@Headers('x-organization-id') org:unknown,@Res({passthrough:true}) res:Response){
    return boundedRead(res,budget=>this.schedule.requests(user,org,budget));
  }

  @Post('requests')
  @CredentialGateInTransaction()
  propose(@CurrentUser() user:AuthenticatedUser,@Headers('x-organization-id') org:unknown,@Body() body:unknown){
    return this.schedule.propose(user,org,body);
  }

  @Post('requests/respond')
  @CredentialGateInTransaction()
  respond(@CurrentUser() user:AuthenticatedUser,@Headers('x-organization-id') org:unknown,@Body() body:unknown){
    return this.schedule.respond(user,org,body);
  }

}
