"use client";

import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";

import { currentSessionRevision } from "@/lib/auth/session-revision";
import {
  ViewDataResetError,
  type ViewDataEvent,
  type ViewDataFilters,
  type ViewDataResource,
  type ViewDataScope,
  type ViewDataStore,
  type ViewRead,
} from "./view-data-store.ts";

type ViewDataContextValue = Readonly<{ store: ViewDataStore; scope: ViewDataScope | null }>;

const ViewDataContext = createContext<ViewDataContextValue | null>(null);

export function ViewDataProvider({ store, scope, children }: {
  store: ViewDataStore;
  scope: ViewDataScope | null;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ store, scope }), [store, scope]);
  return <ViewDataContext.Provider value={value}>{children}</ViewDataContext.Provider>;
}

export type ViewDataReader = <T>(request: {
  organizationId: string;
  resource: ViewDataResource;
  filters: ViewDataFilters;
  freshForMs: number;
  fetchedAt?: number | undefined;
  guard: (value: unknown) => value is T;
  load: (signal: AbortSignal) => Promise<T>;
  signal?: AbortSignal | undefined;
}) => Promise<ViewRead<T>>;

export function useViewData(): {
  read: ViewDataReader;
  invalidate: (event: ViewDataEvent) => void;
  scopeOrganizationId: string | null;
} {
  const context = useContext(ViewDataContext);
  const store = context?.store;
  const scope = context?.scope ?? null;
  const read = useCallback<ViewDataReader>(async (request) => {
    if (!store || !scope || scope.organizationId !== request.organizationId.toLowerCase()) {
      const data = await request.load(request.signal ?? new AbortController().signal);
      const current = Date.now();
      const fetchedAt = request.fetchedAt !== undefined && Number.isFinite(request.fetchedAt) ? Math.min(request.fetchedAt, current) : current;
      return { data, fetchedAt, reused: false };
    }
    if (currentSessionRevision() !== scope.sessionRevision) {
      store.reset();
      throw new ViewDataResetError();
    }
    return store.read({
      scope,
      resource: request.resource,
      filters: request.filters,
      freshForMs: request.freshForMs,
      fetchedAt: request.fetchedAt,
      guard: request.guard,
      load: request.load,
      signal: request.signal,
    });
  }, [store, scope]);
  const invalidate = useCallback((event: ViewDataEvent) => store?.invalidate(event), [store]);
  return { read, invalidate, scopeOrganizationId: scope?.organizationId ?? null };
}

export function useInvalidatingAction<Args extends unknown[], Result>(
  action: (...args: Args) => Promise<Result>,
  event: ViewDataEvent,
  shouldInvalidate?: (result: Result) => boolean,
): (...args: Args) => Promise<Result> {
  const { invalidate } = useViewData();
  return useCallback(async (...args: Args) => {
    if (!shouldInvalidate) invalidate(event);
    try {
      const result = await action(...args);
      if (!shouldInvalidate || result === undefined || shouldInvalidate(result)) invalidate(event);
      return result;
    } catch (error) {
      invalidate(event);
      throw error;
    }
  }, [action, event, invalidate, shouldInvalidate]);
}
