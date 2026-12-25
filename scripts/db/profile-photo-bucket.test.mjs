import assert from 'node:assert/strict';
import test from 'node:test';
import { provisionPhotoBucket } from './profile-photo-bucket.mjs';

const env = { SUPABASE_URL: 'https://project.example.test', SUPABASE_SECRET_KEY: 'sb_secret_synthetic' };
const ready = { public: false, file_size_limit: 50_000, allowed_mime_types: ['image/webp'] };

function storage(bucket) {
  const calls = [];
  let current = bucket;
  const request = async (url, init) => {
    calls.push(`${init.method} ${url.pathname}`);
    if (init.method !== 'GET') current = JSON.parse(init.body);
    return current ? Response.json(current) : Response.json({ statusCode: '404', error: 'Bucket not found' }, { status: 400 });
  };
  return { calls, request, current: () => current };
}

test('a check never changes the bucket and fails when it is missing or public', async () => {
  for (const [bucket, reason] of [[null, /missing/], [{ ...ready, public: true }, /misconfigured/]]) {
    const { calls, request } = storage(bucket);
    await assert.rejects(provisionPhotoBucket({ args: ['--check'], env, request }), reason);
    assert.deepEqual(calls, ['GET /storage/v1/bucket/gymtrack-profile-photos']);
  }
  assert.match(await provisionPhotoBucket({ args: ['--check'], env, request: storage(ready).request }), /ready/);
});

test('an apply creates or corrects the private bucket through the Storage API', async () => {
  for (const [bucket, method] of [[null, 'POST /storage/v1/bucket'], [{ ...ready, public: true }, 'PUT /storage/v1/bucket/gymtrack-profile-photos']]) {
    const target = storage(bucket);
    await provisionPhotoBucket({ args: ['--apply', 'project.example.test'], env, request: target.request });
    assert.equal(target.calls[1], method);
    assert.equal(target.current().public, false);
    assert.equal(target.current().file_size_limit, 50_000);
  }
});

test('an apply refuses a different host and an unavailable provider', async () => {
  const target = storage(null);
  await assert.rejects(provisionPhotoBucket({ args: ['--apply', 'other.example.test'], env, request: target.request }), /does not match/);
  assert.deepEqual(target.calls, []);
  const outage = async () => new Response(null, { status: 500 });
  await assert.rejects(provisionPhotoBucket({ args: ['--apply', 'project.example.test'], env, request: outage }), /HTTP 500/);
});

test('the secret is sent over plain HTTP only to a loopback host', async () => {
  for (const url of ['http://project.example.test', 'http://localhost.example.test', 'ftp://localhost']) {
    const { calls, request } = storage(ready);
    await assert.rejects(provisionPhotoBucket({ args: ['--check'], env: { ...env, SUPABASE_URL: url }, request }), /must use https/);
    assert.deepEqual(calls, []);
  }
  for (const url of ['http://localhost:54321', 'http://127.0.0.1:54321', 'http://[::1]:54321']) {
    assert.match(await provisionPhotoBucket({ args: ['--check'], env: { ...env, SUPABASE_URL: url }, request: storage(ready).request }), /ready/);
  }
});
