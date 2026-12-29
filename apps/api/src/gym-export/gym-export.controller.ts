import { Readable } from 'node:stream';
import { Body, Controller, Headers, HttpCode, Post, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/contracts/customer-http.decorator.js';
import { boundedRead, EXPORT_READ_LIMITS } from '../database/read-budget.js';
import { GymExportService } from './gym-export.service.js';

@CustomerDomainHttp()
@Controller('gym-export')
export class GymExportController {
  constructor(private readonly exports: GymExportService) {}

  @Post()
  @HttpCode(200)
  @CredentialGateInTransaction()
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const parts = await boundedRead(response, (budget) => this.exports.create(user, organization, body, budget), EXPORT_READ_LIMITS);
    return new StreamableFile(Readable.from(parts, { objectMode: false }), {
      type: 'application/zip',
      disposition: 'attachment; filename="gymtrack-donnees.zip"',
      length: parts.reduce((total, part) => total + part.length, 0),
    });
  }
}
