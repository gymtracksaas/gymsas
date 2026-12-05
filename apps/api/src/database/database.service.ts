import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema/index.js';

import { runObservedDatabaseTransaction, runTimedDatabaseTransaction } from '../telemetry/telemetry.database.js';

/**
 * Postgres.js runtime connection options for the API process.
 *
 * The API runs on Vercel, where every serverless instance is a separate process
 * with its own connection pool, while the DEV/hosted database is reached through
 * the Supabase **session-mode** pooler. Session mode multiplexes nothing: one
 * pooled connection is one real backend session, and the pooler enforces
 * `pool_size` across the whole project. Leaving `max` at the library default let
 * a single warm instance hold up to 10 sessions, so a handful of concurrent
 * instances exhausted the shared pool and every request failed with
 * `EMAXCONNSESSION` (`max clients reached in session mode`).
 *
 * The fix is to make each instance hold at most one session, so instance count
 * rather than instance parallelism is the only thing that consumes the pool:
 *
 *   - `max: 1` — one session per instance. Requests queue inside the instance
 *     instead of opening more sessions. This is the load-bearing limit.
 *   - `prepare: false` — unchanged. Required for a pooler, and it keeps
 *     session-level prepared statements off a shared session.
 *   - `connect_timeout: 10` — fail a connect attempt boundedly instead of
 *     hanging a request while the pooler refuses connections.
 *
 * Deliberately NOT set here:
 *   - `ssl` — the verified `DATABASE_URL` already carries the SSL requirement
 *     (`sslmode`). Forcing it here would change tested connection semantics and
 *     could conflict with the URL.
 *   - `DATABASE_URL` itself — the endpoint, pooler mode and credentials are
 *     owned by the config repository and are unchanged by this fix.
 *
 * `connect_timeout` is 10s rather than the 15s used by
 * `scripts/db/verify-api-runtime.mjs` so a saturated pooler surfaces as a
 * bounded failure inside a request instead of a long hang.
 */
export const RUNTIME_DATABASE_CLIENT_OPTIONS = Object.freeze({
  prepare: false,
  max: 1,
  idle_timeout: 25,
  connect_timeout: 10,
} as const);

export type DatabaseReadiness = {
  connection: 'available';
  runtimeRoleMatchesSessionUser: boolean;
  runtimeRoleBypassesRls: boolean;
  organizationsRlsActive: boolean;
  runtimeRoleIsExpected: boolean;
  runtimeRoleIsSuperuser: boolean;
  runtimeRoleOwnsBusinessTables: boolean;
  businessTablesRlsActive: boolean;
  credentialGateSchemaReady: boolean;
  roleEditSchemaReady: boolean;
  staffCreationSchemaReady: boolean;
  assignmentEditSchemaReady: boolean;
};

