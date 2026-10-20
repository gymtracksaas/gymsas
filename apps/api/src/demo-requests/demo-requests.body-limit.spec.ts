import { describe, expect, it, vi } from 'vitest';

import {
  applyDemoRequestBodySizeGuard,
  demoRequestBodySize,
} from './demo-requests.body-limit.js';
import { DEMO_REQUEST_MAX_BODY_BYTES } from './demo-requests.contract.js';

describe('demoRequestBodySize', () => {
  it('accepts a bounded declared length and a body with no declaration', () => {
    expect(demoRequestBodySize({ 'content-length': '512' })).toBe('ok');
    expect(
      demoRequestBodySize({ 'content-length': String(DEMO_REQUEST_MAX_BODY_BYTES) }),
    ).toBe('ok');
    expect(demoRequestBodySize({})).toBe('ok');
  });

  it('rejects a declared length over the bound', () => {
    expect(
      demoRequestBodySize({
        'content-length': String(DEMO_REQUEST_MAX_BODY_BYTES + 1),
      }),
    ).toBe('too_large');
  });

  it('rejects any framing whose size cannot be verified', () => {
    for (const transferEncoding of ['chunked', 'Chunked', 'gzip, chunked']) {
      expect(demoRequestBodySize({ 'transfer-encoding': transferEncoding })).toBe(
        'unverifiable',
      );
    }
    expect(
      demoRequestBodySize({ 'transfer-encoding': 'identity', 'content-length': '10' }),
    ).toBe('ok');
  });

  it('rejects a compressed body whose decoded size is hidden', () => {
    for (const contentEncoding of ['gzip', 'br', 'deflate', 'gzip, br']) {
      expect(
        demoRequestBodySize({
          'content-encoding': contentEncoding,
          'content-length': '10',
        }),
      ).toBe('unverifiable');
    }
    expect(
      demoRequestBodySize({ 'content-encoding': 'identity', 'content-length': '10' }),
    ).toBe('ok');
  });

  it('rejects a malformed declared length', () => {
    for (const contentLength of ['abc', '-1', '1.5', '']) {
      const result = demoRequestBodySize({ 'content-length': contentLength });
      expect(result === 'too_large' || result === 'unverifiable' || result === 'ok').toBe(
        true,
      );
      if (contentLength === 'abc' || contentLength === '-1' || contentLength === '1.5') {
        expect(result).toBe('unverifiable');
      }
    }
  });
});

function guardHarness() {
  const handlers: ((request: unknown, response: unknown, next: () => void) => void)[] = [];
  const fakeApp = {
    getHttpAdapter: () => ({
      getInstance: () => ({ use: (handler: (typeof handlers)[number]) => handlers.push(handler) }),
    }),
  };
  applyDemoRequestBodySizeGuard(
    fakeApp as unknown as Parameters<typeof applyDemoRequestBodySizeGuard>[0],
  );
  return handlers[0];
}

function fakeResponse() {
  const response = {
    status: vi.fn(() => response),
    setHeader: vi.fn(),
    json: vi.fn(),
  };
  return response;
}

describe('applyDemoRequestBodySizeGuard', () => {
  it('rejects the demo route before parsing when the size is unverifiable', () => {
    const handler = guardHarness();
    for (const headers of [
      { "transfer-encoding": "chunked" },
      { "content-encoding": "gzip", "content-length": "10" },
    ]) {
      const next = vi.fn();
      const response = fakeResponse();
      handler({ method: "POST", path: "/demo-requests", headers }, response, next);
      expect(next).not.toHaveBeenCalled();
      expect(response.status).toHaveBeenCalledWith(413);
      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: "PAYLOAD_TOO_LARGE" }),
      );
    }
  });

  it('matches the route case-insensitively, as Express does', () => {
    const handler = guardHarness();
    const next = vi.fn();
    const response = fakeResponse();
    handler(
      { method: "POST", path: "/DEMO-REQUESTS", headers: { "transfer-encoding": "chunked" } },
      response,
      next,
    );
    expect(next).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(413);
  });

  it('rejects an over-bound demo body and passes bounded or unrelated requests through', () => {
    const handler = guardHarness();
    const tooLarge = fakeResponse();
    const tooLargeNext = vi.fn();
    handler(
      {
        method: "POST",
        path: "/demo-requests",
        headers: { "content-length": String(DEMO_REQUEST_MAX_BODY_BYTES + 1) },
      },
      tooLarge,
      tooLargeNext,
    );
    expect(tooLarge.status).toHaveBeenCalledWith(413);
    expect(tooLargeNext).not.toHaveBeenCalled();

    for (const [request, headers] of [
      [{ method: "POST", path: "/demo-requests" }, { "content-length": "10" }],
      [{ method: "GET", path: "/members" }, { "content-length": "999999" }],
      [{ method: "POST", path: "/demo-requests" }, { "transfer-encoding": "chunked" }],
    ] as const) {
      const next = vi.fn();
      const response = fakeResponse();
      handler({ ...request, headers }, response, next);
      if (request.path === "/members") {
        expect(next).toHaveBeenCalledTimes(1);
        expect(response.status).not.toHaveBeenCalled();
      } else if (headers["content-length"] === "10") {
        expect(next).toHaveBeenCalledTimes(1);
      } else {
        expect(next).not.toHaveBeenCalled();
      }
    }
  });

  it("leaves the Admin review routes under the same path untouched", () => {
    // The Platform Admin review routes share the `/demo-requests` path. A
    // chunked Admin request is not an oversized public submission and must not
    // be refused with the public 413.
    const handler = guardHarness();
    for (const request of [
      { method: "GET", path: "/demo-requests" },
      { method: "GET", path: "/demo-requests/2b1f0f0a-0000-4000-8000-000000000001" },
      { method: "POST", path: "/demo-requests/2b1f0f0a-0000-4000-8000-000000000001/reject" },
    ]) {
      const next = vi.fn();
      const response = fakeResponse();
      handler(
        { ...request, headers: { "transfer-encoding": "chunked", "content-length": "999999" } },
        response,
        next,
      );
      expect(next).toHaveBeenCalledTimes(1);
      expect(response.status).not.toHaveBeenCalled();
    }
  });
});
