import {
  contractText,
  contractNullableText,
  contractTimestamp,
  contractArray,
  contractObject,
  contractFail,
  contractCount,
  trimmed,
  requiredText,
  adminFormError,
  SLUG_SHAPE,
  adminOrganizationPath,
  type AdminRequestDependencies,
  requestAdminApi,
  ADMIN_ORGANIZATIONS_PATH,
  adminApiErrorMessage,
  AdminApiError,
} from "./admin-client.ts";
import { normalizeCurrentGymSubscription, normalizeGymSubscriptionSection, type CurrentGymSubscription, type GymSubscriptionDirectoryFilter, type GymSubscriptionSection } from "./admin-subscriptions.ts";
import {
  type OwnerInvitation,
  normalizeOwnerInvitations,
} from "./admin-invitations.ts";

export type OrganizationStatus = "provisioning" | "active" | "suspended";

export type ReadinessRequirement = "site_required" | "active_owner_required";

export interface AdminOrganization {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly currency: string;
  readonly timezone: string;
  readonly status: OrganizationStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AdminSite {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  readonly timezone: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OrganizationReadiness {
  readonly siteCount: number;
  readonly activeOwnerCount: number;
  readonly ready: boolean;
  readonly missing: readonly ReadinessRequirement[];
}

function contractStatus(
  value: unknown,
  context: string,
): OrganizationStatus {
  if (
    value === "provisioning" ||
    value === "active" ||
    value === "suspended"
  ) {
    return value;
  }
  return contractFail(`${context} has an unknown lifecycle status.`);
}

export function normalizeAdminOrganization(value: unknown): AdminOrganization {
  const context = "organization";
  const record = contractObject(value, context);
  return {
    id: contractText(record, "id", context),
    name: contractText(record, "name", context),
    slug: contractText(record, "slug", context),
    phone: contractNullableText(record, "phone", context),
    email: contractNullableText(record, "email", context),
    currency: contractText(record, "currency", context),
    timezone: contractText(record, "timezone", context),
    status: contractStatus(record["status"], context),
    createdAt: contractTimestamp(record, "createdAt", context),
    updatedAt: contractTimestamp(record, "updatedAt", context),
  };
}

function normalizeAdminOrganizations(value: unknown): AdminOrganization[] {
  return contractArray(value, "organizations").map((item) =>
    normalizeAdminOrganization(item),
  );
}

function normalizeAdminSite(value: unknown): AdminSite {
  const context = "site";
  const record = contractObject(value, context);
  return {
    id: contractText(record, "id", context),
    organizationId: contractText(record, "organizationId", context),
    name: contractText(record, "name", context),
    timezone: contractText(record, "timezone", context),
    createdAt: contractTimestamp(record, "createdAt", context),
    updatedAt: contractTimestamp(record, "updatedAt", context),
  };
}

function normalizeAdminSites(value: unknown): AdminSite[] {
  return contractArray(value, "sites").map((item) => normalizeAdminSite(item));
}

export function normalizeOrganizationReadiness(
  value: unknown,
): OrganizationReadiness {
  const context = "readiness";
  const record = contractObject(value, context);
  const rawMissing = contractArray(record["missing"], "readiness.missing");
  const missing: ReadinessRequirement[] = [];
  for (const item of rawMissing) {
    if (item === "site_required" || item === "active_owner_required") {
      missing.push(item);
      continue;
    }
    contractFail("readiness.missing contains an unknown requirement.");
  }
  const ready = record["ready"];
  if (typeof ready !== "boolean") contractFail("readiness.ready must be a boolean.");
  return {
    siteCount: contractCount(record["siteCount"], "siteCount", context),
    activeOwnerCount: contractCount(record["activeOwnerCount"], "activeOwnerCount", context),
    ready,
    missing,
  };
}

export interface AdminOrganizationSuspension {
  readonly reason: string | null;
  readonly suspendedAt: string;
  readonly suspendedBy: string | null;
}

export interface AdminOrganizationWorkspace {
  readonly organization: AdminOrganization;
  readonly sites: readonly AdminSite[];
  readonly readiness: OrganizationReadiness;
  readonly invitations: readonly OwnerInvitation[];
  readonly subscription: GymSubscriptionSection | null;
  readonly suspension: AdminOrganizationSuspension | null;
}

function normalizeAdminSuspension(value: unknown): AdminOrganizationSuspension | null {
  if (value === undefined || value === null) return null;
  const context = "organization workspace suspension";
  const record = contractObject(value, context);
  const reason = record["reason"];
  if (reason !== null && typeof reason !== "string") {
    contractFail("organization workspace suspension has a non-text reason.");
  }
  return {
    reason,
    suspendedAt: contractTimestamp(record, "suspendedAt", context),
    suspendedBy: contractNullableText(record, "suspendedBy", context),
  };
}

function normalizeAdminOrganizationWorkspace(
  value: unknown,
): AdminOrganizationWorkspace {
  const context = "organization workspace";
  const record = contractObject(value, context);
  return {
    organization: normalizeAdminOrganization(record["organization"]),
    sites: normalizeAdminSites(record["sites"]),
    readiness: normalizeOrganizationReadiness(record["readiness"]),
    invitations: normalizeOwnerInvitations(record["invitations"]),
    subscription: record["subscription"] === undefined ? null : normalizeGymSubscriptionSection(record["subscription"]),
    suspension: normalizeAdminSuspension(record["suspension"]),
  };
}

export interface CreateOrganizationInput {
  readonly name?: string;
  readonly slug?: string;
  readonly phone?: string;
  readonly email?: string;
  readonly timezone?: string;
}

export interface UpdateOrganizationInput {
  readonly name?: string;
  readonly phone?: string;
  readonly email?: string;
  readonly currency?: string;
  readonly timezone?: string;
}

export interface CreateSiteInput {
  readonly name?: string;
  readonly timezone?: string;
}

export interface UpdateSiteInput {
  readonly name?: string;
  readonly timezone?: string;
}

export function buildCreateOrganizationBody(
  input: CreateOrganizationInput,
): Record<string, unknown> {
  const name = requiredText(input.name, "Organization name");
  const slug = requiredText(input.slug, "Slug");
  if (!SLUG_SHAPE.test(slug) || slug.length > 100) {
    throw adminFormError(
      "Slug must be lowercase letters, numbers, and single hyphens.",
    );
  }
  if (name.length > 150) {
    throw adminFormError("Organization name must be 150 characters or fewer.");
  }
  const body: Record<string, unknown> = { name, slug };
  const phone = trimmed(input.phone);
  if (phone.length > 0) body.phone = phone;
  const email = trimmed(input.email);
  if (email.length > 0) body.email = email;
  const timezone = trimmed(input.timezone);
  if (timezone.length > 0) body.timezone = timezone;
  return body;
}

export function buildUpdateOrganizationBody(
  input: UpdateOrganizationInput,
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const name = trimmed(input.name);
  if (name.length > 0) body.name = name;
  const phone = trimmed(input.phone);
  body.phone = phone.length > 0 ? phone : null;
  const email = trimmed(input.email);
  body.email = email.length > 0 ? email : null;
  const currency = trimmed(input.currency);
  if (currency.length > 0) body.currency = currency;
  const timezone = trimmed(input.timezone);
  if (timezone.length > 0) body.timezone = timezone;
  return body;
}

export function buildCreateSiteBody(input: CreateSiteInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: requiredText(input.name, "Site name"),
  };
  const timezone = trimmed(input.timezone);
  if (timezone.length > 0) body.timezone = timezone;
  return body;
}

export function buildUpdateSiteBody(input: UpdateSiteInput): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const name = trimmed(input.name);
  if (name.length > 0) body.name = name;
  const timezone = trimmed(input.timezone);
  if (timezone.length > 0) body.timezone = timezone;
  if (Object.keys(body).length === 0) {
    throw adminFormError("Provide at least one field to update.");
  }
  return body;
}

