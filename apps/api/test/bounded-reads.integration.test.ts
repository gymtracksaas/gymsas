import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import { buildRbacTestApp, memberApi } from './support/member-rbac-support.js';

const { atlas, rif, atlasOwner, dualUser } = customerFixture;
const users: Record<string, string> = { owner: atlasOwner, dual: dualUser };

let harness: CustomerPostgresHarness | undefined;
let app: INestApplication;

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  app = await buildRbacTestApp({
    database: harness.database,
    rollout: new RbacRolloutState(),
    verifyJwt: async (token) => {
      const user = users[token];
      if (!user) throw new Error('Invalid synthetic JWT');
      return { id: user };
    },
  });
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

async function backend() {
  const [state] = await harness!.database.db.execute<{ pid: number; identity: string | null; statement: string; lock: string }>(sql`
    SELECT pg_backend_pid() AS pid,
      nullif(current_setting('gymtrack.auth_user_id', true), '') AS identity,
      current_setting('statement_timeout') AS statement,
      current_setting('lock_timeout') AS lock
  `);
  if (!state) throw new Error('Missing PostgreSQL runtime state');
  expect(state.identity).toBeNull();
  return state;
}

async function whileLocked<T>(table: string, work: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked!: () => void;
  const acquired = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const lock = harness!.admin.begin(async (transaction) => {
    await transaction.unsafe(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
    locked();
    await held;
  });
  try {
    await acquired;
    return await work();
  } finally {
    release();
    await lock;
  }
}

describe('bounded route reads', () => {
  it.each([
    { path: '/members', table: 'app.customers', next: '/members' },
    { path: `/members/${id(50)}`, table: 'app.customers', next: `/members/${id(52)}` },
    { path: '/membership-plans?isActive=true', table: 'app.membership_plans', next: '/membership-plans' },
    { path: `/membership-plans/${id(60)}`, table: 'app.membership_plans', next: `/membership-plans/${id(61)}` },
    { path: '/staff', table: 'app.staff_roles', next: '/members' },
    { path: `/staff/${id(32)}`, table: 'app.staff_roles', next: '/members' },
    { path: '/v1/me/context', table: 'app.organizations', next: '/v1/me/context', body: { code: 'CREDENTIAL_STATUS_UNAVAILABLE' } },
    { path: '/v1/me/context', table: 'app.organization_cash_settings', next: '/v1/me/context', status: 500, body: { message: 'Internal server error' } },
  ])('rolls back $path blocked on $table past its lock budget and serves another tenant on the same backend', async ({ path, table, next, status = 503, body = { code: 'SERVICE_UNAVAILABLE' } }) => {
    const initial = await backend();
    const metrics: string[] = [];
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      traceDatabaseOperation: async (_operation, work) => work(() => undefined),
      recordRequestMetric: (name, value) => {
        if (value > 0) metrics.push(name);
      },
    });
    try {
      const blocked = await whileLocked(table, () => memberApi(app, 'owner', atlas).get(path));
      expect(blocked.status).toBe(status);
      expect(blocked.body).toMatchObject(body);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
    expect(metrics).toContain('read_lock_timeouts');
    expect(await backend()).toEqual(initial);
    await memberApi(app, 'dual', rif).get(next).expect(200);
    expect(await backend()).toEqual(initial);
  });
});
