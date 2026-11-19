import { Test, type TestingModule } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

import { AppModule } from '../src/app.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { applyDemoRequestBodySizeGuard } from '../src/demo-requests/demo-requests.body-limit.js';
import { DemoRequestError } from '../src/demo-requests/demo-requests.contract.js';
import { DemoRequestsService } from '../src/demo-requests/demo-requests.service.js';

const KEY = '00000000-0000-4000-8000-0000000000ab';

const VALID = {
  fullName: 'Salma El Amrani',
  email: 'salma@example.ma',
  phone: '+212612345678',
  gymName: 'Atlas Gym',
};

describe('POST /demo-requests (public Book a Demo intake)', () => {
  let app: INestApplication;
  let submit: ReturnType<typeof vi.fn>;

  beforeAll(async () => {
    submit = vi.fn();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DatabaseService)
      .useValue({ checkReadiness: vi.fn() })
      .overrideProvider(DemoRequestsService)
      .useValue({ submit })
      .compile();
    app = moduleFixture.createNestApplication();
    applyDemoRequestBodySizeGuard(app as NestExpressApplication);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    submit.mockReset();
  });

  function post(body: unknown, headers: Record<string, string> = {}) {
    return request(app.getHttpServer()).post('/demo-requests').set(headers).send(body as object);
  }

  it('accepts one anonymous submission without any identity and returns no applicant data', async () => {
    submit.mockResolvedValue({ kind: 'created' });
    const response = await post(VALID, { 'Idempotency-Key': KEY }).expect(201);
    expect(response.body).toEqual({ status: 'pending' });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(submit).toHaveBeenCalledTimes(1);
    const [input, key, address] = submit.mock.calls[0];
    expect(input).toEqual(VALID);
    expect(key).toBe(KEY);
    expect(typeof address).toBe('string');
    expect(JSON.stringify(response.body)).not.toContain('salma');
  });

  it('does not require or trust an Authorization or organization header', async () => {
    submit.mockResolvedValue({ kind: 'created' });
    await post(VALID, {
      'Idempotency-Key': KEY,
      Authorization: 'Bearer synthetic-untrusted-token',
      'x-organization-id': '00000000-0000-4000-8000-000000000001',
    }).expect(201);
    const [input, , address] = submit.mock.calls[0];
    expect(input).toEqual(VALID);
    expect(address).not.toContain('synthetic');
  });

  it('returns 200 for a same-key replay and 201 for a new request', async () => {
    submit.mockResolvedValueOnce({ kind: 'created' });
    await post(VALID, { 'Idempotency-Key': KEY }).expect(201);
    submit.mockResolvedValueOnce({ kind: 'replayed' });
    const replay = await post(VALID, { 'Idempotency-Key': KEY }).expect(200);
    expect(replay.body).toEqual({ status: 'pending' });
  });

  it('normalizes email domain, phone, names and whitespace before storage', async () => {
    submit.mockResolvedValue({ kind: 'created' });
    await post(
      {
        fullName: '  Salma   El Amrani ',
        email: 'Salma@Example.MA',
        phone: '06 12 34 56 78',
        gymName: '  Atlas   Gym ',
      },
      { 'Idempotency-Key': KEY },
    ).expect(201);
    expect(submit.mock.calls[0][0]).toEqual({
      fullName: 'Salma El Amrani',
      email: 'Salma@example.ma',
      phone: '+212612345678',
      gymName: 'Atlas Gym',
    });
  });

  it.each([
    [{}, 'IDEMPOTENCY_KEY_REQUIRED'],
    [{ 'Idempotency-Key': 'not-a-uuid' }, 'INVALID_IDEMPOTENCY_KEY'],
    [{ 'Idempotency-Key': '   ' }, 'IDEMPOTENCY_KEY_REQUIRED'],
  ])('rejects a missing or malformed idempotency key %j', async (headers, code) => {
    const response = await post(VALID, headers as Record<string, string>).expect(400);
    expect(response.body.code).toBe(code);
    expect(submit).not.toHaveBeenCalled();
  });

  it('returns field-level validation errors without echoing values', async () => {
    const response = await post(
      { fullName: '', email: 'nope', phone: '123', gymName: 'G' },
      { 'Idempotency-Key': KEY },
    ).expect(400);
    expect(response.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      fields: { fullName: 'REQUIRED', email: 'INVALID', phone: 'INVALID' },
    });
    expect(JSON.stringify(response.body)).not.toContain('nope');
  });

  it.each([
    { status: 'approved' },
    { organizationId: '00000000-0000-4000-8000-000000000001' },
    { role: 'owner' },
    { userId: '00000000-0000-4000-8000-000000000002' },
    { consent: true },
    { submittedAt: '2026-10-19T00:00:00.000Z' },
    { id: '00000000-0000-4000-8000-000000000003' },
  ])('rejects injected fields: %j', async (extra) => {
    const response = await post({ ...VALID, ...extra }, { 'Idempotency-Key': KEY }).expect(400);
    expect(response.body.code).toBe('UNKNOWN_FIELD');
    expect(submit).not.toHaveBeenCalled();
  });

  it('rejects a body over the declared 8 KiB bound', async () => {
    const response = await post(
      { ...VALID, fullName: 'a'.repeat(9_000) },
      { 'Idempotency-Key': KEY },
    ).expect(413);
    expect(response.body.code).toBe('PAYLOAD_TOO_LARGE');
    expect(submit).not.toHaveBeenCalled();
  });

  it('maps a malformed JSON body to a validation error', async () => {
    const response = await request(app.getHttpServer())
      .post('/demo-requests')
      .set('Content-Type', 'application/json')
      .set('Idempotency-Key', KEY)
      .send('{not json');
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(submit).not.toHaveBeenCalled();
  });

  it('sanitizes a malformed body on alternate route casing', async () => {
    const response = await request(app.getHttpServer())
      .post('/DEMO-REQUESTS')
      .set('Content-Type', 'application/json')
      .set('Idempotency-Key', KEY)
      .send('{secret:salma@example.invalid');
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(response.body)).not.toContain('salma');
    expect(submit).not.toHaveBeenCalled();
  });

  it('returns a retryable 429 with Retry-After when a quota is exhausted', async () => {
    submit.mockRejectedValue(
      new DemoRequestError('RATE_LIMITED', { retryAfterSeconds: 120 }),
    );
    const response = await post(VALID, { 'Idempotency-Key': KEY }).expect(429);
    expect(response.headers['retry-after']).toBe('120');
    expect(response.body).toMatchObject({
      code: 'RATE_LIMITED',
      retryAfterSeconds: 120,
    });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('returns 409 for a key reused with a different body', async () => {
    submit.mockRejectedValue(new DemoRequestError('IDEMPOTENCY_CONFLICT'));
    const response = await post(VALID, { 'Idempotency-Key': KEY }).expect(409);
    expect(response.body.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('reports a service failure as 503 and never as success', async () => {
    submit.mockRejectedValue(new Error('connection terminated unexpectedly'));
    const response = await post(VALID, { 'Idempotency-Key': KEY }).expect(503);
    expect(response.body.code).toBe('SERVICE_UNAVAILABLE');
    expect(JSON.stringify(response.body)).not.toContain('connection terminated');
  });

  it('exposes no public read, list or update route', async () => {
    await request(app.getHttpServer()).get('/demo-requests').expect(404);
    await request(app.getHttpServer()).delete('/demo-requests').expect(404);
    await request(app.getHttpServer())
      .patch('/demo-requests')
      .send({ status: 'approved' })
      .expect(404);
  });
});
