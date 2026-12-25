import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createReadOnlyClient } from './evidence-http.mjs';

// All identities, tokens, URLs, and bodies below are synthetic test data.
// No test touches the network: every client receives an injected fetchImpl.

const TOKEN = 'synthetic-token-xyz-123';
const BASE_URL = 'https://gitlab-fixture.invalid/api/v4';

function readFixture(name) {
  const url = new URL(`./fixtures/evidence-collection/http/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), 'utf8'));
}

function jsonResponse(status, payload, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

function makeClient(fetchImpl, overrides = {}) {
  return createReadOnlyClient({
    baseUrl: BASE_URL,
    token: TOKEN,
    tokenHeader: 'PRIVATE-TOKEN',
    fetchImpl,
    timeoutMs: 5000,
    maxResponseBytes: 100000,
    ...overrides,
  });
}

function recordingFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  };
  return { fetchImpl, calls };
}

async function expectCode(promise, code, status) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected code ${code}, got ${error.code}: ${error.message}`);
    if (status !== undefined) assert.equal(error.status, status);
    return true;
  });
}

test('successful GET returns parsed body, lowercase headers, and request URL', async () => {
  const { fetchImpl, calls } = recordingFetch(() => jsonResponse(200, [{ id: 1 }], { 'X-Next-Page': '2', 'X-TOTAL-PAGES': '2' }));
  const client = makeClient(fetchImpl);

  const result = await client.get('/projects/86933795/merge_requests/12/notes', { per_page: 100, page: 2 });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(calls[0].init.headers['PRIVATE-TOKEN'], TOKEN);
  assert.equal(calls[0].init.headers.accept, 'application/json');
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.deepEqual(Object.keys(calls[0].init.headers).sort(), ['PRIVATE-TOKEN', 'accept']);
  assert.deepEqual(result.body, [{ id: 1 }]);
  assert.equal(result.headers['x-next-page'], '2');
  assert.equal(result.headers['x-total-pages'], '2');
  assert.equal(result.url, 'https://gitlab-fixture.invalid/api/v4/projects/86933795/merge_requests/12/notes?per_page=100&page=2');
  assert.deepEqual(Object.keys(result).sort(), ['body', 'headers', 'url']);
  assert.ok(!result.url.includes(TOKEN));
});

test('long slash runs preserve the service path prefix and credential boundary', async () => {
  const { fetchImpl, calls } = recordingFetch(() => jsonResponse(200, {}));
  const slashes = '/'.repeat(16_384);
  const baseUrl = `https://gitlab-fixture.invalid/api${slashes}v4${slashes}`;
  const client = makeClient(fetchImpl, { baseUrl });

  await expectCode(client.get('/../admin'), 'EVIDENCE_HTTP_CONFIGURATION');
  await expectCode(client.get('//elsewhere.invalid/admin'), 'EVIDENCE_HTTP_CONFIGURATION');
  assert.equal(calls.length, 0);

  const result = await client.get('/projects/1');
  assert.equal(result.url, `https://gitlab-fixture.invalid/api${slashes}v4/projects/1`);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers['PRIVATE-TOKEN'], TOKEN);
});

test('query values are encoded and scalar types are stringified', async () => {
  const { fetchImpl, calls } = recordingFetch(() => jsonResponse(200, {}));
  const client = makeClient(fetchImpl);

  await client.get('/search', { q: 'a b&c=d', page: 2, flag: true, absent: null, skipped: undefined });

  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get('q'), 'a b&c=d');
  assert.equal(url.searchParams.get('page'), '2');
  assert.equal(url.searchParams.get('flag'), 'true');
  assert.equal(url.searchParams.get('absent'), null);
  assert.equal(url.searchParams.get('skipped'), null);
});

