import { AsyncLocalStorage } from 'node:async_hooks';
import { channel } from 'node:diagnostics_channel';
import { Socket } from 'node:net';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { noteStatementTimeout, recordReadFailure, remainingReadMs } from './read-budget.js';
import { completeIdentityRead } from './read-completion.js';
import { supabaseRoot } from './supabase-root.js';
import * as schema from './schema/index.js';

import { countDatabaseStatement, markAcquisitionTimeout, recordRequestMetric, runObservedDatabaseTransaction, runTimedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import { getActiveTelemetryRuntime } from '../telemetry/telemetry.runtime.js';

const statementCounter = {
  logQuery(query: string) {
    if (!getActiveTelemetryRuntime()) return;
    if (!/^\s*(?:begin|commit|rollback|savepoint|release savepoint)\b/i.test(query)) {
      countDatabaseStatement();
    }
  },
};

export function poolOptions(rawUrl: string) {
  if (/^postgres(?:ql)?:\/\//i.test(rawUrl)) {
    const url = new URL(rawUrl);
    const mode = url.searchParams.get('sslmode');
    if (url.hostname.endsWith('.pooler.supabase.com') && (mode === 'require' || mode === 'verify-full')) {
      return { ...RUNTIME_DATABASE_CLIENT_OPTIONS, ssl: { ca: supabaseRoot, rejectUnauthorized: true } };
    }
  }
  return { ...RUNTIME_DATABASE_CLIENT_OPTIONS };
}

export function poolConnectionString(rawUrl: string): string {
  if (!/^postgres(?:ql)?:\/\//i.test(rawUrl)) return rawUrl;
  const parsed = new URL(rawUrl);
  if (parsed.searchParams.get('sslmode') !== 'require') return rawUrl;
  parsed.searchParams.set('sslmode', 'verify-full');
  return parsed.toString();
}

const checkingOut = new AsyncLocalStorage<{ active: boolean }>();
channel('net.client.socket').subscribe((message) => {
  const checkout = checkingOut.getStore();
  if (!checkout?.active || !message || typeof message !== 'object' || !('socket' in message)) return;
  if (!(message.socket instanceof Socket)) return;
  const started = performance.now();
  message.socket.once('connect', () => {
    if (!checkout.active) return;
    recordRequestMetric('db_connect_ms', performance.now() - started);
    recordRequestMetric('db_connections_opened', 1);
  });
});

export const RUNTIME_DATABASE_CLIENT_OPTIONS = Object.freeze({
  prepare: false,
  fetch_types: false,
  max: 4,
  idle_timeout: 25,
  max_lifetime: 1800,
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
  sessionExpirySchemaReady: boolean;
};

export type IdentityReadBudget = {
  acquisitionTimeoutMs: number;
  statementTimeoutMs: number;
  lockTimeoutMs: number;
  signal: AbortSignal;
  deadline?: number;
  lane?: ReadLane;
};

export type ReadLane = 'light' | 'heavy';

export type IdentityBinding = {
  authUserId: string;
  statementTimeoutMs?: number;
  lockTimeoutMs?: number;
};

export type IdentityBinder = (tx: DatabaseTransaction, binding: IdentityBinding) => Promise<void>;

const MAX_HEAVY_READS = 2;
const MAX_QUEUED_READS = 32;
const ANONYMOUS_MAX_CONCURRENT = 1;
const ANONYMOUS_ACQUISITION_TIMEOUT_MS = 1_000;
const ANONYMOUS_MAX_QUEUED = 8;
const WRITE_STATEMENT_TIMEOUT_MS = 10_000;
const WRITE_LOCK_TIMEOUT_MS = 3_000;

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private admission?: ReadAdmission;
  private anonymousAdmission?: AnonymousAdmission;
  private readonly client: ReturnType<typeof postgres>;

  private readonly readDb: ReturnType<typeof drizzle>;
  private readonly snapshotDb: ReturnType<typeof drizzle>;
  readonly db: ReturnType<typeof drizzle>;

  private pending = 0;
  private active = 0;

  private async checkout<T>(
    database: DatabaseService['db'],
    work: (tx: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    let acquired = false;
    const checkout = { active: true };
    this.pending++;
    recordRequestMetric('db_pool_waiting_max', Math.max(0, this.pending + this.active - RUNTIME_DATABASE_CLIENT_OPTIONS.max));
    try {
      return await checkingOut.run(checkout, () => database.transaction(async (tx) => {
        checkout.active = false;
        acquired = true;
        this.pending--;
        this.active++;
        recordRequestMetric('db_pool_in_use_max', this.active);
        return work(tx);
      }));
    } finally {
      checkout.active = false;
      if (acquired) this.active--;
      else this.pending--;
    }
  }

  constructor(private readonly configService: ConfigService) {
    const databaseUrl = this.configService.getOrThrow<string>('DATABASE_URL');

    this.client = postgres(poolConnectionString(databaseUrl), poolOptions(databaseUrl));

    this.db = drizzle(this.client, { schema, logger: statementCounter });
    this.readDb = this.readOnlyDatabase('read only');
    this.snapshotDb = this.readOnlyDatabase('isolation level repeatable read read only');
  }

  private readOnlyDatabase(mode: 'read only' | 'isolation level repeatable read read only') {
    const client = new Proxy(this.client, {
      get(target, key: keyof postgres.Sql) {
        if (key !== 'begin') return target[key];
        return <T>(work: (connection: postgres.TransactionSql) => Promise<T>) => target.begin(mode, work);
      },
    });
    return drizzle(client, { schema, logger: statementCounter });
  }

  // Only call with identity returned by the server JWT verifier. Every query
  // stays on this transaction's connection; commit/rollback clears the setting.
  async withIdentity<T>(
    authUserId: string,
    work: (tx: DatabaseTransaction) => Promise<T>,
    isolationLevel?: 'repeatable read',
    budget?: IdentityReadBudget,
    lane: ReadLane = budget?.lane ?? 'light',
    bind?: IdentityBinder,
  ): Promise<T> {
    let rejectCaller!: (reason: unknown) => void;
    const timeout = new Promise<never>((_, reject) => { rejectCaller = reject; });
    const tracked = runTimedDatabaseTransaction<T, DatabaseTransaction>(
      'identity_read',
      (callback, admitted, stopWaiting) => {
        const database = isolationLevel ? this.snapshotDb : this.readDb;
        const transaction = (work: typeof callback) => this.checkout(database, work);
        const admissionLimit = budget && admissionBudget(budget);
        return (this.admission ??= new ReadAdmission()).run(transaction, callback, admissionLimit, admitted, (reason) => {
          stopWaiting();
          rejectCaller(reason);
        }, lane);
      },
      async (tx) => {
        await runObservedDatabaseTransaction('identity_bind', async () => {
          if (budget) {
            const statementTimeoutMs = boundedStatementTimeout(budget);
            if (bind) {
              await bind(tx, { authUserId, statementTimeoutMs, lockTimeoutMs: budget.lockTimeoutMs });
            } else {
              await tx.execute(sql`
                SELECT set_config('gymtrack.auth_user_id', ${authUserId}, true),
                  set_config('jit', 'off', true),
                  set_config('statement_timeout', ${String(statementTimeoutMs)}, true),
                  set_config('lock_timeout', ${String(budget.lockTimeoutMs)}, true)
              `);
            }
            noteStatementTimeout(tx, statementTimeoutMs);
          } else if (bind) {
            await bind(tx, { authUserId });
          } else {
            await tx.execute(sql`SELECT set_config('gymtrack.auth_user_id', ${authUserId}, true), set_config('jit', 'off', true)`);
          }
        });
        budget?.signal.throwIfAborted();
        if (budget?.deadline !== undefined) remainingReadMs(budget.deadline);
        const result = await work(tx);
        await completeIdentityRead(tx);
        return result;
      },
    );
    const settled = Promise.race([tracked, timeout]);
    if (!budget) return settled;
    return settled.catch((error: unknown) => {
      recordReadFailure(error);
      throw error;
    });
  }

  // Writable counterpart for narrowly granted, RLS-controlled business writes.
  // Keep the read-only helper above unchanged for ordinary context reads.
  async withIdentityWrite<T>(
    authUserId: string,
    work: (tx: DatabaseTransaction) => Promise<T>,
    bind?: IdentityBinder,
  ): Promise<T> {
    return runTimedDatabaseTransaction<T, DatabaseTransaction>(
      'identity_write',
      (callback) => this.checkout(this.db, callback),
      async (tx) => {
        await runObservedDatabaseTransaction('identity_bind', async () => {
          if (bind) {
            await bind(tx, {
              authUserId,
              statementTimeoutMs: WRITE_STATEMENT_TIMEOUT_MS,
              lockTimeoutMs: WRITE_LOCK_TIMEOUT_MS,
            });
          } else {
            await tx.execute(sql`
              SELECT set_config('gymtrack.auth_user_id', ${authUserId}, true),
                set_config('jit', 'off', true),
                set_config('statement_timeout', ${String(WRITE_STATEMENT_TIMEOUT_MS)}, true),
                set_config('lock_timeout', ${String(WRITE_LOCK_TIMEOUT_MS)}, true)
            `);
          }
        });
        return work(tx);
      },
    );
  }

  async withAnonymousRead<T>(
    work: (tx: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    return runTimedDatabaseTransaction<T, DatabaseTransaction>(
      'anonymous_read',
      (callback) => (this.anonymousAdmission ??= new AnonymousAdmission()).run(
        (inner) => this.checkout(this.readDb, inner),
        callback,
      ),
      async (tx) => {
        await tx.execute(sql`
          SELECT set_config('statement_timeout', '5000', true),
            set_config('lock_timeout', '2000', true)
        `);
        return work(tx);
      },
    );
  }

  async withAnonymousWrite<T>(
    work: (tx: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    return runTimedDatabaseTransaction<T, DatabaseTransaction>(
      'anonymous_write',
      (callback) => (this.anonymousAdmission ??= new AnonymousAdmission()).run(
        (inner) => this.checkout(this.db, inner),
        callback,
      ),
      async (tx) => {
        await tx.execute(sql`
          SELECT set_config('statement_timeout', '5000', true),
            set_config('lock_timeout', '2000', true)
        `);
        return work(tx);
      },
    );
  }

  async checkReadiness(): Promise<DatabaseReadiness> {
    const result = await this.client.begin('read only', async (tx) => {
      await tx`SELECT set_config('statement_timeout', '5000', true), set_config('lock_timeout', '2000', true)`;
      return tx`
      WITH credential_gate_probe AS MATERIALIZED (
        SELECT auth_user_id, generation, state, organization_id, operation_id,
          staff_operation_id, issued_at, expires_at, invalid_before, completed_at,
          revoked_at, mutation_id, mutation_kind, mutation_status,
          mutation_generation, created_at, updated_at
        FROM private.credential_gates WHERE false
      ),
      role_revision_probe AS MATERIALIZED (
        SELECT edit_revision FROM app.staff_roles WHERE false
      ),
      role_edit_intent_probe AS MATERIALIZED (
        SELECT id, organization_id, role_id, actor_auth_user_id,
          source_revision, proposed_permissions, impact_snapshot, expires_at,
          consumed_at, created_at FROM private.staff_role_edit_intents WHERE false
      ),
      staff_creation_probe AS MATERIALIZED (
        SELECT id, organization_id, actor_auth_user_id, reserved_principal_id,
          auth_user_id, idempotency_key_hash, request_fingerprint, display_name,
          contact_email, custom_role_id, site_ids, status, attempt, fence,
          lease_expires_at, failure_code, credential_generation, created_at, updated_at
        FROM private.staff_provisioning_operations WHERE false
      ),
      assignment_revision_probe AS MATERIALIZED (
        SELECT assignment_revision FROM app.staff_memberships WHERE false
      ),
      assignment_intent_probe AS MATERIALIZED (
        SELECT id, organization_id, staff_membership_id, actor_auth_user_id,
          source_revision, custom_role_id, site_ids, role_permission_fingerprint,
          expires_at, consumed_at, created_at
        FROM private.staff_assignment_edit_intents WHERE false
      )
      SELECT current_user, session_user, r.rolsuper, r.rolbypassrls,
        row_security_active('app.organizations'::regclass) AS organizations_rls,
        (SELECT count(*) FILTER (WHERE c.relname IN
            ('organizations', 'sites', 'staff_memberships', 'site_assignments',
             'announcements', 'customers', 'membership_plans', 'memberships')) = 8
          AND bool_and(
          c.relrowsecurity AND c.relforcerowsecurity AND row_security_active(c.oid))
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'app' AND c.relkind IN ('r', 'p')) AS business_rls,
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
        (SELECT c.relrowsecurity AND c.relforcerowsecurity AND row_security_active(c.oid)
           AND NOT pg_has_role(current_user, c.relowner, 'MEMBER')
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'private' AND c.relname = 'staff_provisioning_operations'
           AND c.relkind IN ('r', 'p')) AS staff_creation_rls,
        has_function_privilege(current_user,
          'private.owner_first_site(integer,bigint,text,text)', 'EXECUTE')
          AND has_function_privilege(current_user,
            'private.legacy_invitation_account_eligible(text,text)', 'EXECUTE')
          AND has_function_privilege(current_user,
            'private.credential_onboarding_organization_status()', 'EXECUTE')
          AND NOT has_any_column_privilege(current_user,
            'private.staff_invitations', 'INSERT')
          AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'app'
            AND tablename = 'sites' AND policyname = 'sites_post_onboarding_insert'
            AND permissive = 'RESTRICTIVE' AND cmd = 'INSERT') AS onboarding_cutover_allowed,
        COALESCE((SELECT bool_and(has_function_privilege(current_user, to_regprocedure(signature), 'EXECUTE'))
          FROM unnest(ARRAY['private.bootstrap_session_read(uuid,uuid,integer,integer)',
            'private.session_is_active(uuid)', 'private.renew_session_activity(uuid)', 'private.session_deadlines(uuid)']) AS signature
          HAVING count(to_regprocedure(signature)) = 4), false) AS session_expiry_ready,
        EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'app' AND c.relkind IN ('r', 'p')
            AND pg_has_role(current_user, c.relowner, 'MEMBER')) AS owns_business_tables,
        (SELECT count(*) FROM credential_gate_probe) AS credential_gate_probe_rows,
        (SELECT count(*) FROM role_revision_probe) AS role_revision_probe_rows,
        (SELECT count(*) FROM role_edit_intent_probe) AS role_edit_intent_probe_rows,
        (SELECT count(*) FROM staff_creation_probe) AS staff_creation_probe_rows,
        (SELECT count(*) FROM assignment_revision_probe) AS assignment_revision_probe_rows,
        (SELECT count(*) FROM assignment_intent_probe) AS assignment_intent_probe_rows
      FROM pg_roles r WHERE r.rolname = current_user
    `;
    });
    const role = result[0];
    if (!role) {
      throw new Error('Database readiness query returned no role');
    }
    if (role.onboarding_cutover_allowed !== true) throw new Error('Onboarding cutover schema is unavailable');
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
      staffCreationSchemaReady: role.staff_creation_rls === true,
      assignmentEditSchemaReady: role.assignment_edit_rls === true,
      sessionExpirySchemaReady: role.session_expiry_ready === true,
    };
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.end();
  }
}

function admissionBudget(budget: IdentityReadBudget): IdentityReadBudget {
  if (budget.deadline === undefined) return budget;
  return { ...budget, acquisitionTimeoutMs: Math.min(budget.acquisitionTimeoutMs, remainingReadMs(budget.deadline)) };
}

function boundedStatementTimeout(budget: IdentityReadBudget): number {
  if (budget.deadline === undefined) return budget.statementTimeoutMs;
  return Math.min(budget.statementTimeoutMs, remainingReadMs(budget.deadline));
}

export type DatabaseTransaction = Parameters<
  Parameters<DatabaseService['db']['transaction']>[0]
>[0];

export class ReadAdmission {
  private active = 0;
  private activeHeavy = 0;
  private readonly waitingLight = new Set<() => void>();
  private readonly waitingHeavy = new Set<() => void>();

  async run<T>(
    transaction: (work: (tx: DatabaseTransaction) => Promise<T>) => Promise<T>,
    work: (tx: DatabaseTransaction) => Promise<T>,
    budget?: IdentityReadBudget,
    admitted?: () => void,
    rejectCaller?: (reason: unknown) => void,
    lane: ReadLane = budget?.lane ?? 'light',
  ): Promise<T> {
    const timeoutMs = budget?.acquisitionTimeoutMs ?? 5_000;
    const deadline = performance.now() + timeoutMs;
    const signal = budget?.signal;
    const heavy = lane === 'heavy';
    const waiting = heavy ? this.waitingHeavy : this.waitingLight;
    signal?.throwIfAborted();
    const timedOut = () => Object.assign(new Error('Read acquisition deadline exceeded'), { code: 'ETIMEDOUT' });
    if (this.waitingLight.size + this.waitingHeavy.size >= MAX_QUEUED_READS) throw timedOut();
    return new Promise<T>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        waiting.delete(start);
      };
      let expired = false;
      let checkingOut = false;
      const cancel = () => {
        expired = true;
        cleanup();
        const reason: unknown = signal?.reason ?? timedOut();
        if (checkingOut && rejectCaller) {
          markAcquisitionTimeout(reason);
          if (signal && !signal.aborted) recordRequestMetric('read_connect_timeouts', 1);
          rejectCaller(reason);
        } else reject(reason);
      };
      const start = AsyncLocalStorage.bind(() => {
        waiting.delete(start);
        if (expired || performance.now() >= deadline) {
          cancel();
          this.resume();
          return;
        }
        this.active++;
        if (heavy) this.activeHeavy++;
        checkingOut = true;
        admitted?.();
        const run = async () => {
          try {
            resolve(await transaction((tx) => {
              cleanup();
              signal?.throwIfAborted();
              if (expired || performance.now() >= deadline) throw timedOut();
              return work(tx);
            }));
          } catch (error) {
            reject(error);
          } finally {
            cleanup();
            this.active--;
            if (heavy) this.activeHeavy--;
            this.resume();
          }
        };
        void run();
      });
      const timer = setTimeout(cancel, timeoutMs);
      signal?.addEventListener('abort', cancel, { once: true });
      if (this.canStart(heavy)) start();
      else waiting.add(start);
    });
  }

  private canStart(heavy: boolean): boolean {
    if (this.active >= RUNTIME_DATABASE_CLIENT_OPTIONS.max) return false;
    return !heavy || this.activeHeavy < MAX_HEAVY_READS;
  }

  private resume() {
    if (this.canStart(false)) {
      const light = this.waitingLight.values().next().value;
      if (light) {
        light();
        return;
      }
    }
    if (this.canStart(true)) this.waitingHeavy.values().next().value?.();
  }
}

class AnonymousAdmission {
  private active = 0;
  private readonly waiting = new Set<() => void>();

  async run<T>(
    transaction: (work: (tx: DatabaseTransaction) => Promise<T>) => Promise<T>,
    work: (tx: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    const timedOut = () => Object.assign(new Error('Anonymous acquisition deadline exceeded'), { code: 'ETIMEDOUT' });
    if (this.waiting.size >= ANONYMOUS_MAX_QUEUED) throw timedOut();
    return new Promise<T>((resolve, reject) => {
      let expired = false;
      const cleanup = () => {
        clearTimeout(timer);
        this.waiting.delete(start);
      };
      const start = AsyncLocalStorage.bind(() => {
        cleanup();
        if (expired) {
          this.resume();
          return;
        }
        this.active++;
        const run = async () => {
          try {
            resolve(await transaction(work));
          } catch (error) {
            reject(error);
          } finally {
            this.active--;
            this.resume();
          }
        };
        void run();
      });
      const timer = setTimeout(() => {
        expired = true;
        cleanup();
        reject(timedOut());
      }, ANONYMOUS_ACQUISITION_TIMEOUT_MS);
      if (this.active < ANONYMOUS_MAX_CONCURRENT) start();
      else this.waiting.add(start);
    });
  }

  private resume() {
    if (this.active < ANONYMOUS_MAX_CONCURRENT) this.waiting.values().next().value?.();
  }
}
