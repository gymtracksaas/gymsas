import { AggregationTemporality, InMemoryMetricExporter } from '@opentelemetry/sdk-metrics';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-node';
import { createTelemetry, type Telemetry } from '../src/telemetry/telemetry.js';
import { readTelemetrySettings } from '../src/telemetry/telemetry.config.js';
import { type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PgDialect } from 'drizzle-orm/pg-core';
import request from 'supertest';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import type { CredentialGateRow } from '../src/auth/credential-gate.service.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { CredentialsModule } from '../src/credentials/credentials.module.js';
import { MembersModule } from '../src/members/members.module.js';
import { MembershipPlansModule } from '../src/membership-plans/membership-plans.module.js';
import { MembershipsModule } from '../src/memberships/memberships.module.js';
import { PaymentsModule } from '../src/payments/payments.module.js';
import { StaffModule } from '../src/staff/staff.module.js';
import { StaffRolesModule } from '../src/staff-roles/staff-roles.module.js';
import { MeModule } from '../src/me/me.module.js';
import { OwnerOnboardingModule } from '../src/owner-onboarding/owner-onboarding.module.js';

const actor = '00000000-0000-4000-8000-000000000096';
const org = '00000000-0000-4000-8000-000000000097';
const foreignOrg = '00000000-0000-4000-8000-000000000098';