test('synthetic valid fixtures pass through with pagination headers intact', async () => {
  for (const name of ['valid-gitlab-notes-page.json', 'valid-circleci-jobs-page.json']) {
    const fixture = readFixture(name);
    assert.equal(fixture.synthetic, true);
    const { fetchImpl } = recordingFetch(() => new Response(fixture.response.body, {
      status: fixture.response.status,
      headers: fixture.response.headers,
    }));
    const client = makeClient(fetchImpl, { baseUrl: 'https://api-fixture.invalid/api' });

    const result = await client.get(fixture.request.path, fixture.request.query);

    assert.deepEqual(result.body, JSON.parse(fixture.response.body));
    assert.equal(result.headers['content-type'], 'application/json');
    assert.ok(!result.url.includes(TOKEN));
  }
  const gitlab = readFixture('valid-gitlab-notes-page.json');
  const { fetchImpl } = recordingFetch(() => new Response(gitlab.response.body, {
    status: gitlab.response.status,
    headers: gitlab.response.headers,
  }));
  const client = makeClient(fetchImpl, { baseUrl: 'https://api-fixture.invalid/api' });
  const page = await client.get(gitlab.request.path, gitlab.request.query);
  assert.equal(page.headers['x-next-page'], '3');
  assert.equal(page.body.length, 2);
});

test('constructor rejects unsafe options without touching the network', async () => {
  const { fetchImpl, calls } = recordingFetch(() => jsonResponse(200, {}));
  const good = { baseUrl: BASE_URL, token: TOKEN, tokenHeader: 'PRIVATE-TOKEN', fetchImpl };

  const bad = [
    ['missing options', undefined],
    ['unknown option', { ...good, extra: 1 }],
    ['http baseUrl', { ...good, baseUrl: 'http://gitlab-fixture.invalid/api/v4' }],
    ['baseUrl with credentials', { ...good, baseUrl: 'https://user:pass@gitlab-fixture.invalid/api/v4' }],
    ['baseUrl with query', { ...good, baseUrl: 'https://gitlab-fixture.invalid/api/v4?x=1' }],
    ['baseUrl with fragment', { ...good, baseUrl: 'https://gitlab-fixture.invalid/api/v4#frag' }],
    ['empty baseUrl', { ...good, baseUrl: '' }],
    ['missing token', { ...good, token: undefined }],
    ['token with CRLF injection', { ...good, token: 'abc\r\nX-Injected: 1' }],
    ['token with leading space', { ...good, token: ' abc' }],
    ['token with trailing space', { ...good, token: 'abc ' }],
    ['tokenHeader with colon', { ...good, tokenHeader: 'Bad:Header' }],
    ['tokenHeader with CRLF', { ...good, tokenHeader: 'Bad\r\nHeader' }],
    ['tokenHeader empty', { ...good, tokenHeader: '' }],
    ['tokenHeader framing header', { ...good, tokenHeader: 'Host' }],
    ['tokenHeader Content-Length', { ...good, tokenHeader: 'content-length' }],
    ['non-function fetchImpl', { ...good, fetchImpl: 'nope' }],
    ['zero timeout', { ...good, timeoutMs: 0 }],
    ['fractional timeout', { ...good, timeoutMs: 1.5 }],
    ['excessive timeout', { ...good, timeoutMs: 60001 }],
    ['zero maxResponseBytes', { ...good, maxResponseBytes: 0 }],
    ['excessive maxResponseBytes', { ...good, maxResponseBytes: 10000001 }],
  ];
  for (const [label, options] of bad) {
    assert.throws(() => createReadOnlyClient(options), (error) => {
      assert.equal(error.code, 'EVIDENCE_HTTP_CONFIGURATION', `${label}: ${error.message}`);
      return true;
    }, label);
  }
  assert.equal(calls.length, 0);
});

test('default fetchImpl is accepted at construction and client is frozen', () => {
  const client = createReadOnlyClient({ baseUrl: BASE_URL, token: TOKEN, tokenHeader: 'PRIVATE-TOKEN' });
  assert.deepEqual(Object.keys(client), ['get']);
  assert.ok(Object.isFrozen(client));
});

