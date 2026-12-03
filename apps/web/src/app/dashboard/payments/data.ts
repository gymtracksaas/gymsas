import "server-only";

import { createCustomerApiRequester, requestCustomerApi, type CustomerFailure } from "@/lib/api/customer-api";

import { requestGymtrackDashboardOverview } from "@/lib/api/server-api";

import { deadlinePage } from "../deadlines/contracts";
import { staffPageResponseValidator, type StaffPage } from "../staff/contracts";
import { canViewLedger, ledgerPage, ledgerQuery, type LedgerFilters } from "./contracts";
import { cashSummary } from "./summary-contracts";

export const PAYMENTS_PATH = "/dashboard/payments";
export const LEDGER_PAGE_SIZE = 25;

const STAFF_PAGE_SIZE = 100;
const STAFF_PAGE_CAP = 10;

export function listPayments(organizationId: string, filters: LedgerFilters, offset: number) {
  const query = ledgerQuery(filters, offset, LEDGER_PAGE_SIZE);
  return requestCustomerApi({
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

export function loadDashboardOverview(
  organizationId: string,
  identityId: string,
  { showDeadlines, showCash }: { showDeadlines: boolean; showCash: boolean },
) {
  const upcoming = Promise.withResolvers<ReturnType<typeof deadlinePage> | null>();
  const expired = Promise.withResolvers<ReturnType<typeof deadlinePage> | null>();
  const summary = Promise.withResolvers<ReturnType<typeof cashSummary> | null>();

  async function read() {
    try {
      const body = await requestGymtrackDashboardOverview(organizationId, identityId);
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

export type LedgerAssistantsResult =
  | { ok: true; assistants: Array<{ authUserId: string; label: string }> }
  | { ok: false; failure: CustomerFailure };

export async function listLedgerAssistants(organizationId: string): Promise<LedgerAssistantsResult> {
  const request = createCustomerApiRequester();
  const assistants: Array<{ authUserId: string; label: string }> = [];
  let offset = 0;
  for (let page = 0; page < STAFF_PAGE_CAP; page += 1) {
    const result = await request<StaffPage>({
      path: `/staff?limit=${STAFF_PAGE_SIZE}&offset=${offset}`,
      organizationId,
      validateResponse: staffPageResponseValidator(organizationId, STAFF_PAGE_SIZE, offset),
      authorizeOrganization: (organization) => organization.role === "owner",
    });
    if (!result.ok) return { ok: false, failure: result.failure };
    for (const member of result.data.items) {
      assistants.push({
        authUserId: member.authUserId,
        label: member.displayName ?? member.contactEmail ?? member.authUserId,
      });
    }
    if (!result.data.hasMore) return { ok: true, assistants };
    offset += STAFF_PAGE_SIZE;
  }
  return { ok: true, assistants };
}

import { COLLECTOR_SEARCH_LIMIT, COLLECTOR_SEARCH_MAX_QUERY, type CollectorSearchOption, type CollectorSearchOutcome } from "./collector-search-contract";

export type LedgerCollector = { authUserId: string; label: string };

export type LedgerCollectorResult =
  | { ok: true; collector: LedgerCollector | null; assistant: LedgerCollector | null; assistants: LedgerCollector[] }
  | { ok: false; failure: CustomerFailure };

function collectorLabel(member: { displayName: string | null; contactEmail: string | null; authUserId: string }): string {
  return member.displayName?.trim() || member.contactEmail?.trim() || member.authUserId;
}

export async function resolveLedgerCollector(organizationId: string, authUserId: string): Promise<LedgerCollectorResult> {
  const request = createCustomerApiRequester();
  let offset = 0;
  for (let page = 0; page < STAFF_PAGE_CAP; page += 1) {
    const result = await request<StaffPage>({
      path: `/staff?limit=${STAFF_PAGE_SIZE}&offset=${offset}`,
      organizationId,
      validateResponse: staffPageResponseValidator(organizationId, STAFF_PAGE_SIZE, offset),
      authorizeOrganization: (organization) => organization.role === "owner",
    });
    if (!result.ok) return { ok: false, failure: result.failure };
    const found = result.data.items.find((member) => member.authUserId === authUserId);
    if (found) {
      const collector = { authUserId: found.authUserId, label: collectorLabel(found) };
      return { ok: true, collector, assistant: collector, assistants: [collector] };
    }
    if (!result.data.hasMore) {
      return { ok: true, collector: null, assistant: null, assistants: [] };
    }
    offset += STAFF_PAGE_SIZE;
  }
  return { ok: true, collector: null, assistant: null, assistants: [] };
}

export async function searchLedgerCollectors(input: unknown): Promise<CollectorSearchOutcome> {
  const narrowed = narrowCollectorSearchInput(input);
  if (!narrowed) {
    return { ok: false, message: "Check the collector search and try again." };
  }
  const { organizationId, query, offset } = narrowed;
  const result = await createCustomerApiRequester()({
    path: `/staff?limit=${COLLECTOR_SEARCH_LIMIT}&offset=${offset}`,
    organizationId,
    validateResponse: staffPageResponseValidator(organizationId, COLLECTOR_SEARCH_LIMIT, offset),
    authorizeOrganization: (organization) => organization.role === "owner",
  });
  if (!result.ok) {
    return { ok: false, message: staffFailureMessage(result.failure) };
  }
  const normalizedQuery = query.trim().toLowerCase();
  const items: CollectorSearchOption[] = result.data.items
    .filter((member) => {
      if (!normalizedQuery) return true;
      const label = collectorLabel(member).toLowerCase();
      return label.includes(normalizedQuery) || member.authUserId.toLowerCase().includes(normalizedQuery);
    })
    .map((member) => ({
      value: member.authUserId,
      label: collectorLabel(member),
      detail: member.status === "deactivated" ? "Deactivated collector" : "Active collector",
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

export const getLedgerCollector = resolveLedgerCollector;
export const lookupLedgerCollector = resolveLedgerCollector;
export const getLedgerAssistant = resolveLedgerCollector;
export const lookupLedgerAssistant = resolveLedgerCollector;
export const fetchLedgerCollector = resolveLedgerCollector;
export const searchLedgerAssistants = searchLedgerCollectors;
export const listLedgerCollectors = resolveLedgerCollector;
