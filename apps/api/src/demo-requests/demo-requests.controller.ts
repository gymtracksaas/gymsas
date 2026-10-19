import {
  Body,
  Controller,
  Post,
  Req,
  Res,
  UseFilters,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';

import {
  DEMO_REQUEST_MAX_BODY_BYTES,
  DEMO_REQUEST_PATH,
  DemoRequestError,
} from './demo-requests.contract.js';
import {
  demoRequestConfig,
  resolveDemoRequestClientAddress,
} from './demo-requests.client-address.js';
import { DemoRequestExceptionFilter } from './demo-requests.filter.js';
import { DemoRequestsService } from './demo-requests.service.js';
import {
  parseDemoRequestBody,
  parseDemoRequestIdempotencyKey,
} from './demo-requests.validation.js';

function declaredBodyBytes(value: unknown): number | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || raw.trim().length === 0) return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

/**
 * Public, unauthenticated Book a Demo submission.
 *
 * There is intentionally no JWT guard here: the endpoint never receives or
 * fabricates an identity. It validates the four approved fields, requires a
 * client idempotency key, applies deployment-wide quotas and inserts one
 * pending row through `DemoRequestsService`. The response carries no applicant
 * data and no server identifier.
 */
@Controller(DEMO_REQUEST_PATH)
@UseFilters(DemoRequestExceptionFilter)
export class DemoRequestsController {
  constructor(
    private readonly service: DemoRequestsService,
    private readonly configService: ConfigService,
  ) {}

  @Post()
  async create(
    @Req() request: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ status: 'pending' }> {
    const declaredBytes = declaredBodyBytes(request.headers['content-length']);
    if (declaredBytes !== undefined && declaredBytes > DEMO_REQUEST_MAX_BODY_BYTES) {
      throw new DemoRequestError('PAYLOAD_TOO_LARGE');
    }

    const parsed = parseDemoRequestBody(body);
    if (!parsed.ok) {
      throw new DemoRequestError(parsed.code, { fields: parsed.fields });
    }
    const idempotencyKey = parseDemoRequestIdempotencyKey(
      request.headers['idempotency-key'],
    );

    const clientAddress = resolveDemoRequestClientAddress({
      headers: request.headers as Record<string, unknown>,
      socketAddress: request.socket?.remoteAddress,
      config: demoRequestConfig({
        relaySecret: this.configService.get<string>('DEMO_REQUEST_RELAY_SECRET'),
        trustedProxyHops: this.configService.get<string>(
          'DEMO_REQUEST_TRUSTED_PROXY_HOPS',
        ),
        isVercel: this.configService.get<string>('VERCEL') === '1',
      }),
    });

    const result = await this.service.submit(parsed.input, idempotencyKey, clientAddress);
    response.status(result.kind === 'replayed' ? 200 : 201);
    response.setHeader('Cache-Control', 'no-store');
    return { status: 'pending' };
  }
}
