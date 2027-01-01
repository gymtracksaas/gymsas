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

import { readCashShiftReminders, type CashShiftReminder } from "./cash-shift-reminders.ts";
import { asRecord } from "../record.ts";
import { cache } from "react";
import { validTimestamp } from "./timestamp.ts";

import {
  tryRequestGymtrackApi,
  type GymtrackApiFetcher,
  type GymtrackApiFailure,
} from "./server-api.ts";

const ME_CONTEXT_PATH = "/v1/me/context";

export type StaffRole = "owner" | "manager" | "custom";
export type OrganizationStatus = "provisioning" | "active" | "suspended";

export interface MeContextSite {
  id: string;
  name: string;
  /** Timezone returned by the staff-context API for this site. */
  timezone: string;
}

/**
 * Additive custom-role detail for a `role: "custom"` organization. `permissions`
 * is a render hint only — a snapshot of the role's granted catalogue keys. It is
 * never an authorization decision: every operation still resolves access on the
 * server, and this value must not be used to gate a request.
 */
export interface MeContextCustomRole {
  id: string;
  name: string;
  permissions: string[];
}

export interface MeContextOrganization {
  id: string;
  name: string;
  logoVersion?: string;
  role: StaffRole;
  status: OrganizationStatus;
  sites: MeContextSite[];
  cashPinRequired: boolean;
  hasCashPin: boolean;
  /**
   * Present exactly when `role === "custom"`. A custom role is never reported as
   * `"manager"`; its label comes from here.
   */
  customRole?: MeContextCustomRole;
}

export interface MeContextUser {
  id: string;
  email: string | null;
  photoVersion?: string;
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
  unreadPlatformNotifications?: number;
}

export type MeContextFailureReason = "unauthenticated" | "unavailable" | "forbidden";

const CONTEXT_DENIAL_CODES = [
  "PASSWORD_CHANGE_REQUIRED",
  "PASSWORD_CHANGE_EXPIRED",
  "CREDENTIAL_REVOKED",
  "SESSION_INVALIDATED",
  "ORGANIZATION_SETUP_REQUIRED",
] as const;

type ContextDenialCode = (typeof CONTEXT_DENIAL_CODES)[number];

export type MeContextResult =
  | { ok: true; context: MeContext }
  | { ok: false; reason: MeContextFailureReason; code?: ContextDenialCode; reauthenticate?: true };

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

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value === value.trim()
    ? value
    : null;
}

function asNonBlankText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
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
  // An organization-defined custom role: a distinct, additive value. It is never
  // folded into "manager".
  if (lowered === "custom") return "custom";
  return null;
}

/**
 * A custom role must carry a well-formed id, a non-empty label and a duplicate-
 * free permission list. Anything malformed invalidates the whole payload rather
 * than silently dropping the role detail, matching `platformAdmin` handling: a
 * partial custom-role fact would be an authorization conclusion invented by the
 * web layer.
 */
function normalizeCustomRole(value: unknown): MeContextCustomRole | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  const name = asNonBlankText(record.name);
  if (!id || !UUID_PATTERN.test(id) || !name || !Array.isArray(record.permissions)) {
    return null;
  }
  const permissions: string[] = [];
  const seen = new Set<string>();
  for (const raw of record.permissions) {
    const key = asString(raw);
    if (!key || seen.has(key)) return null;
    seen.add(key);
    permissions.push(key);
  }
  return { id, name, permissions };
}

function normalizeOrganizationStatus(value: unknown): OrganizationStatus | null {
  if (value === "provisioning" || value === "active" || value === "suspended") {
    return value;
  }
  return null;
}

function normalizeOrganizationFlag(value: unknown): boolean | null {
  if (value === undefined) return false;
  return typeof value === "boolean" ? value : null;
}

let lastSupportedTimezone: string | undefined;

/**
 * A supported timezone is a non-empty, whitespace-free named IANA identifier
 * accepted by Intl.DateTimeFormat (including UTC). Numeric offsets are not
 * accepted, and missing or malformed timezone data invalidates the context.
 */
export function isSupportedSiteTimezone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value !== value.trim()) {
    return false;
  }
  if (/^[+-]\d{2}(?::?\d{2})?$/.test(value)) return false;
  try {
    if (value === lastSupportedTimezone) return true;
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    lastSupportedTimezone = value;
    return true;
  } catch {
    return false;
  }
}

