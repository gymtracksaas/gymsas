import { Body, Controller, HttpCode, Post, Req, Res, UseFilters } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { waitUntil } from '@vercel/functions';
import type { Request, Response } from 'express';

import {
  demoRequestConfig,
  resolveDemoRequestClientAddress,
} from '../demo-requests/demo-requests.client-address.js';
import { PASSWORD_RECOVERY_PATH } from './password-recovery.contract.js';
import { PasswordRecoveryExceptionFilter } from './password-recovery.filter.js';
import { PasswordRecoveryService } from './password-recovery.service.js';
import {
  parseRecoveryCompletion,
  parseRecoveryRequest,
} from './password-recovery.validation.js';

@Controller(PASSWORD_RECOVERY_PATH)
@UseFilters(PasswordRecoveryExceptionFilter)
export class PasswordRecoveryController {
  constructor(
    private readonly service: PasswordRecoveryService,
    private readonly config: ConfigService,
  ) {}

  @Post()
  @HttpCode(202)
  async request(
    @Req() request: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ status: 'accepted' }> {
    const email = parseRecoveryRequest(body);
    await this.service.reserveRequest(email, this.clientAddress(request));
    const delivery = this.service.deliver(email);
    try {
      waitUntil(delivery);
    } catch {
      void delivery;
    }
    response.setHeader('Cache-Control', 'no-store');
    return { status: 'accepted' };
  }

  @Post('complete')
  @HttpCode(200)
  async complete(
    @Req() request: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ status: 'changed' }> {
    const { secret, newPassword } = parseRecoveryCompletion(body);
    await this.service.complete(secret, newPassword, this.clientAddress(request));
    response.setHeader('Cache-Control', 'no-store');
    return { status: 'changed' };
  }

  private clientAddress(request: Request): string {
    return resolveDemoRequestClientAddress({
      headers: request.headers as Record<string, unknown>,
      socketAddress: request.socket?.remoteAddress,
      config: demoRequestConfig({
        relaySecret: this.config.get<string>('DEMO_REQUEST_RELAY_SECRET'),
        trustedProxyHops: this.config.get<string>('DEMO_REQUEST_TRUSTED_PROXY_HOPS'),
        isVercel: this.config.get<string>('VERCEL') === '1',
      }),
    });
  }
}