export function adminSitePath(organizationId: string, siteId: string): string {
  return `${adminOrganizationPath(organizationId)}/sites/${encodeURIComponent(siteId)}`;
}

export async function listAdminOrganizations(
  deps: AdminRequestDependencies = {},
): Promise<AdminOrganization[]> {
  return normalizeAdminOrganizations(
    await requestAdminApi<unknown>(ADMIN_ORGANIZATIONS_PATH, deps),
  );
}

export async function createAdminOrganization(
  input: CreateOrganizationInput,
  deps: AdminRequestDependencies = {},
): Promise<AdminOrganization> {
  return normalizeAdminOrganization(
    await requestAdminApi<unknown>(ADMIN_ORGANIZATIONS_PATH, {
      ...deps,
      method: "POST",
      body: buildCreateOrganizationBody(input),
    }),
  );
}

export async function updateAdminOrganization(
  organizationId: string,
  input: UpdateOrganizationInput,
  deps: AdminRequestDependencies = {},
): Promise<AdminOrganization> {
  return normalizeAdminOrganization(
    await requestAdminApi<unknown>(adminOrganizationPath(organizationId), {
      ...deps,
      method: "PATCH",
      body: buildUpdateOrganizationBody(input),
    }),
  );
}

export async function listAdminSites(
  organizationId: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminSite[]> {
  return normalizeAdminSites(
    await requestAdminApi<unknown>(
      `${adminOrganizationPath(organizationId)}/sites`,
      deps,
    ),
  );
}

export async function createAdminSite(
  organizationId: string,
  input: CreateSiteInput,
  deps: AdminRequestDependencies = {},
): Promise<AdminSite> {
  return normalizeAdminSite(
    await requestAdminApi<unknown>(
      `${adminOrganizationPath(organizationId)}/sites`,
      { ...deps, method: "POST", body: buildCreateSiteBody(input) },
    ),
  );
}

export async function updateAdminSite(
  organizationId: string,
  siteId: string,
  input: UpdateSiteInput,
  deps: AdminRequestDependencies = {},
): Promise<AdminSite> {
  return normalizeAdminSite(
    await requestAdminApi<unknown>(adminSitePath(organizationId, siteId), {
      ...deps,
      method: "PATCH",
      body: buildUpdateSiteBody(input),
    }),
  );
}

export async function getAdminOrganizationReadiness(
  organizationId: string,
  deps: AdminRequestDependencies = {},
): Promise<OrganizationReadiness> {
  return normalizeOrganizationReadiness(
    await requestAdminApi<unknown>(
      `${adminOrganizationPath(organizationId)}/readiness`,
      deps,
    ),
  );
}

async function getAdminOrganizationWorkspace(
  organizationId: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminOrganizationWorkspace> {
  return normalizeAdminOrganizationWorkspace(
    await requestAdminApi<unknown>(
      `${adminOrganizationPath(organizationId)}/workspace`,
      deps,
    ),
  );
}

export async function activateAdminOrganization(
  organizationId: string,
  inputOrDeps: string | AdminRequestDependencies = {},
  deps: AdminRequestDependencies = {},
): Promise<AdminOrganization> {
  const note = typeof inputOrDeps === "string" ? inputOrDeps.trim() : "";
  const requestDeps = typeof inputOrDeps === "string" ? deps : inputOrDeps;
  if (note.length > 500) {
    throw adminFormError("Activation note must be 500 characters or fewer.");
  }
  return normalizeAdminOrganization(
    await requestAdminApi<unknown>(
      `${adminOrganizationPath(organizationId)}/activate`,
      {
        ...requestDeps,
        method: "POST",
        ...(note.length > 0 ? { body: { note } } : {}),
      },
    ),
  );
}

export async function suspendAdminOrganization(
  organizationId: string,
  reasonOrDeps: string | AdminRequestDependencies = "",
  deps: AdminRequestDependencies = {},
): Promise<AdminOrganization> {
  const reason = typeof reasonOrDeps === "string" ? reasonOrDeps.trim() : "";
  const requestDeps = typeof reasonOrDeps === "string" ? deps : reasonOrDeps;
  if (reason.length > 500) {
    throw adminFormError("Suspension reason must be 500 characters or fewer.");
  }
  return normalizeAdminOrganization(
    await requestAdminApi<unknown>(
      `${adminOrganizationPath(organizationId)}/suspend`,
      {
        ...requestDeps,
        method: "POST",
        ...(reason.length > 0 ? { body: { reason } } : {}),
      },
    ),
  );
}

export interface AdminOrganizationOverview {
  readonly organization: AdminOrganization;
  readonly readiness: OrganizationReadiness;
  readonly invitations: readonly OwnerInvitation[];
  readonly subscription: CurrentGymSubscription | null;
  readonly memberCount: number;
  readonly lastActivityAt: string | null;
  readonly ownerName: string | null;
}

export type AdminOverviewState =
  | { readonly kind: "loaded"; readonly overviews: readonly AdminOrganizationOverview[]; readonly page: number; readonly hasMore: boolean }
  | { readonly kind: "unauthenticated"; readonly code?: string }
  | { readonly kind: "unavailable"; readonly message: string };

export type AdminWorkspaceState =
  | {
      readonly kind: "loaded";
      readonly workspace: AdminOrganizationWorkspace;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "unauthenticated"; readonly code?: string }
  | { readonly kind: "unavailable"; readonly message: string };

type CapturedFailure = {
  readonly ok: false;
  readonly message: string;
  readonly status: number;
  readonly code?: string;
};

type Captured<T> = { readonly ok: true; readonly value: T } | CapturedFailure;

async function capture<T>(run: () => Promise<T>): Promise<Captured<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return {
      ok: false,
      message: adminApiErrorMessage(error),
      status: error instanceof AdminApiError ? error.status : 0,
      ...(error instanceof AdminApiError && error.code ? { code: error.code } : {}),
    };
  }
}

