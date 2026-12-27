import { currentSessionRevision } from "./session-revision.ts";

export const SESSION_EXPIRY_KEY = "gymtrack-session-expiry";
export const SESSION_ACTIVITY_PATH = "/api/session/activity";

const MINUTE = 60_000;
const IDLE_LIMIT_MS = 60 * MINUTE;
const ABSOLUTE_LIMIT_MS = 8 * 60 * MINUTE;
const WARNING_MS = 2 * MINUTE;
const RENEW_AFTER_MS = 5 * MINUTE + 15_000;
const LOCAL_CHECK_MS = 30_000;
const RETRY_AFTER_MS = 30_000;
const CHECK_GAP_MS = 5_000;
const CHECK_RETRIES_MS = [5_000, 15_000, 30_000];
const REQUEST_TIMEOUT_MS = 10_000;
const CLOCK_TOLERANCE_MS = MINUTE;

export interface SessionDeadlines {
  revision: string;
  idleAt: number;
  absoluteAt: number;
  confirmed: boolean;
}

export type SessionPhase =
  | { kind: "checking" }
  | { kind: "unavailable" }
  | { kind: "active" }
  | { kind: "warning"; cause: "idle" | "absolute"; endsAt: number }
  | { kind: "refused" }
  | { kind: "expired" };

export type RenewalOutcome = "renewed" | "failed" | "ended";

const ACTIVE: SessionPhase = { kind: "active" };

function currentRevision(): string {
  return currentSessionRevision() ?? "";
}

function freshDeadlines(revision: string, now: number, confirmed: boolean): SessionDeadlines {
  return { revision, idleAt: now + IDLE_LIMIT_MS, absoluteAt: now + ABSOLUTE_LIMIT_MS, confirmed };
}

function withinLimits({ idleAt, absoluteAt }: Pick<SessionDeadlines, "idleAt" | "absoluteAt">, now: number): boolean {
  return idleAt <= now + IDLE_LIMIT_MS + CLOCK_TOLERANCE_MS && absoluteAt <= now + ABSOLUTE_LIMIT_MS + CLOCK_TOLERANCE_MS;
}

export function parseSessionDeadlines(raw: string | null, revision: string, now: number): SessionDeadlines | null {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? "null");
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || !("revision" in value) || !("idleAt" in value) || !("absoluteAt" in value)) return null;
  const { idleAt, absoluteAt } = value;
  if (value.revision !== revision || typeof idleAt !== "number" || typeof absoluteAt !== "number") return null;
  if (!Number.isFinite(idleAt) || !Number.isFinite(absoluteAt)) return null;
  if (!withinLimits({ idleAt, absoluteAt }, now)) return null;
  return { revision, idleAt, absoluteAt, confirmed: true };
}

export function sessionPhase({ idleAt, absoluteAt }: SessionDeadlines, now: number): SessionPhase {
  const endsAt = Math.min(idleAt, absoluteAt);
  if (now >= endsAt) return { kind: "expired" };
  if (now < endsAt - WARNING_MS) return ACTIVE;
  return { kind: "warning", cause: absoluteAt <= idleAt ? "absolute" : "idle", endsAt };
}

export function latestDeadlines(tracked: SessionDeadlines, stored: SessionDeadlines, now: number): SessionDeadlines {
  if (!tracked.confirmed) return sessionPhase(stored, now).kind === "expired" ? tracked : stored;
  if (!withinLimits(tracked, now)) return stored;
  return {
    ...stored,
    idleAt: Math.max(tracked.idleAt, stored.idleAt),
    absoluteAt: Math.min(tracked.absoluteAt, stored.absoluteAt),
  };
}

export function renewalDue({ idleAt, absoluteAt, confirmed }: SessionDeadlines, now: number): boolean {
  if (!confirmed) return true;
  return idleAt < absoluteAt && now >= idleAt - IDLE_LIMIT_MS + RENEW_AFTER_MS;
}

