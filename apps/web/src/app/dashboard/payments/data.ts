import "server-only";

import { channel } from "node:diagnostics_channel";

import { createCustomerApiRequester, type CustomerFailure } from "@/lib/api/customer-api";

import { requestGymtrackDashboardOverview, requestGymtrackPaymentLedger, webRequestId, type DashboardOverviewOpening } from "@/lib/api/server-api";
import { normalizeSelectedWorkspace, type SelectedWorkspace } from "@/lib/api/me-context";

import { deadlinePage } from "../deadlines/contracts";
import { parseSetupChecklist, type SetupChecklistState } from "../_lib/setup-checklist";
import { validUuid } from "../members/contracts";
import { staffPageResponseValidator, type StaffPage } from "../staff/contracts";
import { canViewLedger, collectorLabel, ledgerPage, ledgerQuery, type LedgerCollector, type LedgerFilters } from "./contracts";
import { COLLECTOR_SEARCH_LIMIT, COLLECTOR_SEARCH_MAX_QUERY, type CollectorSearchOption, type CollectorSearchOutcome } from "./collector-search-contract";
import { ownerSubscription, type OwnerSubscription } from "../subscription/contracts";
import { cashSummary } from "./summary-contracts";
import { readLedgerFrames } from "./ledger-stream";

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

type LedgerFailure = { ok: false; failure: CustomerFailure };
type LedgerWorkspace = { ok: true; data: SelectedWorkspace } | LedgerFailure;
export type LedgerRowsResult = { ok: true; data: ReturnType<typeof ledgerPage> } | LedgerFailure;

export function openPaymentLedger(organizationId: string, filters: LedgerFilters, offset: number) {
  const workspace = Promise.withResolvers<LedgerWorkspace>();
  const ledger = (async (): Promise<LedgerRowsResult> => {
    try {
      const opened = await requestGymtrackPaymentLedger(organizationId, ledgerQuery(filters, offset, LEDGER_PAGE_SIZE));
      if (opened.outcome !== "stream") {
        const denied = { ok: false, failure: opened.outcome } as const;
        workspace.resolve(denied);
        return denied;
      }

      const data = await readLedgerFrames(opened.body, (value) => {
        const selected = normalizeSelectedWorkspace(value, opened.user, organizationId);
        if (!selected || !canViewLedger(selected.organization) || selected.organization.role !== "owner") return false;
        workspace.resolve({ ok: true, data: selected });
        return true;
      }, (value) => {
        const page = ledgerPage(value);
        if (filters.recordedByAuthUserId && page.selectedCollector === undefined)
          throw new Error("Missing selected ledger collector");
        return page;
      });
      return { ok: true, data };
    } catch {
      return { ok: false, failure: "unavailable" };
    } finally {
      workspace.resolve({ ok: false, failure: "unavailable" });
    }
  })();
  return { workspace: workspace.promise, ledger };
}

function parseSection<T>(value: unknown, parse: (value: unknown) => T): T | null {
  if (value == null) return null;
  try {
    return parse(value);
  } catch {
    return null;
  }
}

export type ScheduleToday = {id:string;siteName:string;staffName:string;day:string;start:string;end:string;needsReplacement?:boolean};
function parseScheduleToday(value:unknown): ScheduleToday[] {
 if(!Array.isArray(value)) throw new Error("Invalid schedule");
 return value.map(row=>{
   if(!row||typeof row!=="object"||!["id","siteName","staffName","day","start","end"].every(key=>typeof row[key]==="string"))throw new Error("Invalid schedule");
   const {id,siteName,staffName,day,start,end,needsReplacement}=row;
   return {id,siteName,staffName,day,start,end,...(needsReplacement===true?{needsReplacement:true}:{})};
 });
}

export type DashboardOverviewSections = { showDeadlines: boolean; showCash: boolean; showOverdue: boolean; showSubscription?: boolean; showSetupChecklist?: boolean; showSchedule?: boolean };

type OverviewSection = "staffSchedule" | "setupChecklist" | "subscription" | "upcoming" | "expired" | "overdue" | "summary";

const dashboardSections = channel("gymtrack.web.dashboard");

