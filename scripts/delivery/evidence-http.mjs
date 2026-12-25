// Bounded read-only HTTP transport for MR04 evidence collection.
//
// This module performs only GET requests against one trusted service origin
// (plus an optional trusted path prefix such as `/api/v4`). It performs no
// network operation at import time: a request happens only when the caller's
// `get` is invoked with an injected or explicitly defaulted `fetchImpl`.
//
// Trust boundary:
// - The trusted caller supplies `baseUrl`, the credential header name and the
//   token. Neither may come from candidate-controlled data.
// - `get` accepts only relative service paths. The resolved URL must stay on
//   the trusted origin and inside the trusted path prefix, so a `/../` or
//   encoded-dot segment cannot escape to an unapproved endpoint.
// - Redirects are never followed (`redirect: 'error'`), so the credential is
//   never forwarded to another origin. A 3xx response is denied.
// - Only GET is ever issued; this client exposes no other method.
// - Errors are sanitized: they carry a stable `code` (and `status` when a
//   response was received) but never the token, the request URL query, or
//   any response body. Successful results are exactly `{body, headers, url}`
//   where `url` is the request URL (which never contains the token, since
//   the token travels in a header) and header keys are lowercase.
// - `body` is the parsed JSON value. Non-JSON or empty bodies fail closed;
//   this transport is for JSON service APIs only. Duplicate object keys,
//   including escape-equivalent keys, are rejected before returning a body.

const DEFAULT_TIMEOUT_MS = 15000;
const MAX_TIMEOUT_MS = 60000;
const DEFAULT_MAX_RESPONSE_BYTES = 1000000;
const MAX_MAX_RESPONSE_BYTES = 10000000;

// RFC 9110 token characters: an HTTP header field name.
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
// Header names that must never carry the credential (framing / routing).
const FORBIDDEN_TOKEN_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
]);
// Characters that can never appear in a header value or query token.
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;

function httpError(code, message, status) {
  const error = new Error(message);
  error.code = code;
  if (status !== undefined) error.status = status;
  return error;
}

function configurationError(message) {
  return httpError('EVIDENCE_HTTP_CONFIGURATION', message);
}

function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function assertNoControlOrWhitespace(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw configurationError(`${label} must be a non-empty string.`);
  }
  if (CONTROL_PATTERN.test(value) || value !== value.trim()) {
    throw configurationError(`${label} must not contain control characters or leading/trailing whitespace.`);
  }
}

function validateBaseUrl(baseUrl) {
  assertNoControlOrWhitespace(baseUrl, 'baseUrl');
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw configurationError('baseUrl must be a valid URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw configurationError('baseUrl must use https: so the credential is never sent in clear text.');
  }
  if (parsed.username || parsed.password) {
    throw configurationError('baseUrl must not contain credentials.');
  }
  if (parsed.search || parsed.hash) {
    throw configurationError('baseUrl must not contain a query string or fragment.');
  }
  // Normalize to a prefix ending in exactly one `/` so resolution and the
  // prefix check below share one representation.
  const { pathname } = parsed;
  let end = pathname.length;
  while (end > 0 && pathname[end - 1] === '/') end -= 1;
  const prefix = pathname.slice(0, end) + '/';
  return { origin: parsed.origin, prefix, href: parsed.origin + prefix };
}

function validatePositiveInteger(value, label, max) {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw configurationError(`${label} must be an integer between 1 and ${max}.`);
  }
  return value;
}

function validatePath(path) {
  if (typeof path !== 'string' || path.length === 0) {
    throw configurationError('path must be a non-empty string.');
  }
  if (CONTROL_PATTERN.test(path) || /\s/.test(path)) {
    throw configurationError('path must not contain whitespace or control characters.');
  }
  if (path.includes('\\')) {
    throw configurationError('path must use forward slashes only.');
  }
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw configurationError('path must be an absolute service path starting with a single "/".');
  }
  if (path.includes('#') || path.includes('?')) {
    throw configurationError('path must not contain a query string or fragment; pass query via the query argument.');
  }
  // Reject dot segments even when percent-encoded, so a decoded segment can
  // never traverse out of the trusted prefix on the server side.
  for (const segment of path.split('/').slice(1)) {
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw configurationError('path contains invalid percent-encoding.');
    }
    if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\') || CONTROL_PATTERN.test(decoded)) {
      throw configurationError('path must not contain dot segments or encoded separators.');
    }
  }
}

