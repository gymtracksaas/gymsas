import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { MembershipsModule } from '../src/memberships/memberships.module.js';
import { MembershipsReadService } from '../src/memberships/memberships-read.service.js';
import { MembershipsWriteService } from '../src/memberships/memberships-write.service.js';

/**
 * GYM-92 — real NestJS module wiring for the Membership routes.
 *
 * The Membership services inject the rollout state, so the module graph must
 * provide it. Compiling a service directly with a mock proves nothing about
 * the DI graph: only the real module can show that Nest can construct the
 * services with the production providers.
 */
describe('MembershipsModule wiring (GYM-92)', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalActions = process.env.RBAC_CUSTOM_ROLE_ACTIONS;

  beforeEach(() => {
    // The runtime client is lazy: no connection is attempted while the module
    // graph is resolved.
    process.env.DATABASE_URL = 'postgresql://gymtrack_runtime@127.0.0.1:1/postgres';
  });

  afterEach(() => {
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalActions === undefined) delete process.env.RBAC_CUSTOM_ROLE_ACTIONS;
    else process.env.RBAC_CUSTOM_ROLE_ACTIONS = originalActions;
  });

  it('resolves the services and their injected rollout state', async () => {
    process.env.RBAC_CUSTOM_ROLE_ACTIONS = 'memberships.read,memberships.create,memberships.update';
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), DatabaseModule, MembershipsModule],
    }).compile();
    const app = module.createNestApplication();
    await app.init();

    try {
      const read = app.get(MembershipsReadService);
      const write = app.get(MembershipsWriteService);
      expect(read).toBeInstanceOf(MembershipsReadService);
      expect(write).toBeInstanceOf(MembershipsWriteService);

      // The rollout state the services hold is the one the module provides.
      const rollout = app.get(RbacRolloutState);
      expect(rollout.isActionEnabled('memberships.read')).toBe(true);
      expect(rollout.isActionEnabled('memberships.create')).toBe(true);
      expect(rollout.isActionEnabled('memberships.update')).toBe(true);
      expect(
        (read as unknown as { rbacRollout: RbacRolloutState }).rbacRollout,
      ).toBe(rollout);
      expect(
        (write as unknown as { rbacRollout: RbacRolloutState }).rbacRollout,
      ).toBe(rollout);
    } finally {
      await app.close();
    }
  });

  it('keeps the deployed default fail-closed when no action is activated', async () => {
    delete process.env.RBAC_CUSTOM_ROLE_ACTIONS;
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), DatabaseModule, MembershipsModule],
    }).compile();
    const app = module.createNestApplication();
    await app.init();

    try {
      const rollout = app.get(RbacRolloutState);
      expect(rollout.enabled()).toEqual([]);
      expect(rollout.customRolesEnabled).toBe(false);
      expect(
        (app.get(MembershipsReadService) as unknown as { rbacRollout: RbacRolloutState })
          .rbacRollout,
      ).toBe(rollout);
    } finally {
      await app.close();
    }
  });
});
