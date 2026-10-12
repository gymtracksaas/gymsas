/**
 * Normalizer for `GET /v1/me/context` (Wave 1 role/dashboard shell).
 *
 * Must only be imported from server components / route handlers: it relies on
 * the request-scoped Supabase auth helper and the shared Nest transport in
 * `./server-api`, and never touches `localStorage` or other browser APIs.
 *
 * Canonical response shape:
 * ```json
 * {
 *   "user": { "id": "uuid", "email": "owner@example.com" },
 *   "organizations": [
 *     {
 *       "id": "uuid",
 *       "name": "Acme Gym",
 *       "role": "owner",
 *       "status": "active",
 *       "sites": [{ "id": "uuid", "name": "Downtown", "timezone": "Africa/Casablanca" }]
 *     }
 *   ],
 *   "platformAdmin": true
 * }
 * ```
 *
 * Narrowing behaviour is a security property, not a convenience:
 *  - 401 (or no verified session/token) → `{ ok: false, reason: "unauthenticated" }`
 *  - 403 → `{ ok: false, reason: "forbidden" }`
 *  - missing API configuration, network error, 5xx, any other non-OK status, or
 *    an unreadable/malformed payload → `{ ok: false, reason: "unavailable" }`.
 *    An infrastructure failure is NEVER surfaced as "no access".
 *  - 200 with zero organizations → `ok: true` with an empty list. Pages map a
 *    *valid* zero-org user to `/no-access`, which is distinct from both auth
 *    failure and API downtime.
 *  - `platformAdmin` missing or not a boolean → the whole payload is malformed
 *    (`unavailable`). It is never defaulted to `false`, because a silent
 *    `false` would be an authorization/routing conclusion invented by the web
 *    layer out of bad data.
 */

import {
  buildApiHeaders,
  tryRequestGymtrackApi,
  type GymtrackApiFetcher,
  type GymtrackApiFailure,
} from "./server-api.ts";

export { buildApiHeaders };

export const ME_CONTEXT_PATH = "/v1/me/context";

export type StaffRole = "owner" | "manager";
export type OrganizationStatus = "provisioning" | "active" | "suspended";

export interface MeContextSite {
  id: string;
  name: string;
  timezone: string;
}

export interface MeContextOrganization {
  id: string;
  name: string;
  role: StaffRole;
  status: OrganizationStatus;
  sites: MeContextSite[];
}

export interface MeContextUser {
  id: string;
  email: string | null;
}

export interface MeContext {
  user: MeContextUser;
  organizations: MeContextOrganization[];
  /**
   * Live Platform Admin capability from the API. Preserved verbatim; the web
   * layer never derives it, never caches it, and never treats a malformed value
   * as `false`.
   */
  platformAdmin: boolean;
}

export type MeContextFailureReason = "unauthenticated" | "unavailable" | "forbidden";

export type MeContextResult =
  | { ok: true; context: MeContext }
  | { ok: false; reason: MeContextFailureReason };

export interface MeContextRequestAuth {
  user: MeContextUser | null;
  accessToken: string | null;
  failure?: "unavailable";
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Resolves verified request auth. Injectable so pages' entry point is testable. */
export type MeContextAuthResolver = () => Promise<MeContextRequestAuth>;

export interface MeContextDependencies {
  /**
   * Defaults to `getRequestAuth()`. A resolver that throws is an unavailable
   * context, never an unauthenticated one: a module-resolution or runtime fault
   * must not be mistaken for a signed-out visitor.
   */
  resolveAuth?: MeContextAuthResolver;
  /** Defaults to the global `fetch`. */
  fetcher?: GymtrackApiFetcher;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    const str = asString(value);
    if (str !== null) return str;
  }
  return null;
}

function normalizeRole(value: unknown): StaffRole | null {
  if (typeof value !== "string") return null;
  const lowered = value.toLowerCase();
  if (lowered === "owner") return "owner";
  if (lowered === "manager") return "manager";
  return null;
}

function normalizeOrganizationStatus(value: unknown): OrganizationStatus | null {
  if (value === "provisioning" || value === "active" || value === "suspended") {
    return value;
  }
  return null;
}

function normalizeSite(value: unknown): MeContextSite | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = firstString(record.id, record.siteId, record.site_id);
  const name = firstString(record.name, record.siteName, record.site_name);
  const timezone = asString(record.timezone);
  if (!id || !name || !timezone || !isTimezone(timezone)) return null;
  return {
    id,
    name,
    timezone,
  };
}

