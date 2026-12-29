import { Controller, Get, Headers, Req, Res } from '@nestjs/common';
import { once } from 'node:events';
import type { Request, Response } from 'express';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CurrentUser, CredentialGateInService } from '../auth/auth.module.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { StreamWorkspaceProjection } from '../me/selected-workspace.js';
import { recordRequestMetric } from '../telemetry/telemetry.database.js';
import { DASHBOARD_REQUEST_BUDGET_MS, DashboardOverviewService } from './dashboard-overview.service.js';

@CustomerDomainHttp()
@Controller('dashboard-overview')
export class DashboardOverviewController {
  constructor(private readonly overview: DashboardOverviewService) {}

  @Get()
  @StreamWorkspaceProjection()
  @CredentialGateInService()
  async get(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organization: unknown,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    const deadline = performance.now() + DASHBOARD_REQUEST_BUDGET_MS;
    const timeout = AbortSignal.timeout(DASHBOARD_REQUEST_BUDGET_MS);
    const disconnect = new AbortController();
    const onClose = () => {
      if (!response.writableEnded) disconnect.abort();
    };
    response.on('close', onClose);
    if (response.destroyed) onClose();

    const signal = AbortSignal.any([disconnect.signal, timeout]);
    try {
      await this.overview.read(user, organization, request.originalUrl, signal, () => {
        response.status(200).set({
          'Content-Type': 'application/x-ndjson',
          'X-Accel-Buffering': 'no',
          'Cache-Control': 'private, no-store, no-transform',
        });
        response.flushHeaders();
      }, async (section) => {
        signal.throwIfAborted();
        if (!response.write(JSON.stringify(section) + '\n')) {
          await once(response, 'drain', { signal });
        }
      }, deadline);
      signal.throwIfAborted();
      response.end();
    } catch (error) {
      if (timeout.aborted) recordRequestMetric('dashboard_deadline_exceeded', 1);
      if (disconnect.signal.aborted || response.destroyed) return;
      if (!response.headersSent) {
        if (error === timeout.reason && timeout.aborted) {
          throw new CustomerDomainError('SERVICE_UNAVAILABLE');
        }
        throw error;
      }
      response.destroy();
    } finally {
      response.off('close', onClose);
    }
  }
}
