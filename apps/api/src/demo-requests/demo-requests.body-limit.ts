import type { NestExpressApplication } from '@nestjs/platform-express';

import {
  DEMO_REQUEST_MAX_BODY_BYTES,
  DemoRequestError,
} from './demo-requests.contract.js';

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

export function demoRequestBodySize(headers: {
  'content-length'?: unknown;
  'transfer-encoding'?: unknown;
  'content-encoding'?: unknown;
}): DemoRequestBodySize {
  const contentEncoding = headers['content-encoding'];
  if (contentEncoding !== undefined && contentEncoding !== null) {
    const value = Array.isArray(contentEncoding)
      ? contentEncoding.join(',')
      : String(contentEncoding);
    if (value.trim().length > 0 && value.toLowerCase() !== 'identity') {
      // A compressed body hides its decoded size from the declared bound.
      return 'unverifiable';
    }
  }

  const transferEncoding = headers['transfer-encoding'];
  if (transferEncoding !== undefined && transferEncoding !== null) {
    const value = Array.isArray(transferEncoding)
      ? transferEncoding.join(',')
      : String(transferEncoding);
    if (value.trim().length > 0 && value.toLowerCase() !== 'identity') {
      // `chunked` (or any other framing) has no verifiable declared size.
      return 'unverifiable';
    }
  }

  const declared = headers['content-length'];
  if (declared === undefined || declared === null) return 'ok';
  const raw = Array.isArray(declared) ? declared[0] : declared;
  if (typeof raw !== 'string' || raw.trim().length === 0) return 'ok';
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return 'unverifiable';
  return parsed > DEMO_REQUEST_MAX_BODY_BYTES ? 'too_large' : 'ok';
}

interface MinimalRequest {
  path?: string;
  headers: Record<string, unknown>;
}

interface MinimalResponse {
  status: (code: number) => MinimalResponse;
  setHeader: (name: string, value: string) => void;
  json: (body: unknown) => void;
}

/**
 * Install the guard on the Express instance before `app.init()`/`listen()`.
 * Only `/demo-requests` is affected; every other path passes through untouched.
 */
export function applyDemoRequestBodySizeGuard(app: NestExpressApplication): void {
  const instance = app.getHttpAdapter().getInstance() as {
    use: (
      handler: (req: MinimalRequest, res: MinimalResponse, next: () => void) => void,
    ) => void;
  };
  instance.use((request, response, next) => {
    const path = (request.path ?? '').toLowerCase();
    if (path !== '/demo-requests' && !path.startsWith('/demo-requests/')) {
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
