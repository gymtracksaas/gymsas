/**
 * Server-safe client for `GET /v1/me/context` (Wave 1 auth-role-dashboard).
 *
 * Must only be imported from server components / route handlers: it relies
 * on the request-scoped Agent 3 auth helper (via `./auth`) and never touches
 * `localStorage` or other browser APIs.
 *
 * INTEGRATION ASSUMPTION (Agent 4 — API `GET /v1/me/context`):
 * Canonical response shape assumed here:
 * ```json
 * {
 *   "user": { "id": "uuid", "email": "owner@example.com" },
 *   "organizations": [
 *     {
 *       "id": "uuid",
 *       "name": "Acme Gym",
 *       "role": "owner",
 *       "sites": [{ "id": "uuid", "name": "Downtown", "isActive": true }]
 *     }
 *   ]
 * }
 * ```
 * The normalizers below also tolerate common variants
 * (`organizationId`/`organizationName`, `siteId`/`siteName`,
 * `is_active`, uppercase roles) so minor contract drift does not break
 * the shell. Reconcile field names with Agent 4's final contract at
 * integration; the narrowing behaviour below must be preserved:
 *  - 401 (or missing session/token) → `{ ok: false, reason: "unauthenticated" }`
 *  - 403 → `{ ok: false, reason: "forbidden" }`
 *  - network error, 503, or any other non-OK status → "unavailable"
 *    (never surface API downtime as "no access").
 *  - 200 with zero organizations → `ok: true` with an empty list; the
 *    pages map a *valid* zero-org user to `/no-access`, which is distinct
 *    from auth failure or API downtime.
 */

export type StaffRole = "owner" | "manager";
export type OrganizationStatus = "provisioning" | "active" | "suspended";

export interface MeContextSite {
  id: string;
  name: string;
  /** Inactive assignments do not count as usable sites for managers. */
  isActive: boolean;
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
}

export type MeContextFailureReason = "unauthenticated" | "unavailable" | "forbidden";

export type MeContextResult =
  | { ok: true; context: MeContext }
  | { ok: false; reason: MeContextFailureReason };

interface RequestAuth {
  user: MeContextUser | null;
  accessToken: string | null;
}

export function buildApiHeaders(accessToken: string, bypassSecret?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
  };
  const normalizedBypassSecret = bypassSecret?.trim();
  if (normalizedBypassSecret) {
    headers["x-vercel-protection-bypass"] = normalizedBypassSecret;
  }
  return headers;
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
  if (!id) return null;
  const isActive =
    typeof record.isActive === "boolean"
      ? record.isActive
      : typeof record.is_active === "boolean"
        ? record.is_active
        : true;
  return {
    id,
    name: firstString(record.name, record.siteName, record.site_name) ?? "Unnamed site",
    isActive,
  };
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
  if (!id || !role || !status) return null;
  const rawSites = Array.isArray(record.sites) ? record.sites : [];
  return {
    id,
    name:
      firstString(record.name, record.organizationName, record.organization_name) ??
      "Unnamed organization",
    role,
    status,
    sites: rawSites
      .map(normalizeSite)
      .filter((site): site is MeContextSite => site !== null),
  };
}

function normalizeContext(payload: unknown, fallbackUser: MeContextUser): MeContext | null {
  const record = asRecord(payload);
  if (!record) return null;
  const rawUser = asRecord(record.user);
  const user: MeContextUser = {
    id: firstString(rawUser?.id, rawUser?.userId, rawUser?.user_id) ?? fallbackUser.id,
    email:
      firstString(rawUser?.email) ?? (rawUser ? fallbackUser.email : fallbackUser.email),
  };
  const rawOrgs = Array.isArray(record.organizations)
    ? record.organizations
    : Array.isArray(record.orgs)
      ? record.orgs
      : null;
  if (!rawOrgs) return null;
  return {
    user,
    organizations: rawOrgs
      .map(normalizeOrganization)
      .filter((org): org is MeContextOrganization => org !== null),
  };
}

/**
 * Fetch the signed-in staff member's Wave 1 role context.
 * Never throws: every failure mode maps to a discriminated `reason`.
 */
export async function getMeContextForAuth(
  { user, accessToken }: RequestAuth,
  fetcher: typeof fetch = fetch,
): Promise<MeContextResult> {
  if (!user || !accessToken) {
    return { ok: false, reason: "unauthenticated" };
  }

  // Provided by Agent 6 (web env wiring); missing/empty base URL means the
  // API endpoint is unreachable, which is "unavailable" — not "no access".
  const apiBase = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (!apiBase) {
    return { ok: false, reason: "unavailable" };
  }

  let response: Response;
  try {
    response = await fetcher(`${apiBase.replace(/\/+$/, "")}/v1/me/context`, {
      method: "GET",
      headers: buildApiHeaders(
        accessToken,
        process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET,
      ),
      cache: "no-store",
    });
  } catch {
    return { ok: false, reason: "unavailable" };
  }

  if (response.status === 401) return { ok: false, reason: "unauthenticated" };
  if (response.status === 403) return { ok: false, reason: "forbidden" };
  if (!response.ok) return { ok: false, reason: "unavailable" };

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, reason: "unavailable" };
  }

  const context = normalizeContext(payload, { id: user.id, email: user.email });
  if (!context) return { ok: false, reason: "unavailable" };
  return { ok: true, context };
}

export async function getMeContext(): Promise<MeContextResult> {
  try {
    const { getRequestAuth } = await import("./auth");
    return getMeContextForAuth(await getRequestAuth());
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
