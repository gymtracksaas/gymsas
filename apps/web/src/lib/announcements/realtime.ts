"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import { currentSessionRevision, observeSessionRevision } from "@/lib/auth/session-revision";
import { createAnnouncementRealtimeManager, type AnnouncementDelivery, type StatusListener } from "./realtime-manager.ts";

export type { AnnouncementDelivery };

const REALTIME_MODE = "private-broadcast";
const INVALIDATION_COALESCE_MS = 250;
const RELEASE_GRACE_MS = 1_000;

let client: SupabaseClient | null | undefined;
let loading: Promise<SupabaseClient | null> | null = null;

async function browserClient(): Promise<SupabaseClient | null> {
  if (client !== undefined) return client;
  loading ??= import("@/lib/supabase/client")
    .then(({ createBrowserSupabaseClient }) => {
      client = createBrowserSupabaseClient();
      return client;
    })
    .catch(() => null)
    .finally(() => {
      loading = null;
    });
  return loading;
}

const defaultManager = createAnnouncementRealtimeManager({
  enabled: () => process.env.NEXT_PUBLIC_ANNOUNCEMENT_REALTIME === REALTIME_MODE,
  canReconnect: () => document.visibilityState === "visible",
  getClient: browserClient,
  getSessionRevision: currentSessionRevision,
  observeRevision: observeSessionRevision,
  observeResume: (onResume) => {
    const onVisibility = () => {
      if (document.visibilityState === "visible") onResume();
    };
    window.addEventListener("online", onResume);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("online", onResume);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  },
  now: () => Date.now(),
  setTimer: (fn, delayMs) => window.setTimeout(fn, delayMs),
  clearTimer: (id) => window.clearTimeout(id),
  coalesceMs: INVALIDATION_COALESCE_MS,
  releaseGraceMs: RELEASE_GRACE_MS,
});

export function subscribeAnnouncementRealtime(
  organizationId: string,
  sessionRevision: string | null,
  invalidateListener: () => void,
  statusListener: StatusListener,
) {
  return defaultManager.subscribe(organizationId, sessionRevision, invalidateListener, statusListener);
}

export function closeAnnouncementRealtime() {
  defaultManager.closeAll();
}
