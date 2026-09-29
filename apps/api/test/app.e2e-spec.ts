import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from './../src/app.module.js';
import { DatabaseService } from './../src/database/database.service.js';

describe('AppController (e2e)', () => {
  let app: INestApplication;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DatabaseService)
      .useValue({ ping: vi.fn().mockResolvedValue(true) })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('GymSaaS API');
  });

  it('/health (GET)', () => {
    return request(app.getHttpServer())
      .get('/health')
      .expect(200)
      .expect({ status: 'ok' });
  });

  it('does not expose organization collection routes without the Wave 1 auth foundation', async () => {
    await request(app.getHttpServer()).get('/organizations').expect(404);
    await request(app.getHttpServer())
      .post('/organizations')
      .send({ name: 'Example', slug: 'example' })
      .expect(404);
  });

  it('/health/database (GET)', () => {
    return request(app.getHttpServer())
      .get('/health/database')
      .expect(200)
      .expect({ database: 'connected' });
  });

  it('/health/database (GET) reports unsafe runtime role as unavailable', async () => {
    const database = app.get(DatabaseService);
    vi.spyOn(database, 'ping').mockResolvedValue(false);

    await request(app.getHttpServer())
      .get('/health/database')
      .expect(503)
      .expect({
        error: 'Service Unavailable',
        message: 'Database is not ready',
        statusCode: 503,
    });
  });

  it('/health/database (GET) hides database connection errors', async () => {
    const database = app.get(DatabaseService);
    vi.spyOn(database, 'ping').mockRejectedValue(new Error('private connection detail'));

    await request(app.getHttpServer())
      .get('/health/database')
      .expect(503)
      .expect({
        error: 'Service Unavailable',
        message: 'Database is not ready',
        statusCode: 503,
      });
  });

  afterEach(async () => {
    await app.close();
  });
});
