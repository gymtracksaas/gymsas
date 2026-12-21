export type ViewDataScope = Readonly<{
  sessionRevision: string | null;
  organizationId: string;
  accessFingerprint: string;
}>;

export type ViewDataResource = "plan-options" | "role-options";
export type ViewDataEvent = "plan-changed" | "role-changed";
export type ViewDataFilters = Readonly<Record<string, string | number | boolean>>;

export type ViewRead<T> = Readonly<{ data: T; fetchedAt: number; reused: boolean }>;

export type ViewDataRequest<T> = Readonly<{
  scope: ViewDataScope;
  resource: ViewDataResource;
  filters: ViewDataFilters;
  freshForMs: number;
  fetchedAt?: number | undefined;
  guard: (value: unknown) => value is T;
  load: (signal: AbortSignal) => Promise<T>;
  signal?: AbortSignal | undefined;
}>;

export type ViewDataStore = ReturnType<typeof createViewDataStore>;

const EVENT_RESOURCES: Readonly<Record<ViewDataEvent, readonly ViewDataResource[]>> = {
  "plan-changed": ["plan-options"],
  "role-changed": ["role-options"],
};

const DEFAULT_MAX_ENTRIES = 16;
const MAX_ATTEMPTS = 3;
const SENSITIVE_FILTER = /pin|pass|secret|token|email|phone|code|name/i;

export class ViewDataResetError extends Error {
  constructor() {
    super("The protected view data was reset.");
    this.name = "ViewDataResetError";
  }
}

export class ViewDataSupersededError extends Error {
  constructor() {
    super("The read was superseded by newer invalidations.");
    this.name = "ViewDataSupersededError";
  }
}

export function viewDataKey(scope: ViewDataScope, resource: ViewDataResource, filters: ViewDataFilters): string {
  const entries = Object.entries(filters).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  for (const [name, value] of entries) {
    if (SENSITIVE_FILTER.test(name) || (typeof value === "number" && !Number.isFinite(value))) {
      throw new TypeError("Sensitive or invalid input cannot be part of a view data key.");
    }
  }
  return JSON.stringify([
    scope.sessionRevision,
    scope.organizationId.toLowerCase(),
    scope.accessFingerprint,
    resource,
    entries,
  ]);
}

function abortError(): Error {
  return new DOMException("The read was cancelled.", "AbortError");
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

type Settled = ViewRead<unknown> | null;

type Pending = {
  resource: ViewDataResource;
  controller: AbortController;
  consumers: number;
  settled: boolean;
  reset: boolean;
  superseded: boolean;
  promise: Promise<Settled>;
};

type Entry = { resource: ViewDataResource; value: unknown; fetchedAt: number };

export function createViewDataStore(options: { maxEntries?: number; now?: () => number } = {}) {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) throw new RangeError("maxEntries must be a positive integer.");
  const now = options.now ?? Date.now;
  const entries = new Map<string, Entry>();
  const pending = new Map<string, Pending>();
  const generations = new Map<ViewDataResource, number>();
  let epoch = 0;

  const token = (resource: ViewDataResource) => `${epoch}:${generations.get(resource) ?? 0}`;

  function remember(key: string, entry: Entry) {
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      entries.delete(oldest.value);
    }
  }

  function start(key: string, request: ViewDataRequest<unknown>): Pending {
    const controller = new AbortController();
    const issued = token(request.resource);
    const shared: Pending = {
      resource: request.resource,
      controller,
      consumers: 0,
      settled: false,
      reset: false,
      superseded: false,
      promise: Promise.resolve(null),
    };
    const requestedAt = request.fetchedAt;
    shared.promise = new Promise<unknown>((resolve) => resolve(request.load(controller.signal)))
      .then(
        (value): Settled => {
          if (shared.reset) throw new ViewDataResetError();
          if (shared.superseded || pending.get(key) !== shared || token(request.resource) !== issued) return null;
          const current = now();
          const fetchedAt = requestedAt !== undefined && Number.isFinite(requestedAt) ? Math.min(requestedAt, current) : current;
          if (request.freshForMs > 0 && current - fetchedAt < request.freshForMs) {
            remember(key, { resource: request.resource, value, fetchedAt });
          }
          return { data: value, fetchedAt, reused: false };
        },
        (error: unknown): Settled => {
          if (shared.reset) throw new ViewDataResetError();
          if (shared.superseded) return null;
          throw error;
        },
      )
      .finally(() => {
        shared.settled = true;
        if (pending.get(key) === shared) pending.delete(key);
      });
    shared.promise.catch(() => undefined);
    pending.set(key, shared);
    return shared;
  }

  async function join<T>(key: string, request: ViewDataRequest<T>): Promise<ViewRead<T> | null> {
    const shared = pending.get(key) ?? start(key, request);
    shared.consumers++;
    try {
      const result = await untilAborted(shared.promise, request.signal);
      if (result === null) return null;
      const data = result.data;
      if (!request.guard(data)) throw new TypeError("The shared read returned an unexpected shape.");
      return { data, fetchedAt: result.fetchedAt, reused: result.reused };
    } finally {
      shared.consumers--;
      if (shared.consumers === 0 && !shared.settled) {
        shared.controller.abort();
        if (pending.get(key) === shared) pending.delete(key);
      }
    }
  }

  async function read<T>(request: ViewDataRequest<T>): Promise<ViewRead<T>> {
    const key = viewDataKey(request.scope, request.resource, request.filters);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (request.signal?.aborted) throw abortError();
      const cached = entries.get(key);
      if (cached) {
        const value = cached.value;
        if (now() - cached.fetchedAt < request.freshForMs && request.guard(value)) {
          remember(key, cached);
          return { data: value, fetchedAt: cached.fetchedAt, reused: true };
        }
        entries.delete(key);
      }
      const outcome = await join(key, request);
      if (outcome) return outcome;
    }
    throw new ViewDataSupersededError();
  }

  function invalidate(event: ViewDataEvent) {
    for (const resource of EVENT_RESOURCES[event]) {
      generations.set(resource, (generations.get(resource) ?? 0) + 1);
      for (const [key, entry] of entries) if (entry.resource === resource) entries.delete(key);
      for (const [key, shared] of pending) {
        if (shared.resource === resource) {
          shared.superseded = true;
          shared.controller.abort();
          pending.delete(key);
        }
      }
    }
  }

  function reset() {
    epoch++;
    entries.clear();
    for (const shared of pending.values()) {
      shared.reset = true;
      shared.controller.abort();
    }
    pending.clear();
  }

  return {
    read,
    invalidate,
    reset,
    stats: () => ({ entries: entries.size, pending: pending.size }),
  };
}