test('get rejects non-relative or escaping paths before any request', async () => {
  const { fetchImpl, calls } = recordingFetch(() => jsonResponse(200, {}));
  const client = makeClient(fetchImpl);

  const badPaths = [
    'https://evil-fixture.invalid/projects/1',
    '//evil-fixture.invalid/projects/1',
    'projects/1',
    '',
    '/../admin',
    '/%2e%2e/admin',
    '/projects/%2E%2E/admin',
    '/projects/1?per_page=1',
    '/projects/1#frag',
    '/projects\\1',
    '/projects/1\r\nX-Injected: 1',
  ];
  for (const path of badPaths) {
    await expectCode(client.get(path), 'EVIDENCE_HTTP_CONFIGURATION');
  }
  assert.equal(calls.length, 0);
});

test('get rejects malformed query values before any request', async () => {
  const { fetchImpl, calls } = recordingFetch(() => jsonResponse(200, {}));
  const client = makeClient(fetchImpl);

  await expectCode(client.get('/x', []), 'EVIDENCE_HTTP_CONFIGURATION');
  await expectCode(client.get('/x', null), 'EVIDENCE_HTTP_CONFIGURATION');
  await expectCode(client.get('/x', { page: [1, 2] }), 'EVIDENCE_HTTP_CONFIGURATION');
  await expectCode(client.get('/x', { filter: { a: 1 } }), 'EVIDENCE_HTTP_CONFIGURATION');
  await expectCode(client.get('/x', { page: Number.NaN }), 'EVIDENCE_HTTP_CONFIGURATION');
  await expectCode(client.get('/x', { '': 'v' }), 'EVIDENCE_HTTP_CONFIGURATION');
  assert.equal(calls.length, 0);
});

test('redirects are denied and never followed', async () => {
  const fixture = readFixture('deny-redirect.json');
  const { fetchImpl, calls } = recordingFetch(() => new Response(fixture.response.body, {
    status: fixture.response.status,
    headers: fixture.response.headers,
  }));
  const client = makeClient(fetchImpl);

  await assert.rejects(client.get(fixture.request.path, fixture.request.query), (error) => {
    assert.equal(error.code, 'EVIDENCE_HTTP_REDIRECT_DENIED');
    assert.equal(error.status, 302);
    assert.ok(!error.message.includes('attacker-fixture'));
    assert.ok(!error.message.includes(TOKEN));
    return true;
  });
  assert.equal(calls.length, 1, 'redirect target must never be requested');
});

test('non-2xx errors are sanitized: no body, no token, stable status', async () => {
  const fixture = readFixture('deny-unauthorized.json');
  const { fetchImpl } = recordingFetch(() => new Response(fixture.response.body, {
    status: fixture.response.status,
    headers: fixture.response.headers,
  }));
  const client = makeClient(fetchImpl);

  await assert.rejects(client.get(fixture.request.path), (error) => {
    assert.equal(error.code, 'EVIDENCE_HTTP_ERROR');
    assert.equal(error.status, 401);
    assert.ok(!error.message.includes('glpat-synthetic-fake-token'));
    assert.ok(!error.message.includes(TOKEN));
    assert.ok(!error.message.includes('401 Unauthorized: token'));
    return true;
  });

  const rateLimited = makeClient(async () => jsonResponse(429, { message: 'slow down' }));
  await expectCode(rateLimited.get('/x'), 'EVIDENCE_HTTP_ERROR', 429);
});

test('non-JSON 200 responses fail closed without leaking the body', async () => {
  const fixture = readFixture('deny-not-json.json');
  const { fetchImpl } = recordingFetch(() => new Response(fixture.response.body, {
    status: fixture.response.status,
    headers: fixture.response.headers,
  }));
  const client = makeClient(fetchImpl);

  await assert.rejects(client.get(fixture.request.path), (error) => {
    assert.equal(error.code, 'EVIDENCE_HTTP_INVALID_JSON');
    assert.ok(!error.message.includes('synthetic login page'));
    return true;
  });
});

test('response size limit: exact fit passes, one byte over fails, lying content-length still caught', async () => {
  const payload = JSON.stringify({ data: 'x'.repeat(50) });
  const exact = makeClient(async () => new Response(payload), { maxResponseBytes: payload.length });
  const ok = await exact.get('/x');
  assert.deepEqual(ok.body, JSON.parse(payload));

  const over = makeClient(async () => new Response(payload), { maxResponseBytes: payload.length - 1 });
  await expectCode(over.get('/x'), 'EVIDENCE_HTTP_RESPONSE_TOO_LARGE');

  // Declared length lies (small), actual streamed bytes exceed the cap.
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(payload));
      controller.close();
    },
  });
  const lying = makeClient(async () => new Response(stream, { headers: { 'content-length': '4' } }), {
    maxResponseBytes: 10,
  });
  await expectCode(lying.get('/x'), 'EVIDENCE_HTTP_RESPONSE_TOO_LARGE');
});

