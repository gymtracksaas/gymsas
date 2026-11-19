import { Controller, Get, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { allowAllCredentialGate } from './support/credential-gate-test-double.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { CurrentUser } from '../src/auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../src/auth/auth-user.js';
import { CustomerDomainHttp } from '../src/customer-domain/contracts/customer-http.decorator.js';
import { CustomerDomainError } from '../src/customer-domain/errors/customer-domain.error.js';

@CustomerDomainHttp()
@Controller('test/customer-foundation')
class FoundationTestController {
  @Get()
  read(@CurrentUser() user: AuthenticatedUser) {
    return { userId: user.id };
  }

  @Get('conflict')
  conflict() {
    throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
  }

  @Get('failure')
  failure() {
    throw new Error('private SQL constraint details');
  }
}

describe('customer HTTP foundation without business routes', () => {
  let app: INestApplication;
  const verify = vi.fn();
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [FoundationTestController],
      providers: [
        SupabaseJwtGuard,
        { provide: CredentialGateService, useValue: allowAllCredentialGate },
        { provide: SupabaseJwtService, useValue: { verify } },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  beforeEach(() => {
    verify.mockReset();
    verify.mockResolvedValue({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
  });
  afterAll(async () => {
    await app.close();
  });

  it('reuses JWT verification and CurrentUser with private success caching', async () => {
    await request(app.getHttpServer())
      .get('/test/customer-foundation')
      .set('Authorization', 'Bearer synthetic')
      .expect(200)
      .expect('Cache-Control', 'private, no-store')
      .expect({ userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
    expect(verify).toHaveBeenCalledWith('synthetic');
  });
  it('formats and prevents caching of guard errors', async () => {
    await request(app.getHttpServer())
      .get('/test/customer-foundation')
      .expect(401)
      .expect('Cache-Control', 'private, no-store')
      .expect({
        statusCode: 401,
        error: 'Unauthorized',
        code: 'UNAUTHENTICATED',
        message: 'Not authenticated',
      });
  });
  it('preserves domain conflict codes', async () => {
    await request(app.getHttpServer())
      .get('/test/customer-foundation/conflict')
      .set('Authorization', 'Bearer synthetic')
      .expect(409)
      .expect('Cache-Control', 'private, no-store')
      .expect({
        statusCode: 409,
        error: 'Conflict',
        code: 'ORGANIZATION_NOT_ACTIVE',
        message: 'Organization is not active',
      });
  });
  it('hides unexpected diagnostics and caches no errors', async () => {
    await request(app.getHttpServer())
      .get('/test/customer-foundation/failure')
      .set('Authorization', 'Bearer synthetic')
      .expect(500)
      .expect('Cache-Control', 'private, no-store')
      .expect({
        statusCode: 500,
        error: 'Internal Server Error',
        code: 'INTERNAL_ERROR',
        message: 'Unexpected error',
      });
  });
});
