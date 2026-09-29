import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller.js';
import { DatabaseService } from './database/database.service.js';

describe('AppController', () => {
  let appController: AppController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        {
          provide: DatabaseService,
          useValue: { checkReadiness: vi.fn() },
        },
      ],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('root', () => {
    it('should return the API name', () => {
      expect(appController.getHello()).toBe('GymSaaS API');
    });
  });

  it('keeps the liveness endpoint independent of database readiness', () => {
    expect(appController.health()).toEqual({ status: 'ok' });
  });
});
