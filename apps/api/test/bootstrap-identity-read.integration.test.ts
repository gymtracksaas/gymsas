import { sql } from 'drizzle-orm';

import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas, atlasOwner, atlasManager, platformOnly } = customerFixture;
const gatedUser = id(900);
const fixtureTime = new Date(Date.now() - 60_000);
const gateExpiry = new Date(fixtureTime.getTime() + 72 * 3_600_000);

let harness: CustomerPostgresHarness | undefined;

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  await harness.admin`INSERT INTO auth.users VALUES (${gatedUser})`;
  await harness.admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role) VALUES
    (${id(901)}, ${atlas}, ${gatedUser}, 'manager')`;
  await harness.admin`INSERT INTO private.credential_gates(
      auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before)
    VALUES (${gatedUser}, 1, 'change_required', ${atlas}, ${fixtureTime}, ${gateExpiry}, ${fixtureTime})`;
}, 180_000);

afterAll(async () => {
  if (harness) await harness.close();
});

function database() {
  if (!harness) throw new Error('Bootstrap harness was not initialized');
  return harness.database;
}

const standaloneGate = (authUserId: string) => sql`
  SELECT
    g.auth_user_id AS "authUserId", g.generation, g.state, g.organization_id AS "organizationId",
    g.operation_id AS "operationId", g.staff_operation_id AS "staffOperationId",
    g.issued_at AS "issuedAt", g.expires_at AS "expiresAt", g.invalid_before AS "invalidBefore",
    g.completed_at AS "completedAt", g.revoked_at AS "revokedAt", g.mutation_id AS "mutationId",
    g.mutation_kind AS "mutationKind", g.mutation_status AS "mutationStatus",
    g.mutation_generation AS "mutationGeneration",
    private.credential_gate_allows_business_access() AS allowed,
    private.credential_onboarding_organization_status() AS "organizationStatus"
  FROM (SELECT 1) AS anchor
  LEFT JOIN private.credential_gates g ON g.auth_user_id = ${authUserId}
  LIMIT 1`;

it.each([
  ['owner', atlasOwner],
  ['manager', atlasManager],
  ['platform-only administrator', platformOnly],
  ['gated manager', gatedUser],
])('returns the same gate row as the standalone query for the %s', async (_name, authUserId) => {
  const standalone = await database().withIdentity(authUserId, (tx) => tx.execute(standaloneGate(authUserId)));
  const bootstrapped = await database().db.transaction(async (tx) => {
    const rows = await tx.execute(sql`SELECT * FROM private.bootstrap_identity_read(${authUserId}::uuid, NULL, NULL)`);
    const [settings] = await tx.execute<{ actor: string; jit: string; visible: number }>(sql`
      SELECT current_setting('gymtrack.auth_user_id', true) AS actor,
        current_setting('jit') AS jit,
        (SELECT count(*)::int FROM app.organizations) AS visible`);
    return { rows, settings };
  });
  expect(bootstrapped.rows).toEqual(standalone);
  const [withoutSession] = await database().db.transaction((tx) => tx.execute(sql`
    SELECT * FROM private.bootstrap_session_read(${authUserId}::uuid, NULL, NULL, NULL)`));
  expect(withoutSession).toEqual({ ...standalone[0], sessionActive: false });
  expect(bootstrapped.settings).toMatchObject({ actor: authUserId, jit: 'off' });
  const visible = await database().withIdentity(authUserId, async (tx) => {
    const [row] = await tx.execute<{ visible: number }>(sql`SELECT count(*)::int AS visible FROM app.organizations`);
    return row?.visible;
  });
  expect(bootstrapped.settings?.visible).toBe(visible);
});

it.each([
  ['bootstrap_identity_read', sql`SELECT * FROM private.bootstrap_identity_read(${atlasOwner}::uuid, 1500, 400)`],
  ['bootstrap_session_read', sql`SELECT * FROM private.bootstrap_session_read(${atlasOwner}::uuid, NULL, 1500, 400)`],
])('applies transaction-local timeouts and leaves no identity after commit in %s', async (_name, bootstrap) => {
  const settings = await database().db.transaction(async (tx) => {
    await tx.execute(bootstrap);
    const [row] = await tx.execute<{ statement: string; lock: string }>(sql`
      SELECT current_setting('statement_timeout') AS statement, current_setting('lock_timeout') AS lock`);
    return row;
  });
  expect(settings).toEqual({ statement: '1500ms', lock: '400ms' });
  const [after] = await database().db.execute<{ actor: string | null }>(sql`
    SELECT NULLIF(current_setting('gymtrack.auth_user_id', true), '') AS actor`);
  expect(after?.actor).toBeNull();
});

it.each(['bootstrap_identity_read', 'bootstrap_session_read'])('runs %s as the restricted invoker without definer rights', async (name) => {
  if (!harness) throw new Error('Bootstrap harness was not initialized');
  const [fn] = await harness.admin<{ definer: boolean; config: string[]; runtime: boolean; publicExecute: boolean }[]>`
    SELECT p.prosecdef AS definer, p.proconfig AS config,
      has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE') AS runtime,
      has_function_privilege('anon', p.oid, 'EXECUTE') AS "publicExecute"
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'private' AND p.proname = ${name}`;
  expect(fn).toEqual({ definer: false, config: ['search_path=pg_catalog'], runtime: true, publicExecute: false });
});
