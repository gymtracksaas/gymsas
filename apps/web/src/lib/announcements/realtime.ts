"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import { currentSessionRevision, observeSessionRevision } from "@/lib/auth/session-revision";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";
import { createAnnouncementRealtimeManager, type AnnouncementDelivery, type StatusListener } from "./realtime-manager.ts";

export type { AnnouncementDelivery };

const REALTIME_MODE = "private-broadcast";
const INVALIDATION_COALESCE_MS = 250;
const RELEASE_GRACE_MS = 1_000;

let client: SupabaseClient | null | undefined;

function browserClient() {
  if (client !== undefined) return client;
  try {
    client = createBrowserSupabaseClient();
  } catch {
    client = null;
  }
  return client;
}

const defaultManager = createAnnouncementRealtimeManager({
  enabled: () => process.env.NEXT_PUBLIC_ANNOUNCEMENT_REALTIME === REALTIME_MODE,
  getClient: browserClient,
  getSessionRevision: currentSessionRevision,
  observeRevision: observeSessionRevision,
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
