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
