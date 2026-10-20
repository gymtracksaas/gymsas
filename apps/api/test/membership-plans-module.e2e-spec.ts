import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { MembershipPlansModule } from '../src/membership-plans/membership-plans.module.js';
import { MembershipPlansReadService } from '../src/membership-plans/membership-plans-read.service.js';
import { MembershipPlansWriteService } from '../src/membership-plans/membership-plans-write.service.js';

/**
 * GYM-91 — real NestJS module wiring for the Plan routes.
 *
 * The Plan read service injects the rollout state, so the module graph must
 * provide it. Compiling a service directly with a mock proves nothing about
 * the DI graph: only the real module can show that Nest can construct the
 * service. This suite compiles the production MembershipPlansModule.
 */
describe('MembershipPlansModule wiring (GYM-91)', () => {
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

  it('resolves the read service and its injected rollout state', async () => {
    process.env.RBAC_CUSTOM_ROLE_ACTIONS = 'plans.read';
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), DatabaseModule, MembershipPlansModule],
    }).compile();
    const app = module.createNestApplication();
    await app.init();

    try {
      const read = app.get(MembershipPlansReadService);
      const write = app.get(MembershipPlansWriteService);
      expect(read).toBeInstanceOf(MembershipPlansReadService);
      expect(write).toBeInstanceOf(MembershipPlansWriteService);

      // The rollout state the service holds is the one the module provides.
      const rollout = app.get(RbacRolloutState);
      expect(rollout.isActionEnabled('plans.read')).toBe(true);
      expect(
        (read as unknown as { rbacRollout: RbacRolloutState }).rbacRollout,
      ).toBe(rollout);
    } finally {
      await app.close();
    }
  });

  it('keeps the deployed default fail-closed when no action is activated', async () => {
    delete process.env.RBAC_CUSTOM_ROLE_ACTIONS;
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), DatabaseModule, MembershipPlansModule],
    }).compile();
    const app = module.createNestApplication();
    await app.init();

    try {
      const rollout = app.get(RbacRolloutState);
      expect(rollout.enabled()).toEqual([]);
      expect(rollout.customRolesEnabled).toBe(false);
    } finally {
      await app.close();
    }
  });
});
