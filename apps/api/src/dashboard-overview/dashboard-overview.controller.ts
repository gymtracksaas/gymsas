import { Controller, Get, Headers, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CurrentUser, CredentialGateExempt } from '../auth/auth.module.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { DashboardOverviewService } from './dashboard-overview.service.js';

@CustomerDomainHttp()
@Controller('dashboard-overview')
export class DashboardOverviewController {
  constructor(private readonly overview: DashboardOverviewService) {}

  @Get()
  @CredentialGateExempt()
  async get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    try {
      await this.overview.read(user, organization, request.originalUrl, () => {
        response.status(200).set({
          'Content-Type': 'application/x-ndjson',
          'X-Accel-Buffering': 'no',
          'Cache-Control': 'private, no-store, no-transform',
        });
        response.flushHeaders();
      }, (section) => {
        response.write(JSON.stringify(section) + '\n');
      });
      response.end();
    } catch (error) {
      if (!response.headersSent) throw error;
      response.destroy();
    }
  }
}