test('timeout bounds a fetch that never resolves', async () => {
  const client = makeClient((url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')));
  }), { timeoutMs: 50 });
  const started = Date.now();
  await expectCode(client.get('/x'), 'EVIDENCE_HTTP_TIMEOUT');
  // quarantine: #109 existing wall-clock expiry/deadline assertion
  assert.ok(Date.now() - started < 2000, 'timeout must fire promptly');
});

test('timeout bounds response-body reading, not just the fetch', async () => {
  const hanging = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"partial":'));
      // Never closes: simulates a stalled body.
    },
  });
  const client = makeClient(async () => new Response(hanging), { timeoutMs: 50 });
  const started = Date.now();
  await expectCode(client.get('/x'), 'EVIDENCE_HTTP_TIMEOUT');
  // quarantine: #109 existing wall-clock expiry/deadline assertion
  assert.ok(Date.now() - started < 2000, 'body read must respect the deadline');
});

test('network failures are sanitized', async () => {
  const client = makeClient(async () => {
    throw new Error(`connect failed to https://gitlab-fixture.invalid with token ${TOKEN}`);
  });
  await assert.rejects(client.get('/x'), (error) => {
    assert.equal(error.code, 'EVIDENCE_HTTP_NETWORK');
    assert.ok(!error.message.includes(TOKEN));
    assert.ok(!error.message.includes('gitlab-fixture'));
    return true;
  });
});

test('malformed fetch results fail closed', async () => {
  await expectCode(makeClient(async () => undefined).get('/x'), 'EVIDENCE_HTTP_MALFORMED_RESPONSE');
  await expectCode(makeClient(async () => ({ status: 'ok' })).get('/x'), 'EVIDENCE_HTTP_MALFORMED_RESPONSE');
});

test('invalid UTF-8 bodies fail closed', async () => {
  const bad = new Response(new Uint8Array([0xff, 0xfe, 0x7b]));
  const client = makeClient(async () => bad);
  await expectCode(client.get('/x'), 'EVIDENCE_HTTP_INVALID_JSON');
});

test('raw JSON rejects duplicate decoded keys, unsafe integers and invalid UTF-8', async () => {
  for (const text of ['{"id":1,"id":2}', '{"id":1,"\\u0069d":2}', '{"a":{"x":1,"x":2}}', '{"id":9007199254740993}']) {
    await expectCode(makeClient(async () => new Response(text)).get('/x'), 'EVIDENCE_HTTP_INVALID_JSON');
  }
  await expectCode(makeClient(async () => new Response(new Uint8Array([0xff]))).get('/x'), 'EVIDENCE_HTTP_INVALID_JSON');
  const body = { a: [1, { x: 'escaped " , }', y: 0.5 }], b: null };
  assert.deepEqual((await makeClient(async () => jsonResponse(200, body)).get('/x')).body, body);
});

test('whole-request deadline bounds fetch and text readers that ignore abort', async () => {
  const never = () => new Promise(() => {});
  for (const fetchImpl of [never, async () => ({ status: 200, headers: {}, text: never })]) {
    await expectCode(makeClient(fetchImpl, { timeoutMs: 20 }).get('/x'), 'EVIDENCE_HTTP_TIMEOUT');
  }
});

test('a stuck stream cancellation cannot hold up a completed response', async () => {
  let read = false;
  const client = makeClient(async () => ({ status: 200, headers: {}, body: {
    getReader: () => ({
      async read() { if (read) return { done: true }; read = true; return { value: new TextEncoder().encode('{}'), done: false }; },
      cancel: () => new Promise(() => {}),
    }),
  } }), { timeoutMs: 50 });
  assert.deepEqual((await client.get('/x')).body, {});
});