export type IdentityReadBudget = {
  acquisitionTimeoutMs: number;
  statementTimeoutMs: number;
  lockTimeoutMs: number;
  signal: AbortSignal;
};

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly client: ReturnType<typeof postgres>;

  readonly db: ReturnType<typeof drizzle>;

  constructor(private readonly configService: ConfigService) {
    const databaseUrl = this.configService.getOrThrow<string>('DATABASE_URL');

    // Explicit serverless-safe limits. See RUNTIME_DATABASE_CLIENT_OPTIONS: the
    // library default `max` is what exhausted the Supabase session pool.
    this.client = postgres(databaseUrl, { ...RUNTIME_DATABASE_CLIENT_OPTIONS });

    this.db = drizzle(this.client, { schema });
  }

  // Only call with identity returned by the server JWT verifier. Every query
  // stays on this transaction's connection; commit/rollback clears the setting.
  async withIdentity<T>(
    authUserId: string,
    work: (tx: DatabaseTransaction) => Promise<T>,
    isolationLevel?: 'repeatable read',
    budget?: IdentityReadBudget,
  ): Promise<T> {
    return runTimedDatabaseTransaction<T, DatabaseTransaction>(
      'identity_read',
      (callback) => {
        const transaction = (work: typeof callback) =>
          this.db.transaction(work, { accessMode: 'read only', isolationLevel });
        return budget ? withReadAcquisitionBudget(transaction, callback, budget) : transaction(callback);
      },
      async (tx) => {
        await runObservedDatabaseTransaction('identity_bind', async () => {
          if (budget) {
            await tx.execute(sql`
              SELECT set_config('gymtrack.auth_user_id', ${authUserId}, true),
                set_config('statement_timeout', ${String(budget.statementTimeoutMs)}, true),
                set_config('lock_timeout', ${String(budget.lockTimeoutMs)}, true)
            `);
          } else {
            await tx.execute(sql`SELECT set_config('gymtrack.auth_user_id', ${authUserId}, true)`);
          }
        });
        budget?.signal.throwIfAborted();
        return work(tx);
      },
    );
  }

  // Writable counterpart for narrowly granted, RLS-controlled business writes.
  // Keep the read-only helper above unchanged for ordinary context reads.
  async withIdentityWrite<T>(
    authUserId: string,
    work: (tx: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    return runTimedDatabaseTransaction<T, DatabaseTransaction>(
      'identity_write',
      (callback) => this.db.transaction(callback),
      async (tx) => {
        await runObservedDatabaseTransaction('identity_bind', async () => {
          await tx.execute(
            sql`SELECT set_config('gymtrack.auth_user_id', ${authUserId}, true)`,
          );
        });
        return work(tx);
      },
    );
  }

  /**
   * Writable transaction for the public, genuinely anonymous Book a Demo
   * intake. This is the only path that intentionally binds no identity, and it
   * is not a general-purpose anonymous accessor: the demo-request RLS policies
   * allow one pending insert plus its own receipt and quota rows, and no
   * protected business query may use it. The bounded statement and lock
   * timeouts keep an unauthenticated request from pinning a pooled session.
   */
  async withAnonymousWrite<T>(
    work: (tx: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    return runTimedDatabaseTransaction<T, DatabaseTransaction>(
      'anonymous_write',
      (callback) => this.db.transaction(callback),
      async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
        await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
        return work(tx);
      },
    );
  }

  async checkReadiness(): Promise<DatabaseReadiness> {
    const result = await this.client`
      SELECT current_user, session_user, r.rolsuper, r.rolbypassrls,
        row_security_active('app.organizations'::regclass) AS organizations_rls,
        (SELECT count(*) = 7 AND bool_and(
          c.relrowsecurity AND c.relforcerowsecurity AND row_security_active(c.oid))
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'app' AND c.relname IN
           ('organizations', 'sites', 'staff_memberships', 'site_assignments',
            'customers', 'membership_plans', 'memberships')
           AND c.relkind IN ('r', 'p')) AS business_rls,
        (SELECT c.relrowsecurity AND c.relforcerowsecurity
           AND row_security_active(c.oid)
           AND NOT pg_has_role(current_user, c.relowner, 'MEMBER')
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'private' AND c.relname = 'credential_gates'
           AND c.relkind IN ('r', 'p')) AS credential_gate_rls,
        (SELECT c.relrowsecurity AND c.relforcerowsecurity
           AND row_security_active(c.oid)
           AND NOT pg_has_role(current_user, c.relowner, 'MEMBER')
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'private' AND c.relname = 'staff_role_edit_intents'
           AND c.relkind IN ('r', 'p')) AS role_edit_rls,
        (SELECT c.relrowsecurity AND c.relforcerowsecurity
           AND row_security_active(c.oid)
           AND NOT pg_has_role(current_user, c.relowner, 'MEMBER')
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'private' AND c.relname = 'staff_assignment_edit_intents'
           AND c.relkind IN ('r', 'p')) AS assignment_edit_rls,
        EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'app' AND c.relname IN
            ('organizations', 'sites', 'staff_memberships', 'site_assignments',
             'customers', 'membership_plans', 'memberships')
            AND pg_has_role(current_user, c.relowner, 'MEMBER')) AS owns_business_tables
      FROM pg_roles r WHERE r.rolname = current_user
    `;
    const role = result[0];
    if (!role) {
      throw new Error('Database readiness query returned no role');
    }
    // Every protected request reads this table. A zero-row projection checks
    // the mapped columns and runtime SELECT privileges without reading identities.
    // Missing schema or privileges must stay unready, never unlock the gate.
    await this.db
      .select()
      .from(schema.credentialGates)
      .where(sql`false`);
    // GYM-84's Owner permission-edit transaction reads the edit intent and
    // the role revision. Probe those exact projections without reading rows;
    // this checks the required schema and runtime SELECT grants without
    // widening the reviewed column-scoped SELECT contract.
    await this.client`SELECT edit_revision FROM app.staff_roles WHERE false`;
    await this.client`SELECT id, organization_id, role_id, actor_auth_user_id,
      source_revision, proposed_permissions, impact_snapshot, expires_at,
      consumed_at, created_at FROM private.staff_role_edit_intents WHERE false`;
    await this.client`SELECT id, organization_id, actor_auth_user_id, reserved_principal_id,
      auth_user_id, idempotency_key_hash, request_fingerprint, display_name,
      contact_email, custom_role_id, site_ids, status, attempt, fence,
      lease_expires_at, failure_code, credential_generation, created_at, updated_at
      FROM private.staff_provisioning_operations WHERE false`;
    const [staffCreation] = await this.client`
      SELECT c.relrowsecurity AND c.relforcerowsecurity AND row_security_active(c.oid)
        AND NOT pg_has_role(current_user, c.relowner, 'MEMBER') AS allowed
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'private' AND c.relname = 'staff_provisioning_operations'
        AND c.relkind IN ('r', 'p')
    `;
    // GYM-89's reassignment transaction reads the membership revision and the
    // actor-bound intent. Probe the exact projections without reading rows.
    await this.client`SELECT assignment_revision FROM app.staff_memberships WHERE false`;
    await this.client`SELECT id, organization_id, staff_membership_id, actor_auth_user_id,
      source_revision, custom_role_id, site_ids, role_permission_fingerprint,
      expires_at, consumed_at, created_at
      FROM private.staff_assignment_edit_intents WHERE false`;
    const [firstSite] = await this.client`
      SELECT has_function_privilege(current_user,
        'private.owner_first_site(integer,bigint,text,text)', 'EXECUTE')
        AND has_function_privilege(current_user,
          'private.legacy_invitation_account_eligible(text,text)', 'EXECUTE')
        AND has_function_privilege(current_user,
          'private.credential_onboarding_organization_status()', 'EXECUTE')
        AND NOT has_any_column_privilege(current_user,
          'private.staff_invitations', 'INSERT')
        AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'app'
          AND tablename = 'sites' AND policyname = 'sites_post_onboarding_insert'
          AND permissive = 'RESTRICTIVE' AND cmd = 'INSERT') AS allowed
    `;
    if (firstSite?.allowed !== true) throw new Error('Onboarding cutover schema is unavailable');
    return {
      connection: 'available',
      runtimeRoleMatchesSessionUser: role.current_user === role.session_user,
      runtimeRoleIsExpected:
        role.current_user === 'gymtrack_runtime' &&
        role.session_user === 'gymtrack_runtime',
      runtimeRoleIsSuperuser: role.rolsuper !== false,
      runtimeRoleBypassesRls: role.rolbypassrls !== false,
      runtimeRoleOwnsBusinessTables: role.owns_business_tables !== false,
      organizationsRlsActive: role.organizations_rls === true,
      businessTablesRlsActive: role.business_rls === true,
      credentialGateSchemaReady: role.credential_gate_rls === true,
      roleEditSchemaReady: role.role_edit_rls === true,
      staffCreationSchemaReady: staffCreation?.allowed === true,
      assignmentEditSchemaReady: role.assignment_edit_rls === true,
    };
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.end();
  }
}

export type DatabaseTransaction = Parameters<
  Parameters<DatabaseService['db']['transaction']>[0]
>[0];

async function withReadAcquisitionBudget<T>(
  transaction: (work: (tx: DatabaseTransaction) => Promise<T>) => Promise<T>,
  work: (tx: DatabaseTransaction) => Promise<T>,
  budget: IdentityReadBudget,
): Promise<T> {
  const deadline = performance.now() + budget.acquisitionTimeoutMs;
  const signal = AbortSignal.any([budget.signal, AbortSignal.timeout(budget.acquisitionTimeoutMs)]);
  signal.throwIfAborted();

  let rejectAcquisition!: (reason: unknown) => void;
  const acquisition = new Promise<never>((_, reject) => {
    rejectAcquisition = reject;
  });
  const onAbort = () => rejectAcquisition(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([
      acquisition,
      transaction((tx) => {
        signal.removeEventListener('abort', onAbort);
        signal.throwIfAborted();
        if (performance.now() >= deadline) throw new Error('Read acquisition deadline exceeded');
        return work(tx);
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