export type DashboardEntryRoute = "start" | "admin" | "choose" | "no-access";

export const DASHBOARD_ENTRY_PATHS: Readonly<Record<DashboardEntryRoute, string>> = {
  start: "/start",
  admin: "/admin",
  choose: "/select-organization",
  "no-access": "/no-access",
};

export type DashboardWorkspaceResult =
  | { ok: true; data: SelectedWorkspace }
  | { ok: false; failure: "unauthenticated" | "forbidden" | "unsupported" | "unavailable" }
  | { ok: false; failure: "route"; route: DashboardEntryRoute };

function dashboardEntryRoute(value: unknown): DashboardEntryRoute | null {
  return typeof value === "string" && Object.hasOwn(DASHBOARD_ENTRY_PATHS, value) ? value as DashboardEntryRoute : null;
}

function entryWorkspaceOrganization(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const organization: unknown = (payload as { organization?: unknown }).organization;
  if (!organization || typeof organization !== "object") return null;
  const id: unknown = (organization as { id?: unknown }).id;
  return typeof id === "string" && validUuid(id) ? id.toLowerCase() : null;
}

function entryWorkspace(payload: unknown, user: Parameters<typeof normalizeSelectedWorkspace>[1], organizationId: string | null) {
  const expected = organizationId ?? entryWorkspaceOrganization(payload);
  const selected = expected ? normalizeSelectedWorkspace(payload, user, expected) : null;
  if (!selected) return null;
  if (organizationId === null && (selected.organizationCount !== 1 || selected.platformAdmin)) return null;
  return selected;
}

