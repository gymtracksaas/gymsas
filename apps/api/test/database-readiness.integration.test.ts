import {
  Controller,
  Get,
  type INestApplication,
  UseGuards,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { AppController } from '../src/app.controller.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import {
  customerFixture,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

@Controller('readiness-test/protected')
@UseGuards(SupabaseJwtGuard)
class ProtectedReadinessController {
  @Get()
  read() {
    return { allowed: true };
  }
}

describe.sequential('onboarding cutover schema and API readiness compatibility', () => {
  let harness: CustomerPostgresHarness | undefined;
  let app: INestApplication | undefined;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ throughVersion: '20261019220000' });
    const module = await Test.createTestingModule({
      controllers: [AppController, ProtectedReadinessController],
      providers: [
        { provide: DatabaseService, useValue: harness.database },
        CredentialGateService,
        SupabaseJwtGuard,
        {
          provide: SupabaseJwtService,
          useValue: {
            verify: async () => ({ id: customerFixture.atlasOwner }),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  }, 180000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  const server = () => {
    if (!app) throw new Error('Isolated app was not initialized');
    return app.getHttpServer();
  };
  const database = () => {
    if (!harness) throw new Error('Isolated database was not initialized');
    return harness;
  };
  const unavailable = {
    error: 'Service Unavailable',
    message: 'Database is not ready',
    statusCode: 503,
  };

  it('rejects the 220000 schema while preserving liveness and fail-closed authentication', async () => {
    await request(server()).get('/health').expect(200).expect({ status: 'ok' });
    await request(server())
      .get('/health/database')
      .expect(503)
      .expect(unavailable);
    await request(server())
      .get('/readiness-test/protected')
      .set('Authorization', 'Bearer synthetic-test-token')
      .expect(503)
      .expect(({ body }) => {
        expect(body.code).toBe('CREDENTIAL_STATUS_UNAVAILABLE');
      });
  });

  it('becomes ready only after the complete onboarding cutover is applied in order', async () => {
    for (const name of [
      '20261019230000_provisioning_operations.sql',
      '20261020000000_credential_onboarding.sql',
      '20261020010000_owner_first_site.sql',
      '20261020020000_signup_invitation_cutover.sql',
      '20261023010000_staff_role_permission_editing.sql',
      '20261023020000_credential_staff_eligibility.sql',
      '20261023020001_staff_creation.sql',
      '20261023030000_staff_assignment_editing.sql',
      '20261023040000_staff_reissue_admin_read.sql',
      '20261024000000_provisioning_business_access.sql',
    ]) {
      const migration = readFileSync(
        new URL(`../../../supabase/migrations/${name}`, import.meta.url),
        'utf8',
      );
      await database().admin.unsafe(migration);
      await database()
        .admin`INSERT INTO supabase_migrations.schema_migrations VALUES (${name.slice(0, 14)})`;
      if (!name.startsWith('20261024000000')) {
        await request(server())
          .get('/health/database')
          .expect(503)
          .expect(unavailable);
      }
    }
    const ready = await request(server()).get('/health/database').expect(200);
    expect(ready.body.checks).toMatchObject({
      runtimeRoleIsExpected: true,
      runtimeRoleIsSuperuser: false,
      runtimeRoleBypassesRls: false,
      businessTablesRlsActive: true,
      credentialGateSchemaReady: true,
      roleEditSchemaReady: true,
      assignmentEditSchemaReady: true,
    });
    await request(server())
      .get('/readiness-test/protected')
      .set('Authorization', 'Bearer synthetic-test-token')
      .expect(200)
      .expect({ allowed: true });
  });

  it('rejects missing FORCE RLS on the credential gate', async () => {
    try {
      await database()
        .admin`ALTER TABLE private.credential_gates NO FORCE ROW LEVEL SECURITY`;
      expect(
        (await database().database.checkReadiness()).credentialGateSchemaReady,
      ).toBe(false);
      await request(server())
        .get('/health/database')
        .expect(503)
        .expect(unavailable);
    } finally {
      await database()
        .admin`ALTER TABLE private.credential_gates FORCE ROW LEVEL SECURITY`;
    }
    expect(
      (await database().database.checkReadiness()).credentialGateSchemaReady,
    ).toBe(true);
  });

  it('rejects missing FORCE RLS on the assignment edit intents', async () => {
    try {
      await database()
        .admin`ALTER TABLE private.staff_assignment_edit_intents NO FORCE ROW LEVEL SECURITY`;
      expect(
        (await database().database.checkReadiness()).assignmentEditSchemaReady,
      ).toBe(false);
      await request(server())
        .get('/health/database')
        .expect(503)
        .expect(unavailable);
    } finally {
      await database()
        .admin`ALTER TABLE private.staff_assignment_edit_intents FORCE ROW LEVEL SECURITY`;
    }
    expect(
      (await database().database.checkReadiness()).assignmentEditSchemaReady,
    ).toBe(true);
  });

  it('rejects an incomplete credential read projection without exposing database details', async () => {
    try {
      await database()
        .admin`ALTER TABLE private.credential_gates RENAME COLUMN mutation_generation TO missing_mutation_generation`;
      await request(server())
        .get('/health/database')
        .expect(503)
        .expect(unavailable);
    } finally {
      await database()
        .admin`ALTER TABLE private.credential_gates RENAME COLUMN missing_mutation_generation TO mutation_generation`;
    }
    await request(server()).get('/health/database').expect(200);
  });

  it('rejects missing runtime SELECT access to a required gate column', async () => {
    try {
      await database()
        .admin`REVOKE SELECT (mutation_generation) ON private.credential_gates FROM gymtrack_runtime`;
      await request(server())
        .get('/health/database')
        .expect(503)
        .expect(unavailable);
    } finally {
      await database()
        .admin`GRANT SELECT (mutation_generation) ON private.credential_gates TO gymtrack_runtime`;
    }
    await request(server()).get('/health/database').expect(200);
  });

  it('rejects missing FORCE RLS on the role edit intent table', async () => {
    try {
      await database().admin`ALTER TABLE private.staff_role_edit_intents NO FORCE ROW LEVEL SECURITY`;
      expect((await database().database.checkReadiness()).roleEditSchemaReady).toBe(false);
      await request(server()).get('/health/database').expect(503).expect(unavailable);
    } finally {
      await database().admin`ALTER TABLE private.staff_role_edit_intents FORCE ROW LEVEL SECURITY`;
    }
    expect((await database().database.checkReadiness()).roleEditSchemaReady).toBe(true);
  });

  it('rejects a missing edit revision column or edit-intent projection', async () => {
    try {
      await database().admin`ALTER TABLE app.staff_roles RENAME COLUMN edit_revision TO missing_edit_revision`;
      await request(server()).get('/health/database').expect(503).expect(unavailable);
    } finally {
      await database().admin`ALTER TABLE app.staff_roles RENAME COLUMN missing_edit_revision TO edit_revision`;
    }
    try {
      await database().admin`ALTER TABLE private.staff_role_edit_intents RENAME COLUMN impact_snapshot TO missing_impact_snapshot`;
      await request(server()).get('/health/database').expect(503).expect(unavailable);
    } finally {
      await database().admin`ALTER TABLE private.staff_role_edit_intents RENAME COLUMN missing_impact_snapshot TO impact_snapshot`;
    }
    await request(server()).get('/health/database').expect(200);
  });
});