function validateQuery(query) {
  if (!isPlainObject(query)) {
    throw configurationError('query must be a plain object.');
  }
  const entries = [];
  for (const [key, value] of Object.entries(query)) {
    if (key.length === 0 || CONTROL_PATTERN.test(key)) {
      throw configurationError('query keys must be non-empty strings without control characters.');
    }
    if (value === null || value === undefined) continue;
    if (typeof value === 'string') {
      entries.push([key, value]);
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      entries.push([key, String(value)]);
    } else if (typeof value === 'boolean') {
      entries.push([key, String(value)]);
    } else {
      throw configurationError('query values must be strings, finite numbers, or booleans.');
    }
  }
  return entries;
}

function resolveUrl(base, path, queryEntries) {
  validatePath(path);
  // Resolve relative to the trusted prefix (dot segments are already
  // rejected in validatePath) so an absolute service path can never jump
  // to the origin root outside the prefix.
  let url;
  try {
    url = new URL(path.slice(1), base.href);
  } catch {
    throw configurationError('path could not be resolved against baseUrl.');
  }
  if (url.origin !== base.origin || !url.pathname.startsWith(base.prefix)) {
    throw configurationError('path resolves outside the trusted service origin or path prefix.');
  }
  for (const [key, value] of queryEntries) url.searchParams.append(key, value);
  return url;
}

function lowercaseHeaders(headers) {
  const result = {};
  if (!headers) return result;
  if (typeof headers.forEach === 'function') {
    headers.forEach((value, key) => {
      result[String(key).toLowerCase()] = String(value);
    });
    return result;
  }
  if (isPlainObject(headers)) {
    for (const [key, value] of Object.entries(headers)) {
      result[key.toLowerCase()] = String(value);
    }
    return result;
  }
  throw httpError('EVIDENCE_HTTP_MALFORMED_RESPONSE', 'Evidence service response headers are malformed.');
}

// JSON.parse verifies grammar; the raw token walk preserves key identity that
// JSON.parse would otherwise discard. Bound nesting to avoid recursive overflow.
function parseServiceJson(text) {
  const parsed = JSON.parse(text);
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[{}\[\]:,]|[^\s{}\[\]:,]+/g) ?? [];
  let index = 0;
  function value(depth) {
    if (depth > 128) throw new Error('JSON nesting limit');
    const token = tokens[index++];
    if (token === '{') {
      const keys = new Set();
      if (tokens[index] === '}') { index++; return; }
      for (;;) {
        const key = JSON.parse(tokens[index++]);
        if (keys.has(key)) throw new Error('Duplicate JSON key');
        keys.add(key);
        index++; // colon, grammar already verified
        value(depth + 1);
        if (tokens[index++] === '}') return;
      }
    }
    if (token === '[') {
      if (tokens[index] === ']') { index++; return; }
      for (;;) {
        value(depth + 1);
        if (tokens[index++] === ']') return;
      }
    }
    if (/^-?\d+$/.test(token) && !Number.isSafeInteger(Number(token))) {
      throw new Error('Unsafe JSON integer');
    }
  }
  value(0);
  return parsed;
}