export function loadDashboardOverview(
  organizationId: string | null,
  identityId: string | Promise<string | null> | null,
  sections: DashboardOverviewSections | Promise<DashboardOverviewSections | null>,
) {
  const upcoming = Promise.withResolvers<ReturnType<typeof deadlinePage> | null>();
  const expired = Promise.withResolvers<ReturnType<typeof deadlinePage> | null>();
  const summary = Promise.withResolvers<ReturnType<typeof cashSummary> | null>();
  const overdue = Promise.withResolvers<ReturnType<typeof deadlinePage> | null>();
  const subscription = Promise.withResolvers<OwnerSubscription | null>();
  const setupChecklist = Promise.withResolvers<SetupChecklistState | null>();
  const staffSchedule = Promise.withResolvers<ScheduleToday[] | null>();
  const workspace = Promise.withResolvers<DashboardWorkspaceResult>();
  const controller = new AbortController();
  const started = performance.now();
  const requestId = dashboardSections.hasSubscribers ? webRequestId() : Promise.resolve(undefined);
  const unsettled = new Set<OverviewSection>();
  let wanted: DashboardOverviewSections | null | undefined;
  const decided = Promise.resolve(sections).then((value) => {
    wanted = value;
    if (value?.showSchedule) unsettled.add("staffSchedule");
    if (value?.showSetupChecklist) unsettled.add("setupChecklist");
    if (value?.showDeadlines) unsettled.add("upcoming").add("expired");
    if (value?.showCash) unsettled.add("summary");
    if (value?.showOverdue) unsettled.add("overdue");
    if (value?.showSubscription) unsettled.add("subscription");
    if (!value || (!value.showDeadlines && !value.showCash && !value.showOverdue && !value.showSubscription && !value.showSetupChecklist && !value.showSchedule)) controller.abort();
    return value;
  }, () => {
    wanted = null;
    controller.abort();
    return null;
  });

  function report(section: OverviewSection, outcome: "ok" | "degraded" | "invalid" | "missing") {
    if (!unsettled.delete(section) || !dashboardSections.hasSubscribers) return;
    const durationMs = performance.now() - started;
    void requestId.then((id) => dashboardSections.publish({ requestId: id, section, outcome, durationMs }));
  }

  function settle<T>(section: OverviewSection, target: PromiseWithResolvers<T | null>, raw: unknown, parse: (value: unknown) => T) {
    const value = parseSection(raw, parse);
    report(section, raw == null ? "degraded" : value === null ? "invalid" : "ok");
    target.resolve(value);
  }

  async function read() {
    const opening = requestGymtrackDashboardOverview(organizationId, identityId, controller.signal)
      .catch((): DashboardOverviewOpening => ({ outcome: "failed" }));
    try {
      const opened = await opening;
      if (opened.outcome === "refused") {
        workspace.resolve({ ok: false, failure: opened.reason ?? "forbidden" });
        await decided;
        unsettled.clear();
        return;
      }
      if (opened.outcome !== "stream") return;
      if (controller.signal.aborted) {
        await opened.body.cancel();
        return;
      }
      const reader = opened.body.pipeThrough(new TextDecoderStream()).getReader();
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
            if (organizationId === null && "route" in data) {
              const route = dashboardEntryRoute(data.route);
              workspace.resolve(route ? { ok: false, failure: "route", route } : { ok: false, failure: "unsupported" });
              return;
            }
            if ("workspace" in data) {
              const selected = entryWorkspace(data.workspace, opened.user, organizationId);
              workspace.resolve(selected ? { ok: true, data: selected } : { ok: false, failure: "unsupported" });
              continue;
            }
            workspace.resolve({ ok: false, failure: "unsupported" });
            const current = wanted === undefined ? await decided : wanted;
            if (!current) return;
            if (current.showSchedule && "staffSchedule" in data) settle("staffSchedule", staffSchedule, data.staffSchedule, parseScheduleToday);
            if (current.showSetupChecklist && "setupChecklist" in data) settle("setupChecklist", setupChecklist, data.setupChecklist, parseSetupChecklist);
            if (current.showSubscription && "subscription" in data) settle("subscription", subscription, data.subscription, ownerSubscription);
            if (current.showDeadlines && "upcoming" in data) settle("upcoming", upcoming, data.upcoming, deadlinePage);
            if (current.showDeadlines && "expired" in data) settle("expired", expired, data.expired, deadlinePage);
            if (current.showCash && "summary" in data) settle("summary", summary, data.summary, cashSummary);
            if (current.showOverdue && "overdue" in data) settle("overdue", overdue, data.overdue, deadlinePage);
          }
        }
      } finally {
        reader.releaseLock();
      }
    } catch {
      return;
    } finally {
      workspace.resolve({ ok: false, failure: "unavailable" });
      await decided;
      for (const section of [...unsettled]) report(section, "missing");
      staffSchedule.resolve(null);
      setupChecklist.resolve(null);
      upcoming.resolve(null);
      expired.resolve(null);
      summary.resolve(null);
      overdue.resolve(null);
      subscription.resolve(null);
    }
  }

  void read();
  return {
    setupChecklist: setupChecklist.promise,
    staffSchedule: staffSchedule.promise,
    subscription: subscription.promise,
    upcoming: upcoming.promise,
    expired: expired.promise,
    overdue: overdue.promise,
    summary: summary.promise,
    workspace: workspace.promise,
  };
}

export type LedgerCollectorResult =
  | { ok: true; collector: LedgerCollector | null }
  | { ok: false; failure: CustomerFailure };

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
  const result = await createCustomerApiRequester().lookup({
    path: `/staff?${params}`,
    organizationId,
    signal,
    validateResponse: staffPageResponseValidator(organizationId, COLLECTOR_SEARCH_LIMIT, offset),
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
    case "unauthenticated": return "Votre session est terminée. Reconnectez-vous.";
    case "forbidden": return "Seul un propriétaire peut gérer l’équipe.";
    case "validation": return "Vérifiez les informations de la personne et réessayez.";
    case "not-found": return "Cette personne n’est pas disponible dans la salle choisie.";
    case "organization-inactive": return "Cette salle est en lecture seule tant qu’elle n’est pas active.";
    case "conflict": return "Cette modification ne correspond plus à la fiche actuelle de la personne.";
    case "uncertain-mutation": return "Nous n’avons pas pu confirmer l’enregistrement de la modification. Rechargez la page avant de réessayer.";
    case "contract-error": return "Le service a renvoyé une réponse inattendue pour l’équipe.";
    case "unavailable": return "La gestion de l’équipe est temporairement indisponible. Réessayez dans un instant.";
  }
}