export function nextLocalCheck({ idleAt, absoluteAt }: SessionDeadlines, now: number, hidden: boolean): number {
  const endsAt = Math.min(idleAt, absoluteAt);
  const boundary = now < endsAt - WARNING_MS ? endsAt - WARNING_MS : endsAt;
  return hidden ? boundary - now : Math.min(boundary - now, LOCAL_CHECK_MS);
}

function readDeadlines(revision: string, now: number): SessionDeadlines | null {
  try {
    return parseSessionDeadlines(localStorage.getItem(SESSION_EXPIRY_KEY), revision, now);
  } catch {
    return null;
  }
}

function discardDeadlines() {
  try {
    localStorage.removeItem(SESSION_EXPIRY_KEY);
  } catch {
  }
}

function writeDeadlines({ revision, idleAt, absoluteAt }: SessionDeadlines) {
  try {
    localStorage.setItem(SESSION_EXPIRY_KEY, JSON.stringify({ revision, idleAt, absoluteAt }));
  } catch {
    discardDeadlines();
  }
}

export function recordSessionStart() {
  writeDeadlines(freshDeadlines(currentRevision(), Date.now(), true));
}

function isActivityAnswer(value: unknown): value is { idleRemainingMs: number; absoluteRemainingMs: number } {
  return value !== null && typeof value === "object"
    && "idleRemainingMs" in value && Number.isFinite(value.idleRemainingMs)
    && "absoluteRemainingMs" in value && Number.isFinite(value.absoluteRemainingMs);
}

function samePhase(left: SessionPhase, right: SessionPhase): boolean {
  return left.kind === right.kind
    && (left.kind !== "warning" || right.kind !== "warning" || (left.cause === right.cause && left.endsAt === right.endsAt));
}

export interface SessionExpiryMonitor {
  renew: () => Promise<RenewalOutcome>;
  retry: () => Promise<void>;
  stop: () => void;
}

