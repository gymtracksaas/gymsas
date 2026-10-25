import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyMigrationTarget } from '../db/assert-target.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function bootstrapInput(args, env) {
  if (args.length !== 4 || args[0] !== '--email' || args[2] !== '--env') throw new Error('Invalid arguments.');
  const email = args[1]?.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Invalid email.');
  if (!UUID.test(env.GYMTRACK_BOOTSTRAP_OPERATOR_REF ?? '')) throw new Error('Operator reference required.');
  if (env.CI || env.CI_DEBUG_TRACE || env.CI_DEBUG_SERVICES) throw new Error('Operator execution required.');
  const target = args[3];
  if (env.GYMTRACK_TARGET_ENV !== target) throw new Error('Explicit matching target required.');
  const projectRef = verifyMigrationTarget(target, {
    targetEnv: env.GYMTRACK_TARGET_ENV,
    migrationDatabaseUrl: env.MIGRATION_DATABASE_URL,
  });
  const apiUrl = `https://${projectRef}.supabase.co`;
  if (env.SUPABASE_URL !== apiUrl || !env.SUPABASE_SECRET_KEY?.trim()) throw new Error('Auth target or credential missing.');
  return { email, target, projectRef, apiUrl, operatorRef: env.GYMTRACK_BOOTSTRAP_OPERATOR_REF };
}

function eligible(user, email, now) {
  const confirmed = Date.parse(user?.email_confirmed_at);
  const ban = user?.banned_until == null ? 0 : Date.parse(user.banned_until);
  return UUID.test(user?.id ?? '') && user?.email?.toLowerCase() === email &&
    user.role === 'authenticated' && user.aud === 'authenticated' &&
    user.is_anonymous === false && !user.deleted_at &&
    Number.isFinite(confirmed) && confirmed <= now && Number.isFinite(ban) && ban <= now;
}

// Match the existing AuthAdminService's server-only fetch transport. No Auth writes.
export async function resolveAuthPrincipal(input, secret, fetcher = fetch, now = Date.now()) {
  const matches = [];
  const seen = new Set();
  for (let page = 1; page <= 100; page += 1) {
    const response = await fetcher(`${input.apiUrl}/auth/v1/admin/users?page=${page}&per_page=1000`, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { apikey: secret, authorization: `Bearer ${secret}`, accept: 'application/json' },
    });
    if (!response.ok) throw new Error('Auth lookup failed.');
    const body = await response.json();
    if (!Array.isArray(body?.users) || body.users.length > 1000) throw new Error('Invalid Auth response.');
    for (const user of body.users) {
      if (!user || typeof user.id !== 'string' || typeof user.email !== 'string' || seen.has(user.id)) throw new Error('Incomplete Auth enumeration.');
      seen.add(user.id);
      if (user.email.toLowerCase() === input.email) matches.push(user);
    }
    if (matches.length > 1) throw new Error('Ambiguous Auth identity.');
    if (body.users.length < 1000) {
      if (matches.length !== 1 || !eligible(matches[0], input.email, now)) throw new Error('Eligible confirmed Auth identity required.');
      const id = matches[0].id;
      const fresh = await fetcher(`${input.apiUrl}/auth/v1/admin/users/${id}`, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { apikey: secret, authorization: `Bearer ${secret}`, accept: 'application/json' },
      });
      if (!fresh.ok) throw new Error('Auth identity refresh failed.');
      const user = await fresh.json();
      if (user?.id !== id || !eligible(user, input.email, now)) throw new Error('Auth identity changed.');
      return id;
    }
  }
  throw new Error('Auth enumeration limit reached.');
}

// Operator connection only. Never expose this write capability to runtime/API modules.
export async function grantPlatformAdmin(sql, input, principalId) {
  if (!UUID.test(principalId) || !UUID.test(input.operatorRef)) throw new Error('Invalid bootstrap identity.');
  return sql.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '10s'`;
    await tx`SET LOCAL statement_timeout = '20s'`;
    const [actor] = await tx`SELECT session_user AS session_user, current_user AS current_user`;
    if (actor?.session_user !== 'postgres' || actor.current_user !== 'postgres') throw new Error('Operator database session required.');
    // Serialize bootstrap attempts, including the first insert when no row exists.
    await tx`SELECT pg_advisory_xact_lock(14, 1)`;
    const [previous] = await tx`SELECT revoked_at FROM private.platform_admins WHERE auth_user_id = ${principalId} FOR UPDATE`;
    const outcome = !previous ? 'created' : previous.revoked_at === null ? 'unchanged' : 'restored';
    if (outcome !== 'unchanged') {
      await tx`INSERT INTO private.platform_admins (auth_user_id) VALUES (${principalId})
        ON CONFLICT (auth_user_id) DO UPDATE SET granted_at = now(), granted_by_auth_user_id = NULL,
          revoked_at = NULL, revoked_by_auth_user_id = NULL`;
    }
    // An operator is not the beneficiary. The null Auth actor is attributed by
    // the protected operator reference and actual DB session in audit metadata.
    await tx`INSERT INTO private.audit_events (event_type, resource_type, resource_id, metadata)
      VALUES ('platform_admin.bootstrap', 'platform_admin', ${principalId},
        ${tx.json({ operator_ref: input.operatorRef, database_session_user: actor.session_user,
          target: input.target, project_ref: input.projectRef, outcome, operation_id: randomUUID() })})`;
    return outcome;
  });
}

export async function runBootstrap(args, env, dependencies = {}) {
  const input = bootstrapInput(args, env);
  const principalId = await (dependencies.resolveAuth ?? resolveAuthPrincipal)(input, env.SUPABASE_SECRET_KEY);
  const connect = dependencies.connect ?? (() => {
    const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
    return require('postgres')(env.MIGRATION_DATABASE_URL, {
      ssl: 'require', prepare: false, max: 1, connect_timeout: 10, onnotice: () => {},
    });
  });
  const sql = connect();
  try { return await grantPlatformAdmin(sql, input, principalId); }
  finally { await sql.end({ timeout: 5 }); }
}

export async function bootstrapCli(args, env, dependencies = {}, output = console) {
  try {
    const outcome = await runBootstrap(args, env, dependencies);
    output.log(`Platform Admin bootstrap committed (${outcome}).`);
    return 0;
  } catch {
    // Provider/driver errors and CLI values can contain credentials or PII.
    output.error('Platform Admin bootstrap failed; no success confirmed. Consult the operator runbook.');
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await bootstrapCli(process.argv.slice(2), process.env);
}
