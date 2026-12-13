import "server-only";

import { createCustomerApiRequester, type CustomerFailure } from "@/lib/api/customer-api";

import { requestGymtrackDashboardOverview } from "@/lib/api/server-api";

import { deadlinePage } from "../deadlines/contracts";
import { staffPageResponseValidator, type StaffPage } from "../staff/contracts";
import { canViewLedger, ledgerPage, ledgerQuery, type LedgerFilters } from "./contracts";
import { COLLECTOR_SEARCH_LIMIT, COLLECTOR_SEARCH_MAX_QUERY, type CollectorSearchOption, type CollectorSearchOutcome } from "./collector-search-contract";
import { cashSummary } from "./summary-contracts";

export const PAYMENTS_PATH = "/dashboard/payments";
export const LEDGER_PAGE_SIZE = 25;

export function listPayments(
  organizationId: string,
  filters: LedgerFilters,
  offset: number,
  request = createCustomerApiRequester(),
) {
  const query = ledgerQuery(filters, offset, LEDGER_PAGE_SIZE);
  return request({
    path: `/payments?${query.toString()}`,
    organizationId,
    validateResponse: ledgerPage,
    authorizeOrganization: canViewLedger,
  });
}

function parseSection<T>(value: unknown, parse: (value: unknown) => T): T | null {
  if (value == null) return null;
  try {
    return parse(value);
  } catch {
    return null;
  }
}

export type DashboardOverviewSections = { showDeadlines: boolean; showCash: boolean };

export function loadDashboardOverview(
  organizationId: string,
  identityId: string | Promise<string | null>,
  sections: DashboardOverviewSections | Promise<DashboardOverviewSections | null>,
) {
  const upcoming = Promise.withResolvers<ReturnType<typeof deadlinePage> | null>();
  const expired = Promise.withResolvers<ReturnType<typeof deadlinePage> | null>();
  const summary = Promise.withResolvers<ReturnType<typeof cashSummary> | null>();
  const controller = new AbortController();

  async function read() {
    const opening = requestGymtrackDashboardOverview(organizationId, identityId, controller.signal).catch(() => null);
    try {
      const wanted = await sections;
      if (!wanted || (!wanted.showDeadlines && !wanted.showCash)) {
        controller.abort();
        await (await opening)?.cancel();
        return;
      }
      const { showDeadlines, showCash } = wanted;
      const body = await opening;
      if (!body) return;
      const reader = body.pipeThrough(new TextDecoderStream()).getReader();
      try {
        let pending = "";
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          const lines = (pending + chunk.value).split("\n");
          pending = lines.pop() ?? "";
          for (const line of lines) {
            const section = parseSection(line, (value) => JSON.parse(String(value)) as unknown);
            if (!section || typeof section !== "object" || Array.isArray(section)) continue;
            const data = section as Record<string, unknown>;
            if (showDeadlines && "upcoming" in data) upcoming.resolve(parseSection(data.upcoming, deadlinePage));
            if (showDeadlines && "expired" in data) expired.resolve(parseSection(data.expired, deadlinePage));
            if (showCash && "summary" in data) summary.resolve(parseSection(data.summary, cashSummary));
          }
        }
      } finally {
        reader.releaseLock();
      }
    } catch {
      return;
    } finally {
      upcoming.resolve(null);
      expired.resolve(null);
      summary.resolve(null);
    }
  }

  void read();
  return { upcoming: upcoming.promise, expired: expired.promise, summary: summary.promise };
}

export type LedgerCollector = { authUserId: string; label: string };

export type LedgerCollectorResult =
  | { ok: true; collector: LedgerCollector | null }
  | { ok: false; failure: CustomerFailure };

function collectorLabel(member: { displayName: string | null; role: "owner" | "manager" | null }): string {
  return member.displayName?.trim() || (member.role === "owner" ? "Owner" : "Assistant");
}

export async function resolveLedgerCollector(
  organizationId: string,
  authUserId: string,
  request = createCustomerApiRequester(),
): Promise<LedgerCollectorResult> {
  const result = await request<StaffPage>({
    path: `/staff?limit=1&offset=0&authUserId=${encodeURIComponent(authUserId)}`,
    organizationId,
    validateResponse: staffPageResponseValidator(organizationId, 1, 0),
    authorizeOrganization: (organization) => organization.role === "owner",
  });
  if (!result.ok) return { ok: false, failure: result.failure };
  const found = result.data.items.find((member) => member.authUserId.toLowerCase() === authUserId.toLowerCase());
  if (!found) return { ok: true, collector: null };
  return { ok: true, collector: { authUserId: found.authUserId, label: collectorLabel(found) } };
}

export async function searchLedgerCollectors(input: unknown, signal?: AbortSignal): Promise<CollectorSearchOutcome> {
  const narrowed = narrowCollectorSearchInput(input);
  if (!narrowed) {
    return { ok: false, message: "Vérifiez votre recherche et réessayez." };
  }
  const { organizationId, query, offset } = narrowed;
  const params = new URLSearchParams({ limit: String(COLLECTOR_SEARCH_LIMIT), offset: String(offset) });
  if (query) params.set("q", query);
  const result = await createCustomerApiRequester()({
    path: `/staff?${params}`,
    organizationId,
    signal,
    validateResponse: staffPageResponseValidator(organizationId, COLLECTOR_SEARCH_LIMIT, offset),
    authorizeOrganization: (organization) => organization.role === "owner",
  });
  if (!result.ok) {
    return { ok: false, message: staffFailureMessage(result.failure) };
  }
  const items: CollectorSearchOption[] = result.data.items.map((member) => ({
    value: member.authUserId,
    label: collectorLabel(member),
    detail: `${member.status === "deactivated" ? "Compte désactivé" : "Compte actif"}${member.displayName?.trim() ? "" : ` · ${member.authUserId}`}`,
  }));
  return { ok: true, items, hasMore: result.data.hasMore };
}

function narrowCollectorSearchInput(input: unknown): { organizationId: string; query: string; offset: number } | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  const organizationId = typeof record.organizationId === "string" ? record.organizationId.toLowerCase() : "";
  const query = typeof record.query === "string" ? record.query : "";
  const offset = record.offset;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!UUID.test(organizationId) || query.trim().length > COLLECTOR_SEARCH_MAX_QUERY ||
      typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000) {
    return null;
  }
  return { organizationId, query: query.trim(), offset };
}

function staffFailureMessage(failure: CustomerFailure): string {
  switch (failure) {
    case "unauthenticated": return "Your session has ended. Sign in again.";
    case "forbidden": return "Only the gym Owner can manage staff.";
    case "validation": return "Check the staff details and try again.";
    case "not-found": return "This staff member is unavailable in the selected organization.";
    case "organization-inactive": return "This organization is read-only while it is inactive.";
    case "conflict": return "This change conflicts with the current staff record.";
    case "uncertain-mutation": return "We could not confirm whether the staff change was saved. Reload before trying again.";
    case "contract-error": return "The service returned an unexpected staff response.";
    case "unavailable": return "Staff administration is temporarily unavailable. Try again shortly.";
  }
}
