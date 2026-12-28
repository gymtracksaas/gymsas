import { Controller, Get, Headers, HttpCode, Post, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CredentialGateInService } from '../auth/auth.module.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { MemberImportsService } from './member-imports.service.js';

@CustomerDomainHttp()
@Controller('member-imports')
export class MemberImportsController {
  constructor(private readonly imports: MemberImportsService) {}

  @Get('template')
  @CredentialGateInService()
  async template(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Query('format') format: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.imports.downloadTemplate(user, organizationId, format);
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return new StreamableFile(file.bytes, {
      type: file.contentType,
      length: file.bytes.length,
    });
  }

  @Post('inspect')
  @HttpCode(200)
  @CredentialGateInService()
  async inspect(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Query('siteId') siteId: unknown,
    @Query('sheet') sheet: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    return this.imports.inspectFile(user, organizationId, siteId, sheet, request);
  }
}