export async function loadAdminOrganizationOverviews(
  deps: AdminRequestDependencies = {},
  page = 1,
  { query, status, subscription }: { query?: string; status?: OrganizationStatus; subscription?: GymSubscriptionDirectoryFilter } = {},
): Promise<AdminOverviewState> {
  const params = new URLSearchParams({ page: String(page) });
  if (query) params.set("query", query);
  if (status) params.set("status", status);
  if (subscription) params.set("subscription", subscription);
  const response = await capture(async () => {
    const data = contractObject(await requestAdminApi<unknown>(`${ADMIN_ORGANIZATIONS_PATH}/summary?${params}`, deps), "summary");
    const actualPage = contractCount(data["page"], "page", "summary");
    if (actualPage !== page || typeof data["hasMore"] !== "boolean") contractFail("summary pagination is invalid.");
    const overviews = contractArray(data["items"], "summary.items").map((item) => {
      const row = contractObject(item, "summary row");
      const lastActivityRaw = row["lastActivityAt"];
      return {
        organization: normalizeAdminOrganization(row["organization"]),
        readiness: normalizeOrganizationReadiness(row["readiness"]),
        invitations: normalizeOwnerInvitations(row["invitations"]),
        subscription: normalizeCurrentGymSubscription(row["subscription"]),
        memberCount: row["memberCount"] === undefined ? 0 : contractCount(row["memberCount"], "memberCount", "summary row"),
        lastActivityAt: lastActivityRaw === undefined || lastActivityRaw === null ? null : contractTimestamp(row, "lastActivityAt", "summary row"),
        ownerName: row["ownerName"] === undefined ? null : contractNullableText(row, "ownerName", "summary row"),
      };
    });
    return { kind: "loaded" as const, page: actualPage, hasMore: data["hasMore"], overviews };
  });
  if (response.ok) return response.value;
  if (response.status === 401) return { kind: "unauthenticated", ...(response.code ? { code: response.code } : {}) };
  return { kind: "unavailable", message: response.message };
}