function beforeDeadline(promise, signal) {
  return new Promise((resolve, reject) => {
    const aborted = () => reject(httpError('EVIDENCE_HTTP_TIMEOUT', 'Evidence service request timed out.'));
    if (signal.aborted) { aborted(); return; }
    signal.addEventListener('abort', aborted, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
  });
}

async function readBoundedBody(response, maxBytes, controller) {
  const headers = lowercaseHeaders(response.headers);
  const declaredLength = Number(headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw httpError(
      'EVIDENCE_HTTP_RESPONSE_TOO_LARGE',
      'Evidence service response exceeds the configured size limit.',
      response.status,
    );
  }

  const chunks = [];
  let total = 0;
  const push = (chunk) => {
    const bytes = chunk instanceof Uint8Array ? chunk : new TextEncoder().encode(String(chunk));
    total += bytes.byteLength;
    if (total > maxBytes) {
      throw httpError(
        'EVIDENCE_HTTP_RESPONSE_TOO_LARGE',
        'Evidence service response exceeds the configured size limit.',
        response.status,
      );
    }
    chunks.push(bytes);
  };

  const body = response.body;
  if (body !== null && body !== undefined && typeof body.getReader === 'function') {
    const reader = body.getReader();
    // Race each read against the deadline so even an injected stream that
    // ignores the fetch signal cannot hang the caller past `timeoutMs`.
    const abortPromise = new Promise((_, reject) => {
      if (controller.signal.aborted) {
        reject(new Error('aborted'));
        return;
      }
      controller.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    try {
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), abortPromise]);
        if (done) break;
        if (value !== undefined) push(value);
      }
    } catch (error) {
      if (error?.code === 'EVIDENCE_HTTP_RESPONSE_TOO_LARGE') throw error;
      if (controller.signal.aborted) {
        throw httpError('EVIDENCE_HTTP_TIMEOUT', 'Evidence service request timed out.');
      }
      throw httpError('EVIDENCE_HTTP_MALFORMED_RESPONSE', 'Evidence service response body could not be read.');
    } finally {
      try {
        void reader.cancel().catch(() => {});
      } catch {
        // Reader may already be closed; cancellation is best-effort.
      }
    }
  } else if (typeof response.text === 'function') {
    let text;
    try {
      text = await beforeDeadline(response.text(), controller.signal);
    } catch {
      if (controller.signal.aborted) {
        throw httpError('EVIDENCE_HTTP_TIMEOUT', 'Evidence service request timed out.');
      }
      throw httpError('EVIDENCE_HTTP_MALFORMED_RESPONSE', 'Evidence service response body could not be read.');
    }
    push(text);
  } else if (typeof body === 'string' || body instanceof Uint8Array) {
    push(body);
  } else if (body !== null && body !== undefined) {
    throw httpError('EVIDENCE_HTTP_MALFORMED_RESPONSE', 'Evidence service response body has an unsupported shape.');
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw httpError('EVIDENCE_HTTP_INVALID_JSON', 'Evidence service response is not valid UTF-8 JSON.');
  }
  return text;
}

/**
 * Create a bounded read-only HTTP client for one trusted service.
 *
 * Argument contract: `createReadOnlyClient({ baseUrl, token, tokenHeader,
 * fetchImpl, timeoutMs, maxResponseBytes })`.
 * - `baseUrl`: trusted `https:` origin, optionally with a path prefix such
 *   as `https://gitlab.com/api/v4`. No userinfo, query, or fragment.
 * - `token`: non-empty credential value without control characters or
 *   leading/trailing whitespace. Sent only in the `tokenHeader` header,
 *   never in the URL. For a scheme-based header the caller supplies the
 *   complete header value (for example `Bearer <value>`).
 * - `tokenHeader`: trusted credential header name (for example
 *   `PRIVATE-TOKEN` or `Circle-Token`). Framing headers are rejected.
 * - `fetchImpl`: fetch-compatible function; defaults to `globalThis.fetch`.
 *   Tests must inject a mock so no real network occurs.
 * - `timeoutMs`: integer 1..60000 bounding the whole request, including
 *   response-body reading. Defaults to 15000.
 * - `maxResponseBytes`: integer 1..10000000 bounding the response body.
 *   Defaults to 1000000.
 *
 * Returns a frozen `{ get }`. `get(path, query = {})` issues one GET request
 * and resolves to `{ body, headers, url }` where `body` is parsed JSON,
 * `headers` has lowercase keys, and `url` is the request URL string.
 * Failures throw sanitized errors with a stable `code` and, when a response
 * was received, a numeric `status`. Codes: `EVIDENCE_HTTP_CONFIGURATION`,
 * `EVIDENCE_HTTP_TIMEOUT`, `EVIDENCE_HTTP_NETWORK`,
 * `EVIDENCE_HTTP_REDIRECT_DENIED`, `EVIDENCE_HTTP_ERROR`,
 * `EVIDENCE_HTTP_RESPONSE_TOO_LARGE`, `EVIDENCE_HTTP_INVALID_JSON`,
 * `EVIDENCE_HTTP_MALFORMED_RESPONSE`.
 */
