import { expect, type Page, type Request, type TestInfo } from "@playwright/test";

import type { LocalAuthServer } from "./local-auth-server.ts";
import { LOCAL_API_URL, LOCAL_WEB_URL, SERVER_TIMINGS_ENABLED, observeServerTimings } from "./local-harness.ts";

type Layer = "auth" | "next" | "api";
type RequestEvent = { layer: Layer; phase: "start" | "end" | "abort"; label: string; status?: number; at: number };
type SqlRecord = { label: string; statements: number; aborted: boolean };
type Mark = { events: number; sql: number; at: number };
type Metrics = Record<string, number>;

export type BudgetStage = "baseline" | "target";
export type Budget = {
  metric: string;
  baseline: number | null;
  target: number | null;
  minimum?: number;
  enforce?: BudgetStage;
  advisory?: true;
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const LOGIN_QUIET_MS = 5_000;

function normalizedPath(path: string): string {
  return path.split("?", 1)[0]!.replace(UUID, ":id");
}

function routeLabel(method: string, path: string): string {
  return `${method} ${normalizedPath(path)}`;
}

function authLabel(method: string, path: string): string {
  const [pathname, query] = path.split("?", 2);
  return `${method} ${pathname!.replace(UUID, ":id")}${query ? `?${query}` : ""}`;
}

function browserTarget(request: Request): { layer: Layer; label: string } | undefined {
  if (request.method() === "OPTIONS") return undefined;
  const url = new URL(request.url());
  if (url.origin === LOCAL_API_URL) return { layer: "api", label: routeLabel(request.method(), url.pathname) };
  if (url.origin !== LOCAL_WEB_URL || url.pathname.startsWith("/_next/")) return undefined;
  const headers = request.headers();
  const type = request.resourceType();
  const kind = headers["next-action"] ? "action"
    : headers["next-router-prefetch"] || headers["next-router-segment-prefetch"] || headers.purpose === "prefetch" ? "prefetch"
    : headers.rsc ? "rsc"
    : type === "document" ? "document"
    : type === "fetch" || type === "xhr" ? "fetch"
    : undefined;
  return kind ? { layer: "next", label: `${kind} ${normalizedPath(url.pathname)}` } : undefined;
}

export class RequestRecorder {
  private readonly events: RequestEvent[] = [];
  private readonly sql: SqlRecord[] = [];
  private readonly open = new Map<string, number>();
  private apiTerminal = 0;
  private sqlComplete = true;
  private lastEventAt = performance.now();

  readonly apiStarted = ({ method, path }: { method: string; path: string }): void => {
    this.record("api", "start", routeLabel(method, path));
  };

  readonly apiFinished = ({ method, path, status }: { method: string; path: string; status: number }): void => {
    this.record("api", "end", routeLabel(method, path), status);
  };

  readonly apiAborted = ({ method, path }: { method: string; path: string }): void => {
    this.record("api", "abort", routeLabel(method, path));
  };

  observe(page: Page, auth: LocalAuthServer): () => void {
    const targets = new Map<Request, { layer: Layer; label: string; status?: number }>();
    const started = (request: Request) => {
      const target = browserTarget(request);
      if (!target) return;
      targets.set(request, target);
      this.record(target.layer, "start", target.label);
    };
    const responded = (response: { request: () => Request; status: () => number }) => {
      const target = targets.get(response.request());
      if (target) target.status = response.status();
    };
    const finished = (request: Request) => {
      const target = targets.get(request);
      if (!target) return;
      targets.delete(request);
      this.record(target.layer, "end", target.label, target.status);
    };
    const failed = (request: Request) => {
      const target = targets.get(request);
      if (!target) return;
      targets.delete(request);
      this.record(target.layer, "abort", target.label);
    };
    page.on("request", started);
    page.on("response", responded);
    page.on("requestfinished", finished);
    page.on("requestfailed", failed);
    const stopAuth = auth.observe(({ method, path }) => this.record("auth", "start", authLabel(method, path)));
    const stopSql = observeServerTimings((record) => {
      if (record.event !== "http.server.request.completed") return;
      const statements = Number(record.db_statements);
      this.sql.push({
        label: routeLabel(String(record.method ?? ""), String(record.route ?? "")),
        statements: Number.isFinite(statements) ? statements : 0,
        aborted: record.status_class === "aborted",
      });
    });
    return () => {
      page.off("request", started);
      page.off("response", responded);
      page.off("requestfinished", finished);
      page.off("requestfailed", failed);
      stopAuth();
      stopSql();
      targets.clear();
    };
  }

  mark(): Mark {
    return { events: this.events.length, sql: this.sql.length, at: performance.now() };
  }

  elapsed(mark: Mark): number {
    return Math.round(performance.now() - mark.at);
  }

  sinceFirst(mark: Mark, layer: Layer, label: string): number | undefined {
    const event = this.events.slice(mark.events).find(item => item.layer === layer && item.label === label);
    return event ? Math.round(performance.now() - event.at) : undefined;
  }

  async settle(quietMs = 1_200): Promise<void> {
    const startedAt = performance.now();
    await expect.poll(
      () => this.inFlight() === 0 && performance.now() - Math.max(this.lastEventAt, startedAt) >= quietMs,
      { message: "browser, Next.js and API requests settle", intervals: [250], timeout: 30_000 + quietMs },
    ).toBe(true);
    if (!SERVER_TIMINGS_ENABLED) return;
    try {
      await expect.poll(() => this.sql.length >= this.apiTerminal, { intervals: [250], timeout: 10_000 }).toBe(true);
    } catch {
      this.sqlComplete = false;
    }
  }

  settleLogin(): Promise<void> {
    return this.settle(LOGIN_QUIET_MS);
  }

  metrics(mark: Mark, extra: Metrics = {}): Metrics {
    const metrics: Metrics = {
      "api.total": 0, "api.aborted": 0, "api.failed": 0,
      "next.total": 0, "next.aborted": 0, "next.failed": 0,
      "auth.total": 0,
    };
    const add = (key: string) => {
      metrics[key] = (metrics[key] ?? 0) + 1;
    };
    for (const event of this.events.slice(mark.events)) {
      if (event.phase === "start") {
        add(`${event.layer}.total`);
        add(`${event.layer} ${event.label}`);
        if (event.layer === "next") add(`next.${event.label.split(" ", 1)[0]}`);
      } else if (event.phase === "abort") {
        add(`${event.layer}.aborted`);
      } else if ((event.status ?? 0) >= 400) {
        add(`${event.layer}.failed`);
      }
    }
    if (SERVER_TIMINGS_ENABLED && this.sqlComplete) {
      metrics["sql.statements"] = 0;
      for (const record of this.sql.slice(mark.sql)) {
        metrics["sql.statements"] += record.statements;
        metrics[`sql ${record.label}`] = (metrics[`sql ${record.label}`] ?? 0) + record.statements;
        if (record.aborted) add("sql.abortedRequests");
      }
    }
    return { ...metrics, ...extra };
  }

  requests(mark: Mark): { layer: Layer; phase: string; label: string; status?: number; atMs: number }[] {
    return this.events.slice(mark.events).map(({ layer, phase, label, status, at }) => ({
      layer, phase, label, ...(status === undefined ? {} : { status }), atMs: Math.round(at - mark.at),
    }));
  }

  private inFlight(): number {
    let open = 0;
    for (const count of this.open.values()) open += count;
    return open;
  }

  private record(layer: Layer, phase: RequestEvent["phase"], label: string, status?: number): void {
    const key = `${layer} ${label}`;
    if (layer !== "auth") {
      const open = this.open.get(key) ?? 0;
      if (phase === "start") this.open.set(key, open + 1);
      else if (open === 0) return;
      else this.open.set(key, open - 1);
      if (layer === "api" && phase !== "start") this.apiTerminal += 1;
    }
    const at = performance.now();
    this.events.push({ layer, phase, label, ...(status === undefined ? {} : { status }), at });
    this.lastEventAt = at;
  }
}

export const REQUEST_BUDGETS = {
  "login.owner": [
    { metric: "api.total", baseline: 1, target: 1 },
    { metric: "api GET /v1/me/context", baseline: 0, target: 0 },
    { metric: "api GET /dashboard-overview", baseline: 1, target: 1, minimum: 1 },
    { metric: "api GET /announcements/count", baseline: 0, target: 0 },
    { metric: "api.aborted", baseline: 0, target: 0 },
    { metric: "api.failed", baseline: 0, target: 0 },
    { metric: "auth POST /auth/v1/token?grant_type=password", baseline: 1, target: 1, minimum: 1 },
    { metric: "next.document", baseline: 1, target: 1 },
    { metric: "next.action", baseline: 0, target: 0 },
    { metric: "url.organizationMissing", baseline: 0, target: 0 },
    { metric: "auth.total", baseline: null, target: null },
    { metric: "sql.statements", baseline: null, target: 7 },
    { metric: "ms.authToShell", baseline: null, target: 500, advisory: true },
    { metric: "ms.clickToShell", baseline: null, target: null, advisory: true },
    { metric: "ms.clickToWidgets", baseline: null, target: null, advisory: true },
  ],
  "login.failure": [
    { metric: "api.total", baseline: 0, target: 0 },
    { metric: "next.document", baseline: 0, target: 0 },
    { metric: "next.action", baseline: 0, target: 0 },
    { metric: "auth POST /auth/v1/token?grant_type=password", baseline: 1, target: 1, minimum: 1 },
  ],
  "idle.visible": [
    { metric: "api.total", baseline: 1, target: 0 },
    { metric: "api GET /announcements/count", baseline: 1, target: 0 },
    { metric: "api GET /v1/me/context", baseline: 0, target: 0 },
    { metric: "api GET /dashboard-overview", baseline: 0, target: 0 },
    { metric: "next.document", baseline: 0, target: 0 },
    { metric: "next.action", baseline: null, target: null },
    { metric: "auth.total", baseline: null, target: null },
    { metric: "sql.statements", baseline: null, target: 0 },
  ],
  "return.short": [
    { metric: "api.total", baseline: 1, target: 0 },
    { metric: "next.document", baseline: 0, target: 0 },
    { metric: "auth.total", baseline: null, target: null },
  ],
  "return.long": [
    { metric: "api.total", baseline: 2, target: 1 },
    { metric: "api GET /access-check", baseline: 1, target: 1, minimum: 1 },
    { metric: "api GET /v1/me/context", baseline: 0, target: 0 },
    { metric: "api GET /dashboard-overview", baseline: 0, target: 0 },
    { metric: "api GET /announcements/count", baseline: 1, target: 0 },
    { metric: "api.aborted", baseline: 0, target: 0 },
    { metric: "api.failed", baseline: 0, target: 0 },
    { metric: "next.document", baseline: 0, target: 0 },
    { metric: "url.organizationMissing", baseline: 0, target: 0 },
    { metric: "auth.total", baseline: null, target: null },
    { metric: "sql.statements", baseline: null, target: null },
  ],
  "entry.sidebar": [
    { metric: "api.total", baseline: 1, target: 1 },
    { metric: "api GET /dashboard-overview", baseline: 1, target: 1, minimum: 1 },
    { metric: "api GET /v1/me/context", baseline: 0, target: 0 },
    { metric: "api GET /announcements/count", baseline: 0, target: 0 },
    { metric: "api.aborted", baseline: 0, target: 0 },
    { metric: "next.document", baseline: 0, target: 0 },
    { metric: "url.organizationMissing", baseline: 0, target: 0 },
    { metric: "sql.statements", baseline: null, target: null },
    { metric: "ms.clickToWidgets", baseline: null, target: null, advisory: true },
  ],
  "registration.twice": [
    { metric: "api POST /members/register-and-collect", baseline: 2, target: 2, minimum: 2 },
    { metric: "api GET /membership-plans", baseline: 4, target: 1 },
    { metric: "api GET /v1/me/context", baseline: 0, target: 0 },
    { metric: "api.aborted", baseline: 0, target: 0 },
    { metric: "api.failed", baseline: 0, target: 0 },
    { metric: "api.total", baseline: null, target: null },
    { metric: "sql.statements", baseline: null, target: null },
  ],
  logout: [
    { metric: "api.total", baseline: 0, target: 0 },
    { metric: "auth.total", baseline: null, target: null },
    { metric: "next.document", baseline: null, target: null },
  ],
  "closure.journey": [
    { metric: "api.total", baseline: 10, target: 10, minimum: 10 },
    { metric: "api GET /closures", baseline: 1, target: 1, minimum: 1 },
    { metric: "api POST /closures/preview", baseline: 2, target: 2, minimum: 2 },
    { metric: "api POST /closures", baseline: 1, target: 1, minimum: 1 },
    { metric: "api GET /closures/:id", baseline: 1, target: 1, minimum: 1 },
    { metric: "api POST /closures/:id/extend", baseline: 2, target: 2, minimum: 2 },
    { metric: "api GET /message-texts", baseline: 1, target: 1, minimum: 1 },
    { metric: "api POST /membership-deadlines/:id/message-check", baseline: 1, target: 1, minimum: 1 },
    { metric: "api POST /closures/:id/undo", baseline: 1, target: 1, minimum: 1 },
    { metric: "api GET /v1/me/context", baseline: 0, target: 0 },
    { metric: "api.aborted", baseline: 0, target: 0 },
    { metric: "api.failed", baseline: 0, target: 0 },
    { metric: "next.document", baseline: 1, target: 1, minimum: 1 },
    { metric: "auth.total", baseline: null, target: null },
    { metric: "sql.statements", baseline: null, target: null },
  ],
} as const satisfies Record<string, readonly Budget[]>;

export type BudgetJourney = keyof typeof REQUEST_BUDGETS;

type BudgetResult = Budget & {
  observed: number | null;
  enforced: BudgetStage;
  ceiling: number | null;
  within: boolean;
  targetMet: boolean | null;
};

function budgetStage(value = process.env.GYMTRACK_REQUEST_BUDGETS): BudgetStage {
  if (value === undefined || value === "" || value === "baseline") return "baseline";
  if (value === "target") return "target";
  throw new Error("GYMTRACK_REQUEST_BUDGETS must be baseline or target");
}

function observedValue(metrics: Metrics, metric: string): number | null {
  if (metric in metrics) return metrics[metric]!;
  return metric.startsWith("sql.") || metric.startsWith("ms.") ? null : 0;
}

export function evaluateBudgets(metrics: Metrics, budgets: readonly Budget[], stage: BudgetStage = budgetStage()): BudgetResult[] {
  return budgets.map((budget) => {
    const observed = observedValue(metrics, budget.metric);
    const enforced = stage === "target" ? "target" : budget.enforce ?? "baseline";
    const ceiling = budget.advisory ? null : enforced === "target" ? budget.target : budget.baseline;
    const belowMinimum = budget.minimum !== undefined && (observed === null || observed < budget.minimum);
    const within = !belowMinimum && (ceiling === null || (observed !== null && observed <= ceiling));
    const targetMet = budget.target === null || observed === null ? null : observed <= budget.target;
    return { ...budget, observed, enforced, ceiling, within, targetMet };
  });
}

export function budgetViolations(results: readonly BudgetResult[]): string[] {
  return results.filter(result => !result.within).map(result =>
    `${result.metric}: observed ${result.observed ?? "not measured"}, ${result.enforced} ceiling ${result.ceiling}` +
    (result.minimum === undefined ? "" : `, minimum ${result.minimum}`));
}

export class BudgetReport {
  private readonly segments: { journey: BudgetJourney; results: BudgetResult[]; requests: ReturnType<RequestRecorder["requests"]> }[] = [];

  constructor(private readonly recorder: RequestRecorder) {}

  record(journey: BudgetJourney, mark: Mark, extra: Metrics = {}): BudgetResult[] {
    const results = evaluateBudgets(this.recorder.metrics(mark, extra), REQUEST_BUDGETS[journey]);
    this.segments.push({ journey, results, requests: this.recorder.requests(mark) });
    return results;
  }

  async attach(testInfo: TestInfo): Promise<void> {
    const conditions = {
      project: testInfo.project.name,
      stage: budgetStage(),
      sqlMeasured: SERVER_TIMINGS_ENABLED,
      networkProfile: process.env.GYMTRACK_PERF_JOURNEY === "1" ? "80 ms latency, 10/2 Mbps" : "loopback",
      commit: process.env.GYMTRACK_E2E_COMMIT ?? process.env.GITHUB_SHA ?? null,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      reportedAt: new Date().toISOString(),
    };
    const missedTargets = this.segments.flatMap(({ journey, results }) => results
      .filter(result => result.targetMet === false)
      .map(result => `${journey} ${result.metric}: observed ${result.observed}, target ${result.target}`));
    await testInfo.attach("request-budgets.json", {
      body: JSON.stringify({ conditions, missedTargets, segments: this.segments }, null, 2),
      contentType: "application/json",
    });
  }

  assertWithinBudgets(): void {
    for (const { journey, results } of this.segments) {
      expect(budgetViolations(results), `${journey} stays inside its ${budgetStage()} request budget`).toEqual([]);
    }
  }
}