// Actual production modules, services, credential evaluator and JWT guard.
// Only the verified identity and database transport are doubled. Real RLS and
// the first-site transition are covered in isolated PostgreSQL acceptance.
describe('new provisioning identity HTTP boundary', () => {
  let app: INestApplication;
  let telemetry: Telemetry;
  const logs = new InMemoryLogRecordExporter();
  const metrics = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  function failureCount() {
    return metrics.getMetrics().at(-1)?.scopeMetrics.flatMap((scope) => scope.metrics)
      .find((metric) => metric.descriptor.name === 'gymtrack.auth.failure.count')
      ?.dataPoints.reduce((total, point) => total + Number(point.value), 0) ?? 0;
  }
  let gate: CredentialGateRow;
  const dialect = new PgDialect();
  const execute = vi.fn(async (query) => {
    const text = dialect.sqlToQuery(query).sql;
    if (text.includes('credential_gate_allows_business_access'))
      return [{ allowed: false, organizationStatus: 'provisioning' }];
    if (text.includes('AS "platformAdmin"')) return [{ platformAdmin: false, memberships: [] }];
    if (text.includes('owner_first_site'))
      return [{ result: { state: 'ready', timezone: 'Africa/Casablanca' } }];
    if (text === "SELECT set_config('statement_timeout', $1, true)") return [{}];
    throw new Error('Unexpected business query');
  });
  beforeAll(async () => {
    const tx = {
      execute,
      select: (projection: Record<string, unknown>) => ({
        from: () => ({
          where: () => ({
            limit: async () =>
              'organizationStatus' in projection
                ? [{ gate, organizationStatus: 'provisioning' }]
                : [gate],
          }),
        }),
      }),
    };
    const database = {
      withIdentity: async (_id: string, work: (value: typeof tx) => unknown) =>
        work(tx),
      withIdentityWrite: async (
        _id: string,
        work: (value: typeof tx) => unknown,
      ) => work(tx),
    };
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule,
        MembersModule,
        MembershipPlansModule,
        MembershipsModule,
        PaymentsModule,
        StaffModule,
        StaffRolesModule,
        MeModule,
        CredentialsModule,
        OwnerOnboardingModule,
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue(database)
      .overrideProvider(SupabaseJwtService)
      .useValue({
        verify: async () => ({
          id: actor,
          credentialGeneration: 1,
          issuedAt: Math.floor(Date.now() / 1000),
        }),
      })
      .compile();
    app = module.createNestApplication();
    const settings = readTelemetrySettings({
      GYMTRACK_TELEMETRY_MODE: 'grafana',
      GRAFANA_LOCAL_OTLP_ENDPOINT: 'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp',
      GRAFANA_LOCAL_OTLP_HEADERS: 'Authorization=Basic synthetic-local',
    });
    if (!settings.enabled) throw new Error('Expected test telemetry');
    telemetry = createTelemetry(settings, {
      exporters: { log: logs, metric: metrics, trace: new InMemorySpanExporter() },
    });
    if (!telemetry.middleware) throw new Error('Missing test middleware');
    app.use(telemetry.middleware);
    await app.init();
  });
  beforeEach(() => {
    execute.mockClear();
    gate = {
      authUserId: actor,
      organizationId: org,
      operationId: null,
    staffOperationId: null,
      generation: 1,
      state: 'completed',
      issuedAt: new Date(Date.now() - 3600000),
      expiresAt: new Date(Date.now() + 3600000),
      invalidBefore: new Date(Date.now() - 1800000),
      completedAt: new Date(Date.now() - 1800000),
      revokedAt: null,
      mutationId: null,
      mutationKind: null,
      mutationStatus: null,
      mutationGeneration: null,
    };
  });
  afterAll(async () => {
    await app?.close();
    await telemetry?.shutdown();
  });

  it.each([
    [403, 'credential_gate_denied'],
    [503, 'credential_gate_unavailable'],
    [200, undefined],
  ] as const)('observes the context gate once on HTTP %i or skips success', async (status, category) => {
    if (status === 503) execute.mockRejectedValueOnce(new Error('private dependency failure'));
    if (status === 200) {
      execute.mockResolvedValueOnce([{ allowed: true, organizationStatus: 'active' }]);
    }
    await telemetry.flush();
    const before = failureCount();
    logs.reset();
    await request(app.getHttpServer()).get('/v1/me/context')
      .set('Authorization', 'Bearer synthetic').expect(status);
    await telemetry.flush();
    const completed = logs.getFinishedLogRecords().map((entry) => JSON.parse(String(entry.body)))
      .filter((entry) => entry.event === 'http.server.request.completed');
    expect(completed).toHaveLength(1);
    expect(completed[0].auth_failure).toBe(category);
    expect(failureCount() - before).toBe(category ? 1 : 0);
  });

  it.each(['change_required', 'completed'] as const)(
    'denies actual business modules with valid JWTs and %s credentials',
    async (state) => {
      gate = { ...gate, state };
      const routes = [
        '/members',
        '/membership-plans',
        '/memberships',
        '/membership-periods',
        '/payments',
        '/staff',
        '/staff-roles',
        '/staff-roles/permissions',
      ];
      for (const tenant of [org, foreignOrg]) {
        for (const path of routes) {
          await request(app.getHttpServer())
            .get(path)
            .set('Authorization', 'Bearer synthetic')
            .set('x-organization-id', tenant)
            .expect(403);
        }
        for (const path of [
          '/members',
          '/membership-plans',
          '/memberships',
          '/membership-periods',
          '/staff',
          '/staff-roles',
        ]) {
          await request(app.getHttpServer())
            .post(path)
            .send({})
            .set('Authorization', 'Bearer synthetic')
            .set('x-organization-id', tenant)
            .expect(403);
        }
      }
      await request(app.getHttpServer())
        .get('/v1/me/context')
        .set('Authorization', 'Bearer synthetic')
        .expect(403);
    },
  );
  it('preserves minimal status and first-site setup after completion', async () => {
    await request(app.getHttpServer())
      .get('/v1/me/onboarding')
      .set('Authorization', 'Bearer synthetic')
      .expect(200)
      .expect(({ body }) => {
        expect(body.organizationStatus).toBe('provisioning');
        expect(body.nextStep).toBe('create_first_site');
      });
    await request(app.getHttpServer())
      .get('/owner/onboarding/first-site')
      .set('Authorization', 'Bearer synthetic')
      .expect(200)
      .expect({ state: 'ready', timezone: 'Africa/Casablanca' });
  });
});
