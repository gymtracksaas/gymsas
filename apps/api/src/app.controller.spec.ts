import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller.js';
import {
  DatabaseService,
  type DatabaseReadiness,
} from './database/database.service.js';

const ready: DatabaseReadiness = {
  connection: 'available',
  runtimeRoleMatchesSessionUser: true,
  runtimeRoleBypassesRls: false,
  organizationsRlsActive: true,
  runtimeRoleIsExpected: true,
  runtimeRoleIsSuperuser: false,
  runtimeRoleOwnsBusinessTables: false,
  businessTablesRlsActive: true,
  credentialGateSchemaReady: true,
  roleEditSchemaReady: true,
  staffCreationSchemaReady: true,
  assignmentEditSchemaReady: true,
};

describe('AppController', () => {
  let appController: AppController;
  const checkReadiness = vi.fn<DatabaseService['checkReadiness']>();

  beforeEach(async () => {
    checkReadiness.mockReset();
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        {
          provide: DatabaseService,
          useValue: { checkReadiness },
        },
      ],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  it('keeps the liveness endpoint independent of database readiness', () => {
    expect(appController.health()).toEqual({ status: 'ok' });
    expect(checkReadiness).not.toHaveBeenCalled();
  });

  it('reports ready only when every required check passes', async () => {
    checkReadiness.mockResolvedValue(ready);
    await expect(appController.databaseHealth()).resolves.toEqual({
      status: 'ok',
      checks: ready,
    });
  });

  it.each([
    { runtimeRoleMatchesSessionUser: false },
    { runtimeRoleBypassesRls: true },
    { runtimeRoleIsExpected: false },
    { runtimeRoleIsSuperuser: true },
    { runtimeRoleOwnsBusinessTables: true },
    { organizationsRlsActive: false },
    { businessTablesRlsActive: false },
    { credentialGateSchemaReady: false },
    { roleEditSchemaReady: false },
    { staffCreationSchemaReady: false },
    { assignmentEditSchemaReady: false },
  ])('rejects an unsafe or incompatible database: %j', async (unsafe) => {
    checkReadiness.mockResolvedValue({
      ...ready,
      ...unsafe,
    });
    await expect(appController.databaseHealth()).rejects.toThrow(
      'Database is not ready',
    );
  });

  it('does not accept a readiness result without the new schema check', async () => {
    const missingCheck = { ...ready };
    Reflect.deleteProperty(missingCheck, 'credentialGateSchemaReady');
    checkReadiness.mockResolvedValue(missingCheck);
    await expect(appController.databaseHealth()).rejects.toThrow(
      'Database is not ready',
    );
  });

  it('does not accept a readiness result without the GYM-84 schema check', async () => {
    const missingCheck = { ...ready };
    Reflect.deleteProperty(missingCheck, 'roleEditSchemaReady');
    checkReadiness.mockResolvedValue(missingCheck);
    await expect(appController.databaseHealth()).rejects.toThrow(
      'Database is not ready',
    );
  });

  it('does not accept a readiness result without the GYM-83 schema check', async () => {
    const missingCheck = { ...ready };
    Reflect.deleteProperty(missingCheck, 'staffCreationSchemaReady');
    checkReadiness.mockResolvedValue(missingCheck);
    await expect(appController.databaseHealth()).rejects.toThrow('Database is not ready');
  });

  it('coalesces concurrent healthy checks and caches the healthy result briefly without caching failures', async () => {
    vi.useFakeTimers();
    try {
      let release!: (value: DatabaseReadiness) => void;
      checkReadiness.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
      const first = appController.databaseHealth();
      const second = appController.databaseHealth();
      release(ready);
      await expect(Promise.all([first, second])).resolves.toEqual([
        { status: 'ok', checks: ready },
        { status: 'ok', checks: ready },
      ]);
      expect(checkReadiness).toHaveBeenCalledTimes(1);

      await expect(appController.databaseHealth()).resolves.toEqual({ status: 'ok', checks: ready });
      expect(checkReadiness).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(5_001);
      checkReadiness.mockRejectedValueOnce(new Error('db down'));
      await expect(appController.databaseHealth()).rejects.toThrow('Database is not ready');
      checkReadiness.mockResolvedValueOnce(ready);
      await expect(appController.databaseHealth()).resolves.toEqual({ status: 'ok', checks: ready });
      expect(checkReadiness).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hides missing-table details and keeps liveness available', async () => {
    checkReadiness.mockRejectedValue(
      new Error('42P01 private.credential_gates'),
    );
    await expect(appController.databaseHealth()).rejects.toThrow(
      'Database is not ready',
    );
    expect(appController.health()).toEqual({ status: 'ok' });
  });
});