function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function normalizeOrganization(value: unknown): MeContextOrganization | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = firstString(
    record.id,
    record.organizationId,
    record.organization_id,
  );
  const role = normalizeRole(firstString(record.role, record.staffRole, record.staff_role));
  const status = normalizeOrganizationStatus(record.status);
  if (!id || !UUID_PATTERN.test(id) || !role || !status) return null;
  if (!Array.isArray(record.sites)) return null;
  const sites: MeContextSite[] = [];
  for (const value of record.sites) {
    const site = normalizeSite(value);
    if (!site) return null;
    sites.push(site);
  }
  return {
    id,
    name:
      firstString(record.name, record.organizationName, record.organization_name) ??
      "Unnamed organization",
    role,
    status,
    sites,
  };
}

/**
 * Strictly `true`/`false`, or nothing. `"true"`, `1`, `0`, `null`, objects and
 * arrays all fail closed: returning `null` here rejects the entire context as
 * malformed.
 */
export function normalizePlatformAdmin(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/**
 * Returns `null` for any malformed payload. Callers must map `null` to
 * `unavailable` — never to a zero-access / non-admin conclusion.
 */
export function normalizeContext(
  payload: unknown,
  fallbackUser: MeContextUser,
): MeContext | null {
  const record = asRecord(payload);
  if (!record) return null;
  const rawUser = asRecord(record.user);
  if (rawUser?.id !== fallbackUser.id) return null;
  const user: MeContextUser = {
    id: fallbackUser.id,
    email: firstString(rawUser?.email) ?? fallbackUser.email,
  };
  const rawOrgs = Array.isArray(record.organizations) ? record.organizations : null;
  if (!rawOrgs) return null;
  const organizations = rawOrgs.map(normalizeOrganization);
  if (organizations.some((organization) => organization === null)) return null;
  const platformAdmin = normalizePlatformAdmin(record.platformAdmin);
  if (platformAdmin === null) return null;
  return {
    user,
    organizations: organizations as MeContextOrganization[],
    platformAdmin,
  };
}

/** Map a transport failure onto the MeContext reason vocabulary. */
export function meContextReasonForFailure(failure: GymtrackApiFailure): MeContextFailureReason {
  const { error } = failure;
  if (error.kind === "unauthenticated" || error.status === 401) return "unauthenticated";
  if (error.kind === "unconfigured") return "unavailable";
  if (error.status === 403) return "forbidden";
  return "unavailable";
}

/**
 * Fetch the signed-in staff member's Wave 1 role context.
 * Never throws: every failure mode maps to a discriminated `reason`.
 */
export async function getMeContextForAuth(
  { user, accessToken, failure }: MeContextRequestAuth,
  fetcher?: GymtrackApiFetcher,
): Promise<MeContextResult> {
  if (failure === "unavailable") return { ok: false, reason: "unavailable" };
  if (!user || !accessToken) {
    return { ok: false, reason: "unauthenticated" };
  }

  const result = await tryRequestGymtrackApi<unknown>(ME_CONTEXT_PATH, {
    resolveAuth: async () => ({ user, accessToken }),
    ...(fetcher ? { fetcher } : {}),
  });

  if (!result.ok) {
    return { ok: false, reason: meContextReasonForFailure(result) };
  }

  const context = normalizeContext(result.data, { id: user.id, email: user.email });
  if (!context) return { ok: false, reason: "unavailable" };
  return { ok: true, context };
}

/**
 * Default auth resolution for the page entry point.
 *
 * The lazy, explicitly-extensioned specifier is deliberate: this module is
 * imported directly by the unit-test runner, which matches relative ESM
 * specifiers literally, so `./auth.ts` resolves there while `./auth` does not.
 * Keeping the import lazy also means importing `me-context.ts` never pulls in
 * `next/headers` or the `@/` alias chain — tests inject `resolveAuth` and never
 * depend on either. Neither the resolver nor its result exposes a token beyond
 * the single bearer value the transport already owns.
 */
async function defaultResolveAuth(): Promise<MeContextRequestAuth> {
  const { getRequestAuth } = await import("./auth.ts");
  return getRequestAuth();
}

/**
 * Fetch the signed-in staff member's Wave 1 role context.
 * Never throws: every failure mode maps to a discriminated `reason`.
 */
export async function getMeContext(
  deps: MeContextDependencies = {},
): Promise<MeContextResult> {
  try {
    const resolveAuth = deps.resolveAuth ?? defaultResolveAuth;
    return getMeContextForAuth(await resolveAuth(), deps.fetcher);
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