function normalizeSite(value: unknown): MeContextSite | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  const name = asNonBlankText(record.name);
  const timezone = record.timezone;
  if (!id || !name || !isSupportedSiteTimezone(timezone)) return null;
  return { id, name, timezone };
}

function normalizeOrganization(value: unknown): MeContextOrganization | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  const name = asNonBlankText(record.name);
  const role = normalizeRole(record.role);
  const status = normalizeOrganizationStatus(record.status);
  if (!id || !UUID_PATTERN.test(id) || !name || !role || !status || !Array.isArray(record.sites)) return null;
  const sites: MeContextSite[] = [];
  const siteIds = new Set<string>();
  for (const rawSite of record.sites) {
    const site = normalizeSite(rawSite);
    if (!site || siteIds.has(site.id)) return null;
    siteIds.add(site.id);
    sites.push(site);
  }
  // A custom role must carry its role detail; a legacy role must not. A missing
  // or stray `customRole` is malformed rather than something to ignore: either
  // way we would be inventing a role fact the API did not state.
  const customRole = normalizeCustomRole(record.customRole);
  if (role === "custom" && customRole === null) return null;
  if (role !== "custom" && record.customRole !== undefined) return null;
  const cashPinRequired = normalizeOrganizationFlag(record.cashPinRequired);
  const hasCashPin = normalizeOrganizationFlag(record.hasCashPin);
  if (cashPinRequired === null || hasCashPin === null) return null;
  const rawLogo = asString(record.logoVersion);
  const logoVersion = rawLogo && UUID_PATTERN.test(rawLogo) ? rawLogo : undefined;
  return {
    id,
    name,
    ...(logoVersion ? { logoVersion } : {}),
    role,
    status,
    sites,
    cashPinRequired,
    hasCashPin,
    ...(customRole ? { customRole } : {}),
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

function ownPhotoVersion(user: Record<string, unknown>): Pick<MeContextUser, "photoVersion"> {
  const version = asString(user.photoVersion);
  return version && UUID_PATTERN.test(version) ? { photoVersion: version } : {};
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
    ...ownPhotoVersion(rawUser),
  };
  if (!Array.isArray(record.organizations)) return null;
  const organizations: MeContextOrganization[] = [];
  const organizationIds = new Set<string>();
  for (const rawOrganization of record.organizations) {
    const organization = normalizeOrganization(rawOrganization);
    if (!organization || organizationIds.has(organization.id.toLowerCase())) return null;
    organizationIds.add(organization.id.toLowerCase());
    organizations.push(organization);
  }
  const platformAdmin = normalizePlatformAdmin(record.platformAdmin);
  if (platformAdmin === null) return null;
  return {
    user,
    organizations,
    platformAdmin,
    ...(platformAdmin && isUnreadCount(record.unreadPlatformNotifications)
      ? { unreadPlatformNotifications: record.unreadPlatformNotifications }
      : {}),
  };
}

function isUnreadCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export interface WorkspaceAnnouncement {
  id: string;
  priority: "important";
  title: string;
  body: string;
  publishedAt: string;
  read: boolean | null;
}

export interface WorkspaceAnnouncementSummary {
  total: number;
  unread: number;
  unreadNotifications?: number;
  cashShiftReminders?: CashShiftReminder[];
  important: WorkspaceAnnouncement | null;
  refreshAfterMs: number | null;
}

export interface SelectedWorkspace {
  user: MeContextUser;
  organization: MeContextOrganization;
  organizationCount: number;
  platformAdmin: boolean;
  announcementSummary?: WorkspaceAnnouncementSummary | null;
  accessFingerprint?: string;
}

const ACCESS_FINGERPRINT_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function normalizeAccessFingerprint(value: unknown): string | undefined {
  return typeof value === "string" && ACCESS_FINGERPRINT_PATTERN.test(value) ? value : undefined;
}

function normalizeWorkspaceAnnouncement(value: unknown): WorkspaceAnnouncement | null | undefined {
  if (value === null) return null;
  const record = asRecord(value);
  if (!record || record.priority !== "important" || typeof record.id !== "string"
    || typeof record.title !== "string" || !record.title.trim()
    || typeof record.body !== "string" || !record.body.trim()
    || !validTimestamp(record.publishedAt)
    || (record.read !== null && typeof record.read !== "boolean")) return undefined;
  return { id: record.id, priority: "important", title: record.title, body: record.body, publishedAt: record.publishedAt, read: record.read };
}

