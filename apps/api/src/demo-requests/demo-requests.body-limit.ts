import type { NestExpressApplication } from '@nestjs/platform-express';

import {
  DEMO_REQUEST_MAX_BODY_BYTES,
  DemoRequestError,
} from './demo-requests.contract.js';
import { isPublicDemoIntakeRequest } from './demo-request-route.js';

/**
 * Bring the public route's declared body size under an explicit bound.
 *
 * Nest's JSON parser buffers before the controller runs, so a controller check
 * alone is too late for a chunked request with no `Content-Length`. This guard
 * is registered on the Express instance *before* Nest installs the parser:
 * a declared length over the bound, or a transfer encoding whose size cannot be
 * verified (`chunked`), is rejected with the documented 413 before any body is
 * read. The route also re-checks the same predicate so a differently built
 * application cannot silently lose the bound.
 */

export type DemoRequestBodySize = 'ok' | 'too_large' | 'unverifiable';

type HeaderValue = string | string[] | undefined;

function headerText(value: HeaderValue): string {
  if (value === undefined) return '';
  return Array.isArray(value) ? value.join(', ') : value;
}

export function demoRequestBodySize(headers: {
  'content-length'?: HeaderValue;
  'transfer-encoding'?: HeaderValue;
  'content-encoding'?: HeaderValue;
}): DemoRequestBodySize {
  const contentEncoding = headerText(headers['content-encoding']);
  if (contentEncoding.trim().length > 0 && contentEncoding.toLowerCase() !== 'identity') {
    // A compressed body hides its decoded size from the declared bound.
    return 'unverifiable';
  }

  const transferEncoding = headerText(headers['transfer-encoding']);
  if (transferEncoding.trim().length > 0 && transferEncoding.toLowerCase() !== 'identity') {
    // `chunked` (or any other framing) has no verifiable declared size.
    return 'unverifiable';
  }

  const raw = headerText(headers['content-length']).trim();
  if (raw.length === 0) return 'ok';
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return 'unverifiable';
  return parsed > DEMO_REQUEST_MAX_BODY_BYTES ? 'too_large' : 'ok';
}

interface MinimalRequest {
  method?: string;
  path?: string;
  headers: Record<string, HeaderValue>;
}

interface MinimalResponse {
  status: (code: number) => MinimalResponse;
  setHeader: (name: string, value: string) => void;
  json: (body: unknown) => void;
}

/**
 * Install the guard on the Express instance before `app.init()`/`listen()`.
 * Only the public intake operation is affected; every other request passes
 * through untouched.
 */
export function applyDemoRequestBodySizeGuard(app: NestExpressApplication): void {
  const instance = app.getHttpAdapter().getInstance() as {
    use: (
      handler: (req: MinimalRequest, res: MinimalResponse, next: () => void) => void,
    ) => void;
  };
  instance.use((request, response, next) => {
    // The bound belongs to the public intake operation. The Platform Admin
    // review routes share the `/demo-requests` path, and a chunked Admin
    // request must not be refused as an oversized public submission.
    if (!isPublicDemoIntakeRequest(request)) {
      next();
      return;
    }
    if (demoRequestBodySize(request.headers) === 'ok') {
      next();
      return;
    }
    const error = new DemoRequestError('PAYLOAD_TOO_LARGE');
    response.setHeader('Cache-Control', 'no-store');
    response.status(error.status).json(error.body);
  });
}