export function monitorSessionExpiry(onPhase: (phase: SessionPhase) => void): SessionExpiryMonitor {
  let tracked = freshDeadlines(currentRevision(), Date.now(), false);
  let phase: SessionPhase = ACTIVE;
  let opening = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let checking: string | null = null;
  let pendingCheck: Promise<void> = Promise.resolve();
  let failedChecks = 0;
  let lastCheck = Number.NEGATIVE_INFINITY;
  let renewing: Promise<RenewalOutcome> | null = null;
  let lastAttempt = Number.NEGATIVE_INFINITY;
  let stopped = false;

  function publish(next: SessionPhase) {
    if (samePhase(phase, next)) return;
    phase = next;
    onPhase(next);
  }

  function end(kind: "expired" | "refused" = "expired") {
    clearTimeout(timer);
    publish({ kind });
  }

  function hasEnded() {
    return phase.kind === "expired" || phase.kind === "refused";
  }

  function resetChecks() {
    failedChecks = 0;
    lastCheck = Number.NEGATIVE_INFINITY;
  }

  function sync(now: number) {
    const revision = currentRevision();
    if (tracked.revision !== revision) {
      tracked = freshDeadlines(revision, now, false);
      opening = false;
      resetChecks();
    }
    const stored = readDeadlines(revision, now);
    if (stored) tracked = latestDeadlines(tracked, stored, now);
    const idleEndUnverified = tracked.confirmed && now >= tracked.idleAt && now < tracked.absoluteAt
      && (stored === null || stored.idleAt < tracked.idleAt);
    if (idleEndUnverified) tracked = { ...tracked, confirmed: false };
  }

  function check() {
    const { revision } = tracked;
    checking = revision;
    lastCheck = Date.now();
    pendingCheck = Promise.resolve().then(async () => {
      if (stopped || checking !== revision) return;
      const result = await requestDeadlines("GET");
      if (stopped || checking !== revision) return;
      checking = null;
      if (currentRevision() !== revision) evaluate();
      else if (result === "failed" && !tracked.confirmed) scheduleCheck();
    });
  }

  function scheduleCheck() {
    const delay = CHECK_RETRIES_MS[failedChecks];
    failedChecks += 1;
    opening = false;
    publish({ kind: "unavailable" });
    if (delay !== undefined) timer = setTimeout(evaluate, delay);
  }

  function recover(now: number) {
    if (checking === tracked.revision) return;
    if (!opening && phase.kind !== "unavailable") publish({ kind: "checking" });
    const wait = lastCheck + CHECK_GAP_MS - now;
    if (wait > 0 && wait <= CHECK_GAP_MS) timer = setTimeout(evaluate, wait);
    else check();
  }

  function evaluate() {
    if (stopped || hasEnded()) return;
    clearTimeout(timer);
    const now = Date.now();
    sync(now);
    if (!tracked.confirmed) {
      recover(now);
      return;
    }
    checking = null;
    opening = false;
    resetChecks();
    const next = sessionPhase(tracked, now);
    if (next.kind === "expired") {
      end();
      return;
    }
    publish(next);
    timer = setTimeout(evaluate, nextLocalCheck(tracked, now, document.hidden));
  }

  async function requestDeadlines(method: "GET" | "POST"): Promise<RenewalOutcome> {
    const startedAt = Date.now();
    const revision = currentRevision();
    if (method === "POST") lastAttempt = startedAt;
    let answer: unknown;
    try {
      const response = await fetch(SESSION_ACTIVITY_PATH, {
        method, cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (stopped || currentRevision() !== revision) return "failed";
      if (method === "GET" && checking !== revision) return "failed";
      if (response.status === 401) {
        end(method === "GET" && opening ? "refused" : "expired");
        return "ended";
      }
      if (!response.ok) return "failed";
      answer = await response.json();
    } catch {
      return "failed";
    }
    if (stopped || currentRevision() !== revision || !isActivityAnswer(answer)) return "failed";
    if (method === "GET" && checking !== revision) return "failed";
    const now = Date.now();
    const known = readDeadlines(revision, now);
    const lapsedAt = Math.min(tracked.idleAt, tracked.absoluteAt);
    tracked = {
      revision,
      idleAt: Math.max(known?.idleAt ?? 0, startedAt + answer.idleRemainingMs),
      absoluteAt: startedAt + answer.absoluteRemainingMs,
      confirmed: true,
    };
    if (now >= lapsedAt && Math.min(tracked.idleAt, tracked.absoluteAt) <= lapsedAt + CLOCK_TOLERANCE_MS) {
      end();
      return "ended";
    }
    writeDeadlines(tracked);
    evaluate();
    return "renewed";
  }

  function renew(): Promise<RenewalOutcome> {
    renewing ??= requestDeadlines("POST").finally(() => {
      renewing = null;
    });
    return renewing;
  }

  async function retry() {
    if (stopped || tracked.confirmed || hasEnded()) return;
    if (checking === null) {
      clearTimeout(timer);
      check();
    }
    await pendingCheck;
  }

  function onActivity(event: Event) {
    if (!event.isTrusted || !tracked.confirmed || hasEnded() || ("repeat" in event && event.repeat === true)) return;
    const now = Date.now();
    const overdue = sessionPhase(tracked, now).kind === "expired";
    if (!overdue && !renewalDue(tracked, now)) return;
    evaluate();
    if (phase.kind !== "active" || renewing || now - lastAttempt < RETRY_AFTER_MS || !renewalDue(tracked, now)) return;
    void renew();
  }

  function onStorage(event: StorageEvent) {
    if (event.key === SESSION_EXPIRY_KEY || event.key === null) evaluate();
  }

  const passive = { capture: true, passive: true };
  const activityEvents = ["pointerdown", "keydown", "wheel"] as const;
  for (const name of activityEvents) window.addEventListener(name, onActivity, passive);
  window.addEventListener("storage", onStorage);
  window.addEventListener("pageshow", evaluate, true);
  window.addEventListener("focus", evaluate, true);
  window.addEventListener("online", evaluate, true);
  document.addEventListener("visibilitychange", evaluate, true);
  evaluate();

  return {
    renew,
    retry,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      for (const name of activityEvents) window.removeEventListener(name, onActivity, passive);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", evaluate, true);
      window.removeEventListener("focus", evaluate, true);
      window.removeEventListener("online", evaluate, true);
      document.removeEventListener("visibilitychange", evaluate, true);
    },
  };
}