export async function loadAdminOrganizationWorkspace(
  organizationId: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminWorkspaceState> {
  const workspace = await capture(() =>
    getAdminOrganizationWorkspace(organizationId, deps),
  );

  if (!workspace.ok) {
    if (workspace.status === 401) {
      return { kind: "unauthenticated", ...(workspace.code ? { code: workspace.code } : {}) };
    }
    if (isMissingOrganizationStatus(workspace.status)) {
      return { kind: "not_found" };
    }
    return { kind: "unavailable", message: workspace.message };
  }

  return { kind: "loaded", workspace: workspace.value };
}

function isMissingOrganizationStatus(status: number): boolean {
  return status === 404 || status === 400;
}

export function describeAdminSiteState(siteCount: number): string {
  if (siteCount === 1) return "1 site";
  return `${siteCount} sites`;
}

export type AdminOwnerState =
  | { readonly kind: "owner_ready"; readonly label: string }
  | { readonly kind: "owner_multiple"; readonly label: string; readonly count: number }
  | { readonly kind: "invitation_pending"; readonly label: string; readonly targetEmail: string }
  | { readonly kind: "no_owner"; readonly label: string };

export function describeAdminOwnerState(
  readiness: OrganizationReadiness,
  invitations: readonly OwnerInvitation[],
): AdminOwnerState {
  if (readiness.activeOwnerCount === 1) {
    return { kind: "owner_ready", label: "Owner active" };
  }
  if (readiness.activeOwnerCount > 1) {
    return {
      kind: "owner_multiple",
      label: `${readiness.activeOwnerCount} active Owners`,
      count: readiness.activeOwnerCount,
    };
  }
  const pending = invitations[0];
  if (pending) {
    return {
      kind: "invitation_pending",
      label: "Invitation pending",
      targetEmail: pending.targetEmail,
    };
  }
  return { kind: "no_owner", label: "No Owner yet" };
}

export type AdminSetupState = {
  readonly ready: boolean;
  readonly label: string;
  readonly requirements: readonly string[];
};

export function describeReadinessRequirement(
  requirement: ReadinessRequirement,
  activeOwnerCount: number,
): string {
  if (requirement === "site_required") return "Add at least one site.";
  if (activeOwnerCount === 0) {
    return "Issue an Owner invitation and have the Owner accept it.";
  }
  return `Exactly one active Owner is required; ${activeOwnerCount} are present.`;
}

export function describeAdminSetupState(
  readiness: OrganizationReadiness,
): AdminSetupState {
  return {
    ready: readiness.ready,
    label: readiness.ready
      ? "Ready to activate"
      : `${readiness.missing.length} requirement${readiness.missing.length === 1 ? "" : "s"} left`,
    requirements: readiness.missing.map((requirement) =>
      describeReadinessRequirement(requirement, readiness.activeOwnerCount),
    ),
  };
}

export function adminLifecycleCommands(
  status: OrganizationStatus,
): readonly ("activate" | "suspend")[] {
  return status === "active" ? ["suspend"] : ["activate"];
}

export function canRequestAdminActivation(
  status: OrganizationStatus,
  readiness: OrganizationReadiness,
): boolean {
  return status !== "active" && readiness.ready;
}

export function formatAdminTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return `${date.toISOString().replace("T", " ").slice(0, 16)} UTC`;
}