export function createReadOnlyClient(options) {
  if (!isPlainObject(options)) {
    throw configurationError('createReadOnlyClient requires an options object.');
  }
  const allowed = ['baseUrl', 'token', 'tokenHeader', 'fetchImpl', 'timeoutMs', 'maxResponseBytes'];
  const unknown = Object.keys(options).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw configurationError('createReadOnlyClient received unknown options.');
  }

  const base = validateBaseUrl(options.baseUrl);

  assertNoControlOrWhitespace(options.token, 'token');

  if (typeof options.tokenHeader !== 'string' || !HEADER_NAME_PATTERN.test(options.tokenHeader)) {
    throw configurationError('tokenHeader must be a valid HTTP header name.');
  }
  if (FORBIDDEN_TOKEN_HEADERS.has(options.tokenHeader.toLowerCase())) {
    throw configurationError(`tokenHeader "${options.tokenHeader}" is a framing header and cannot carry the credential.`);
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw configurationError('fetchImpl must be a function.');
  }

  const timeoutMs = options.timeoutMs === undefined
    ? DEFAULT_TIMEOUT_MS
    : validatePositiveInteger(options.timeoutMs, 'timeoutMs', MAX_TIMEOUT_MS);
  const maxResponseBytes = options.maxResponseBytes === undefined
    ? DEFAULT_MAX_RESPONSE_BYTES
    : validatePositiveInteger(options.maxResponseBytes, 'maxResponseBytes', MAX_MAX_RESPONSE_BYTES);

  async function get(path, query = {}) {
    const url = resolveUrl(base, path, validateQuery(query));
    // One deadline covers the fetch and the full body read.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await beforeDeadline(fetchImpl(url.toString(), {
        method: 'GET',
        headers: { [options.tokenHeader]: options.token, accept: 'application/json' },
        redirect: 'error',
        signal: controller.signal,
      }), controller.signal);
    } catch {
      if (controller.signal.aborted) {
        throw httpError('EVIDENCE_HTTP_TIMEOUT', 'Evidence service request timed out.');
      }
      clearTimeout(timer);
      throw httpError('EVIDENCE_HTTP_NETWORK', 'Evidence service request failed.');
    }

    try {
      if (!response || typeof response !== 'object' || typeof response.status !== 'number') {
        throw httpError('EVIDENCE_HTTP_MALFORMED_RESPONSE', 'Evidence service returned a malformed response.');
      }
      const { status } = response;
      if (status >= 300 && status < 400) {
        throw httpError('EVIDENCE_HTTP_REDIRECT_DENIED', 'Evidence service redirect was denied.', status);
      }
      if (status < 200 || status >= 300) {
        throw httpError('EVIDENCE_HTTP_ERROR', `Evidence service request failed with HTTP ${status}.`, status);
      }

      let text;
      try {
        text = await readBoundedBody(response, maxResponseBytes, controller);
      } catch (error) {
        if (controller.signal.aborted && error?.code !== 'EVIDENCE_HTTP_RESPONSE_TOO_LARGE') {
          throw httpError('EVIDENCE_HTTP_TIMEOUT', 'Evidence service request timed out.');
        }
        throw error;
      }

      let body;
      try {
        body = parseServiceJson(text);
      } catch {
        throw httpError('EVIDENCE_HTTP_INVALID_JSON', 'Evidence service response is not valid JSON.');
      }

      return { body, headers: lowercaseHeaders(response.headers), url: url.toString() };
    } finally {
      clearTimeout(timer);
    }
  }

  return Object.freeze({ get });
}
