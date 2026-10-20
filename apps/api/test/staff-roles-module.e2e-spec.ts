import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { StaffRolesModule } from '../src/staff-roles/staff-roles.module.js';
import { StaffRolesReadService } from '../src/staff-roles/staff-roles-read.service.js';
import { StaffRolesWriteService } from '../src/staff-roles/staff-roles-write.service.js';

/**
 * GYM-82 — real NestJS module wiring for the Owner role directory.
 *
 * The role services inject the rollout state and the audit service, so the
 * module graph has to provide both. Compiling a service directly with a mock
 * proves nothing about the DI graph: only the real module can show that Nest
 * can construct the controller and its services. This suite compiles the
 * production StaffRolesModule.
 */
describe('StaffRolesModule wiring (GYM-82)', () => {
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

  it('resolves the services and their injected dependencies', async () => {
    process.env.RBAC_CUSTOM_ROLE_ACTIONS = 'members.read';
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule,
        StaffRolesModule,
      ],
    }).compile();
    const app = module.createNestApplication();
    await app.init();

    try {
      const read = app.get(StaffRolesReadService);
      const write = app.get(StaffRolesWriteService);
      expect(read).toBeInstanceOf(StaffRolesReadService);
      expect(write).toBeInstanceOf(StaffRolesWriteService);

      // The rollout state the read service holds is the one the module provides.
      const rollout = app.get(RbacRolloutState);
      expect(rollout.isActionEnabled('members.read')).toBe(true);
      expect(
        (read as unknown as { rbacRollout: RbacRolloutState }).rbacRollout,
      ).toBe(rollout);

      // The audit service the create path records its event with is the shared
      // one, not a second implementation.
      expect(
        (write as unknown as { audit: AdminAuditService }).audit,
      ).toBeInstanceOf(AdminAuditService);
    } finally {
      await app.close();
    }
  });

  it('keeps the deployed default fail-closed when no action is activated', async () => {
    delete process.env.RBAC_CUSTOM_ROLE_ACTIONS;
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule,
        StaffRolesModule,
      ],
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

  it('serves the static catalogue route before the role parameter route', async () => {
    const calls: string[] = [];
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule,
        StaffRolesModule,
      ],
    })
      .overrideProvider(SupabaseJwtService)
      .useValue({
        verify: async () => ({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }),
      })
      .overrideProvider(StaffRolesReadService)
      .useValue({
        list: async () => {
          calls.push('list');
          return { items: [], limit: 25, offset: 0, hasMore: false };
        },
        get: async (_user: unknown, _organization: string, roleId: string) => {
          calls.push(`get:${roleId}`);
          return {
            id: roleId,
            organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            name: 'Front desk',
            catalogVersion: 1,
            permissions: [],
            createdAt: '2026-10-20T09:00:00.000Z',
          };
        },
        permissionCatalogMetadata: async () => {
          calls.push('permissions');
          return { catalogVersion: 1, items: [] };
        },
      })
      .compile();
    const app = module.createNestApplication();
    await app.init();

    try {
      const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const server = app.getHttpServer();
      await request(server)
        .get('/staff-roles/permissions')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(200);
      expect(calls).toEqual(['permissions']);

      await request(server)
        .get('/staff-roles/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(200);
      expect(calls).toEqual([
        'permissions',
        'get:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      ]);
    } finally {
      await app.close();
    }
  });
});
