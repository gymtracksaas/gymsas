import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

export type AnnouncementDelivery = "live" | "degraded";

export type StatusListener = (delivery: AnnouncementDelivery, connectedAt: number | null) => void;

type Listener = {
  invalidate: () => void;
  status: StatusListener;
};

type Subscription = {
  key: string;
  organizationId: string;
  sessionRevision: string | null;
  topic: string | null;
  listeners: Set<Listener>;
  channel: RealtimeChannel | null;
  delivery: AnnouncementDelivery;
  connectedAt: number | null;
  closed: boolean;
  pending: number | undefined;
  releasing: number | undefined;
};

export type RealtimeDeps = {
  enabled: () => boolean;
  getClient: () => SupabaseClient | null;
  getSessionRevision: () => string | null;
  observeRevision: (onChange: () => void) => () => void;
  now: () => number;
  setTimer: (fn: () => void, delayMs: number) => number;
  clearTimer: (id: number) => void;
  coalesceMs: number;
  releaseGraceMs: number;
};

const CHANGE_EVENT = "announcements.changed";

export function announcementRealtimeTopic(organizationId: string, authUserId: string) {
  return `announcements:${organizationId.toLowerCase()}:${authUserId.toLowerCase()}`;
}

function subscriptionKey(organizationId: string, sessionRevision: string | null) {
  return JSON.stringify([sessionRevision, organizationId.toLowerCase()]);
}

export function createAnnouncementRealtimeManager(deps: RealtimeDeps) {
  const subscriptions = new Map<string, Subscription>();
  let stopObservingRevision: (() => void) | null = null;

  function ensureRevisionObserver() {
    if (stopObservingRevision) return;
    stopObservingRevision = deps.observeRevision(() => {
      pruneForeignSessions(deps.getSessionRevision());
    });
  }

  function stopObserverIfIdle() {
    if (subscriptions.size === 0 && stopObservingRevision) {
      stopObservingRevision();
      stopObservingRevision = null;
    }
  }

  function release(subscription: Subscription) {
    if (subscription.closed) return;
    subscription.closed = true;
    if (subscription.pending !== undefined) {
      deps.clearTimer(subscription.pending);
      subscription.pending = undefined;
    }
    if (subscription.releasing !== undefined) {
      deps.clearTimer(subscription.releasing);
      subscription.releasing = undefined;
    }
    subscriptions.delete(subscription.key);
    const channel = subscription.channel;
    subscription.channel = null;
    if (channel) void deps.getClient()?.removeChannel(channel);
    stopObserverIfIdle();
  }

  function pruneForeignSessions(activeRevision: string | null) {
    for (const subscription of [...subscriptions.values()]) {
      if (subscription.sessionRevision !== activeRevision) release(subscription);
    }
  }

  function revisionValid(subscription: Subscription) {
    if (subscription.closed) return false;
    if (deps.getSessionRevision() !== subscription.sessionRevision) {
      release(subscription);
      return false;
    }
    return true;
  }

  function broadcast(subscription: Subscription, delivery: AnnouncementDelivery) {
    if (!revisionValid(subscription)) return;
    subscription.delivery = delivery;
    for (const listener of [...subscription.listeners]) listener.status(delivery, subscription.connectedAt);
  }

  function invalidate(subscription: Subscription) {
    if (!revisionValid(subscription) || subscription.pending !== undefined) return;
    subscription.pending = deps.setTimer(() => {
      subscription.pending = undefined;
      if (!revisionValid(subscription)) return;
      for (const listener of [...subscription.listeners]) listener.invalidate();
    }, deps.coalesceMs);
  }

  async function connect(subscription: Subscription, supabase: SupabaseClient) {
    const { data } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
    const token = data.session?.access_token;
    const userId = data.session?.user?.id;
    if (!revisionValid(subscription)) return;
    if (!token || !userId) {
      broadcast(subscription, "degraded");
      return;
    }
    try {
      await supabase.realtime.setAuth(token);
    } catch {
      if (revisionValid(subscription)) broadcast(subscription, "degraded");
      return;
    }
    if (!revisionValid(subscription)) return;
    const topic = announcementRealtimeTopic(subscription.organizationId, userId);
    subscription.topic = topic;
    const channel = supabase.channel(topic, { config: { private: true } });
    subscription.channel = channel;
    channel
      .on("broadcast", { event: CHANGE_EVENT }, () => invalidate(subscription))
      .subscribe((status) => {
        if (!revisionValid(subscription) || subscription.channel !== channel) return;
        if (status === "SUBSCRIBED") {
          const reconnect = subscription.connectedAt !== null;
          subscription.connectedAt = deps.now();
          broadcast(subscription, "live");
          if (reconnect) invalidate(subscription);
          return;
        }
        if (subscription.delivery !== "degraded") broadcast(subscription, "degraded");
      });
  }

  function subscribe(
    organizationId: string,
    sessionRevision: string | null,
    invalidateListener: () => void,
    statusListener: StatusListener,
  ) {
    const activeRevision = deps.getSessionRevision();
    pruneForeignSessions(activeRevision);
    if (activeRevision !== sessionRevision) {
      statusListener("degraded", null);
      return () => {};
    }
    const supabase = deps.enabled() ? deps.getClient() : null;
    if (!supabase) {
      statusListener("degraded", null);
      return () => {};
    }
    ensureRevisionObserver();
    const key = subscriptionKey(organizationId, sessionRevision);
    let subscription = subscriptions.get(key);
    if (!subscription) {
      subscription = {
        key,
        organizationId: organizationId.toLowerCase(),
        sessionRevision,
        topic: null,
        listeners: new Set(),
        channel: null,
        delivery: "degraded",
        connectedAt: null,
        closed: false,
        pending: undefined,
        releasing: undefined,
      };
      subscriptions.set(key, subscription);
      void connect(subscription, supabase);
    }
    const current = subscription;
    if (current.releasing !== undefined) {
      deps.clearTimer(current.releasing);
      current.releasing = undefined;
    }
    let active = true;
    const listener: Listener = {
      invalidate: () => {
        if (active && deps.getSessionRevision() === current.sessionRevision) invalidateListener();
      },
      status: (delivery, connectedAt) => {
        if (active && deps.getSessionRevision() === current.sessionRevision) statusListener(delivery, connectedAt);
      },
    };
    current.listeners.add(listener);
    statusListener(current.delivery, current.connectedAt);
    return () => {
      if (!active) return;
      active = false;
      current.listeners.delete(listener);
      if (current.closed) return;
      if (deps.getSessionRevision() !== current.sessionRevision) {
        release(current);
        return;
      }
      if (current.listeners.size > 0) return;
      if (current.releasing !== undefined) deps.clearTimer(current.releasing);
      current.releasing = deps.setTimer(() => {
        if (current.listeners.size === 0 || deps.getSessionRevision() !== current.sessionRevision) release(current);
      }, deps.releaseGraceMs);
    };
  }

  function closeAll() {
    for (const subscription of [...subscriptions.values()]) release(subscription);
  }

  return { subscribe, closeAll, activeCount: () => subscriptions.size };
}
