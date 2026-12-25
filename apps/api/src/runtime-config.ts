export const defaultApiPort = 3001;
const defaultCorsOrigins = ['http://localhost:3000'];

export function corsOriginsFrom(value: string | undefined): Set<string> {
  const configured = value?.split(',').map((origin) => origin.trim()).filter(Boolean);
  const origins = configured?.length ? configured : defaultCorsOrigins;
  if (origins.includes('*')) {
    throw new Error('CORS_ALLOWED_ORIGINS must list exact origins; wildcard origins are not allowed.');
  }
  return new Set(origins);
}

export function isCorsOriginAllowed(origin: string | undefined, allowed: Set<string>): boolean {
  return origin === undefined || allowed.has(origin);
}

/**
 * Essential runtime configuration.
 *
 * Only the values every API process needs are validated here: the PostgreSQL
 * runtime connection read by `DatabaseService` and the public Supabase project
 * URL used to verify JWTs. Mail relay, Observe instrumentation, the RBAC
 * rollout switch and the demo-request relay secret stay optional or
 * conditional and keep their own semantics.
 */
const essentialUrlVariables = ['DATABASE_URL', 'SUPABASE_URL'] as const;

type EssentialUrlVariable = (typeof essentialUrlVariables)[number];

const loopbackHosts: readonly string[] = ['localhost', '127.0.0.1', '[::1]'];

const essentialUrlRules: Record<
  EssentialUrlVariable,
  { protocols: readonly string[]; description: string }
> = {
  // The postgres client accepts the PostgreSQL URI schemes.
  DATABASE_URL: { protocols: ['postgres:', 'postgresql:'], description: 'postgres:// or postgresql://' },
  // The JWT verifier builds `<SUPABASE_URL>/auth/v1` and fetches the JWKS over
  // HTTP(S); loopback fixtures stay valid.
  SUPABASE_URL: { protocols: ['http:', 'https:'], description: 'https://, or http:// on a loopback host' },
};

/**
 * Validates the essential configuration of the API process.
 *
 * The check is synchronous and runs while the configuration module starts, so a
 * missing or unusable value is reported before the API serves a request
 * instead of surfacing later as an opaque connection or authentication error.
 *
 * Errors name the offending variable only. Values are never echoed, because
 * they can carry passwords, query parameters or tokens.
 */
export function validateRuntimeConfig(config: Record<string, unknown>): Record<string, unknown> {
  for (const name of essentialUrlVariables) {
    assertEssentialUrl(config, name);
  }
  return config;
}

function assertEssentialUrl(config: Record<string, unknown>, name: EssentialUrlVariable): void {
  const rule = essentialUrlRules[name];
  const raw = config[name];
  const value = typeof raw === 'string' ? raw.trim() : '';

  if (!value) {
    throw new Error(`${name} is required and must not be empty.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid URL using ${rule.description}.`);
  }

  const remoteHttp = parsed.protocol === 'http:' && !loopbackHosts.includes(parsed.hostname);
  if (!rule.protocols.includes(parsed.protocol) || remoteHttp) {
    throw new Error(`${name} must use ${rule.description}.`);
  }

  // A URL without a host is unusable for a remote endpoint. PostgreSQL
  // connections over a local socket carry the host as a query parameter
  // instead, which the postgres client also supports.
  if (!parsed.hostname && !parsed.searchParams.has('host')) {
    throw new Error(`${name} must name a host.`);
  }
}