export function normalizeWorkspaceAnnouncementSummary(value: unknown): WorkspaceAnnouncementSummary | null | undefined {
  if (value === null) return null;
  const record = asRecord(value);
  if (!record || typeof record.total !== "number" || !Number.isSafeInteger(record.total) || record.total < 0
    || typeof record.unread !== "number" || !Number.isSafeInteger(record.unread) || record.unread < 0 || record.unread > record.total) return undefined;
  const important = normalizeWorkspaceAnnouncement(record.importantAnnouncement);
  if (important === undefined || (important && record.total === 0)) return undefined;
  let refreshAfterMs: number | null = null;
  if ("refreshAfterMs" in record) {
    if (typeof record.refreshAfterMs !== "number" || !Number.isSafeInteger(record.refreshAfterMs) || record.refreshAfterMs <= 0) return undefined;
    refreshAfterMs = record.refreshAfterMs;
  }
  const { unreadNotifications } = record;
  const cashShiftReminders=readCashShiftReminders(record.cashShiftReminders);
  if(record.cashShiftReminders!==undefined&&cashShiftReminders===undefined)return undefined;
  if (unreadNotifications !== undefined && !isUnreadCount(unreadNotifications)) return undefined;
  return {
    total: record.total, unread: record.unread, important, refreshAfterMs,
    ...(unreadNotifications === undefined ? {} : { unreadNotifications }),
    ...(cashShiftReminders===undefined?{}:{cashShiftReminders}),
  };
}

export function normalizeSelectedWorkspace(
  payload: unknown,
  fallbackUser: MeContextUser,
  organizationId: string,
): SelectedWorkspace | null {
  const record = asRecord(payload);
  if (!record) return null;
  const rawUser = asRecord(record.user);
  if (rawUser?.id !== fallbackUser.id) return null;
  const rawOrganization = asRecord(record.organization);
  if (!rawOrganization || typeof rawOrganization.cashPinRequired !== "boolean" ||
    typeof rawOrganization.hasCashPin !== "boolean" || !Array.isArray(rawOrganization.sites) ||
    !rawOrganization.sites.every((site) => UUID_PATTERN.test(asString(asRecord(site)?.id) ?? ""))) return null;
  const organization = normalizeOrganization(rawOrganization);
  if (!organization || organization.id.toLowerCase() !== organizationId.toLowerCase()) return null;
  const platformAdmin = normalizePlatformAdmin(record.platformAdmin);
  const organizationCount = record.organizationCount;
  if (platformAdmin === null || typeof organizationCount !== "number" ||
    !Number.isSafeInteger(organizationCount) || organizationCount < 1) return null;
  const announcementSummary = normalizeWorkspaceAnnouncementSummary(record.announcementSummary);
  const accessFingerprint = normalizeAccessFingerprint(record.accessFingerprint);
  return {
    user: { id: fallbackUser.id, email: firstString(rawUser.email) ?? fallbackUser.email, ...ownPhotoVersion(rawUser) },
    organization,
    organizationCount,
    platformAdmin,
    ...(announcementSummary === undefined ? {} : { announcementSummary }),
    ...(accessFingerprint === undefined ? {} : { accessFingerprint }),
  };
}

/** Map a transport failure onto the MeContext reason vocabulary. */
function meContextReasonForFailure(failure: GymtrackApiFailure): MeContextFailureReason {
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
    const reason = meContextReasonForFailure(result);
    const code = CONTEXT_DENIAL_CODES.find((allowed) => allowed === result.error.code &&
      (result.error.status === 403 || (allowed === "SESSION_INVALIDATED" && result.error.status === 401)));
    if (code) return { ok: false, reason, code };
    if (reason === "unauthenticated") return { ok: false, reason, reauthenticate: true };
    return { ok: false, reason };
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
async function resolveMeContext(
  deps: MeContextDependencies = {},
): Promise<MeContextResult> {
  try {
    const resolveAuth = deps.resolveAuth ?? defaultResolveAuth;
    return getMeContextForAuth(await resolveAuth(), deps.fetcher);
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

export const getMeContext = cache(resolveMeContext);
