export type DashboardHistoryScope = {
  sessionRevision?: string | null;
  organizationId?: string | null;
};

export type DashboardHistoryRoute = DashboardHistoryScope & {
  pathname: string;
  search?: string;
};

const MAX_REFRESHED_ROUTES = 64;
const SENSITIVE_QUERY_KEY = /(?:^|[_-])(q|query|search|email|phone|name|pin|pass|secret|token|code)(?:$|[_-])/i;

let activeSessionRevision: string | null | undefined;
let clock = 0;
const changedByOrganization = new Map<string, number>();
const refreshedAt = new Map<string, number>();

function tick() {
  clock += 1;
  return clock;
}

function normalizeOrganization(organizationId?: string | null) {
  const trimmed = organizationId?.trim().toLowerCase();
  return trimmed ? trimmed : "*";
}

function hashValue(value: string) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `h:${(hash >>> 0).toString(16)}`;
}

function syncSession(sessionRevision: string | null | undefined) {
  if (sessionRevision === undefined) return;
  if (activeSessionRevision !== undefined && activeSessionRevision !== sessionRevision) {
    changedByOrganization.clear();
    refreshedAt.clear();
  }
  activeSessionRevision = sessionRevision;
}

export function dashboardHistoryRouteKey({
  pathname,
  search = "",
  organizationId = null,
  sessionRevision = null,
}: DashboardHistoryRoute): { key: string; organization: string } {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const urlOrganization = params.get("organization");
  const organization = normalizeOrganization(urlOrganization ?? organizationId);
  const normalizedEntries: [string, string][] = [];
  for (const [rawKey, rawValue] of params.entries()) {
    const key = rawKey.trim().toLowerCase();
    if (!key || key === "organization") continue;
    const value = SENSITIVE_QUERY_KEY.test(key) ? hashValue(rawValue) : rawValue;
    normalizedEntries.push([key, value]);
  }
  normalizedEntries.sort(([aKey, aVal], [bKey, bVal]) =>
    aKey < bKey ? -1 : aKey > bKey ? 1 : aVal < bVal ? -1 : aVal > bVal ? 1 : 0,
  );
  return {
    organization,
    key: JSON.stringify([sessionRevision ?? "", organization, pathname, normalizedEntries]),
  };
}

export function markDashboardDataChanged(scope?: DashboardHistoryScope) {
  syncSession(scope?.sessionRevision);
  const organization = normalizeOrganization(scope?.organizationId);
  changedByOrganization.set(organization, tick());
}

export function claimDashboardHistoryRefresh(route: DashboardHistoryRoute): boolean {
  if (route.sessionRevision !== undefined && activeSessionRevision !== undefined && activeSessionRevision !== route.sessionRevision) {
    syncSession(route.sessionRevision);
    return false;
  }
  const { key, organization } = dashboardHistoryRouteKey(route);
  const orgChangedAt = changedByOrganization.get(organization) ?? 0;
  const globalChangedAt = changedByOrganization.get("*") ?? 0;
  const latestChange = Math.max(orgChangedAt, globalChangedAt);
  if (latestChange === 0 || (refreshedAt.get(key) ?? 0) > latestChange) return false;
  refreshedAt.delete(key);
  refreshedAt.set(key, tick());
  while (refreshedAt.size > MAX_REFRESHED_ROUTES) {
    const oldest = refreshedAt.keys().next();
    if (oldest.done) break;
    refreshedAt.delete(oldest.value);
  }
  return true;
}

export function resetDashboardDataChanges() {
  activeSessionRevision = undefined;
  changedByOrganization.clear();
  refreshedAt.clear();
}
