import { Controller, Get, Header, HttpCode, Param, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { CredentialGateInService } from '../auth/auth.module.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import { CustomerDomainExceptionFilter } from '../customer-domain/errors/customer-domain.filter.js';
import { PreparedImportsService } from './prepared-imports.service.js';

@UseGuards(SupabaseJwtGuard)
@CredentialGateInService()
@UseFilters(CustomerDomainExceptionFilter)
@Controller('v1/admin/organizations/:organizationId/member-imports')
export class PreparedImportsController {
  constructor(private readonly imports: PreparedImportsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  page(@CurrentUser() user: AuthenticatedUser, @Param('organizationId') organizationId: unknown) {
    return this.imports.page(user, organizationId);
  }

  @Post('check')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  check(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: unknown,
    @Query('siteId') siteId: unknown,
    @Query('sheet') sheet: unknown,
    @Req() request: Request,
  ) {
    return this.imports.check(user, organizationId, siteId, sheet, request);
  }

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'private, no-store')
  send(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: unknown,
    @Query('siteId') siteId: unknown,
    @Query('sheet') sheet: unknown,
    @Req() request: Request,
  ) {
    return this.imports.send(user, organizationId, siteId, sheet, request);
  }

  @Post(':draftId/withdraw')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  withdraw(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: unknown,
    @Param('draftId') draftId: unknown,
  ) {
    return this.imports.close(user, organizationId, draftId, 'withdraw');
  }

  @Post(':draftId/source-deleted')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  sourceDeleted(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') organizationId: unknown,
    @Param('draftId') draftId: unknown,
  ) {
    return this.imports.close(user, organizationId, draftId, 'source_deleted');
  }
}
