"use client";

import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";

export type AnnouncementDelivery = "live" | "degraded";

type StatusListener = (delivery: AnnouncementDelivery, connectedAt: number | null) => void;

type Listener = {
  invalidate: () => void;
  status: StatusListener;
};

type Subscription = {
  topic: string;
  listeners: Set<Listener>;
  channel: RealtimeChannel | null;
  delivery: AnnouncementDelivery;
  connectedAt: number | null;
  closed: boolean;
  pending: number | undefined;
  releasing: number | undefined;
};

const REALTIME_MODE = "private-broadcast";
const CHANGE_EVENT = "announcements.changed";
const INVALIDATION_COALESCE_MS = 250;
const RELEASE_GRACE_MS = 1_000;

let client: SupabaseClient | null | undefined;
const subscriptions = new Map<string, Subscription>();

function announcementRealtimeEnabled() {
  return process.env.NEXT_PUBLIC_ANNOUNCEMENT_REALTIME === REALTIME_MODE;
}

function announcementTopic(organizationId: string) {
  return `announcements:${organizationId.toLowerCase()}`;
}

function browserClient() {
  if (client !== undefined) return client;
  try {
    client = createBrowserSupabaseClient();
  } catch {
    client = null;
  }
  return client;
}

function broadcast(subscription: Subscription, delivery: AnnouncementDelivery) {
  subscription.delivery = delivery;
  for (const listener of [...subscription.listeners]) listener.status(delivery, subscription.connectedAt);
}

function invalidate(subscription: Subscription) {
  if (subscription.closed || subscription.pending !== undefined) return;
  subscription.pending = window.setTimeout(() => {
    subscription.pending = undefined;
    if (subscription.closed) return;
    for (const listener of [...subscription.listeners]) listener.invalidate();
  }, INVALIDATION_COALESCE_MS);
}

async function connect(subscription: Subscription, supabase: SupabaseClient) {
  const { data } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
  const token = data.session?.access_token;
  if (subscription.closed) return;
  if (!token) {
    broadcast(subscription, "degraded");
    return;
  }
  try {
    await supabase.realtime.setAuth(token);
  } catch {
    if (!subscription.closed) broadcast(subscription, "degraded");
    return;
  }
  if (subscription.closed) return;
  const channel = supabase.channel(subscription.topic, { config: { private: true } });
  subscription.channel = channel;
  channel
    .on("broadcast", { event: CHANGE_EVENT }, () => invalidate(subscription))
    .subscribe((status) => {
      if (subscription.closed || subscription.channel !== channel) return;
      if (status === "SUBSCRIBED") {
        const reconnect = subscription.connectedAt !== null;
        subscription.connectedAt ??= Date.now();
        broadcast(subscription, "live");
        if (reconnect) invalidate(subscription);
        return;
      }
      if (subscription.delivery !== "degraded") broadcast(subscription, "degraded");
    });
}

function release(subscription: Subscription) {
  subscription.closed = true;
  window.clearTimeout(subscription.pending);
  window.clearTimeout(subscription.releasing);
  subscriptions.delete(subscription.topic);
  const channel = subscription.channel;
  subscription.channel = null;
  if (channel) void browserClient()?.removeChannel(channel);
}

export function subscribeAnnouncementRealtime(
  organizationId: string,
  invalidateListener: () => void,
  statusListener: StatusListener,
) {
  const supabase = announcementRealtimeEnabled() ? browserClient() : null;
  if (!supabase) {
    statusListener("degraded", null);
    return () => {};
  }
  const topic = announcementTopic(organizationId);
  let subscription = subscriptions.get(topic);
  if (!subscription) {
    subscription = {
      topic, listeners: new Set(), channel: null, delivery: "degraded", connectedAt: null, closed: false, pending: undefined, releasing: undefined,
    };
    subscriptions.set(topic, subscription);
    void connect(subscription, supabase);
  }
  const current = subscription;
  window.clearTimeout(current.releasing);
  current.releasing = undefined;
  let active = true;
  const listener: Listener = {
    invalidate: () => {
      if (active) invalidateListener();
    },
    status: (delivery, connectedAt) => {
      if (active) statusListener(delivery, connectedAt);
    },
  };
  current.listeners.add(listener);
  statusListener(current.delivery, current.connectedAt);
  return () => {
    if (!active) return;
    active = false;
    current.listeners.delete(listener);
    if (current.listeners.size > 0 || current.closed) return;
    window.clearTimeout(current.releasing);
    current.releasing = window.setTimeout(() => {
      if (current.listeners.size === 0) release(current);
    }, RELEASE_GRACE_MS);
  };
}

export function closeAnnouncementRealtime() {
  for (const subscription of [...subscriptions.values()]) release(subscription);
}
