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
  connecting: boolean;
  pending: number | undefined;
  releasing: number | undefined;
  reconnectTimer: number | undefined;
  reconnectAttempts: number;
};

export type RealtimeDeps = {
  enabled: () => boolean;
  canReconnect?: () => boolean;
  getClient: () => SupabaseClient | null | Promise<SupabaseClient | null>;
  getSessionRevision: () => string | null;
  observeRevision: (onChange: () => void) => () => void;
  observeResume?: (onResume: () => void) => () => void;
  now: () => number;
  setTimer: (fn: () => void, delayMs: number) => number;
  clearTimer: (id: number) => void;
  coalesceMs: number;
  releaseGraceMs: number;
};

const CHANGE_EVENT = "announcements.changed";
const RECONNECT_BASE_MS = 2_000;
const RECONNECT_MAX_MS = 30_000;

export function announcementRealtimeTopic(organizationId: string, authUserId: string) {
  return `announcements:${organizationId.toLowerCase()}:${authUserId.toLowerCase()}`;
}

function subscriptionKey(organizationId: string, sessionRevision: string | null) {
  return JSON.stringify([sessionRevision, organizationId.toLowerCase()]);
}

export function createAnnouncementRealtimeManager(deps: RealtimeDeps) {
  const subscriptions = new Map<string, Subscription>();
  let stopObservingRevision: (() => void) | null = null;
  let stopObservingResume: (() => void) | null = null;
  let loadedClient: SupabaseClient | null = null;
  let authClient: SupabaseClient | null = null;
  let stopAuthListener: (() => void) | null = null;

  function ensureAuthListener(supabase: SupabaseClient) {
    if (authClient === supabase && stopAuthListener) return;
    stopAuthListener?.();
    stopAuthListener = null;
    authClient = supabase;
    if (typeof supabase.auth.onAuthStateChange !== "function") return;
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if ((event === "TOKEN_REFRESHED" || event === "SIGNED_IN") && session?.access_token) {
        void supabase.realtime.setAuth(session.access_token).catch(() => {});
      }
    });
    stopAuthListener = () => data.subscription.unsubscribe();
  }

  function ensureRevisionObserver() {
    if (!stopObservingRevision) {
      stopObservingRevision = deps.observeRevision(() => {
        pruneForeignSessions(deps.getSessionRevision());
      });
    }
    if (!stopObservingResume && deps.observeResume) {
      stopObservingResume = deps.observeResume(() => {
        for (const subscription of [...subscriptions.values()]) {
          if (!readyToReconnect(subscription)) continue;
          if (subscription.reconnectTimer !== undefined) {
            deps.clearTimer(subscription.reconnectTimer);
            subscription.reconnectTimer = undefined;
          }
          subscription.reconnectAttempts = 0;
          resolveAndConnect(subscription);
        }
      });
    }
  }

  function stopObserverIfIdle() {
    if (subscriptions.size === 0) {
      if (stopObservingRevision) {
        stopObservingRevision();
        stopObservingRevision = null;
      }
      if (stopObservingResume) {
        stopObservingResume();
        stopObservingResume = null;
      }
      if (stopAuthListener) {
        stopAuthListener();
        stopAuthListener = null;
        authClient = null;
      }
    }
  }

  function release(subscription: Subscription) {
    if (subscription.closed) return;
    subscription.closed = true;
    subscription.connecting = false;
    if (subscription.pending !== undefined) {
      deps.clearTimer(subscription.pending);
      subscription.pending = undefined;
    }
    if (subscription.releasing !== undefined) {
      deps.clearTimer(subscription.releasing);
      subscription.releasing = undefined;
    }
    if (subscription.reconnectTimer !== undefined) {
      deps.clearTimer(subscription.reconnectTimer);
      subscription.reconnectTimer = undefined;
    }
    subscriptions.delete(subscription.key);
    const channel = subscription.channel;
    subscription.channel = null;
    if (channel) void loadedClient?.removeChannel(channel);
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

  function readyToReconnect(subscription: Subscription) {
    return revisionValid(subscription) && !subscription.channel && !subscription.connecting && deps.canReconnect?.() !== false;
  }

  function scheduleReconnect(subscription: Subscription) {
    if (!readyToReconnect(subscription) || subscription.reconnectTimer !== undefined) return;
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** subscription.reconnectAttempts, RECONNECT_MAX_MS);
    subscription.reconnectAttempts += 1;
    subscription.reconnectTimer = deps.setTimer(() => {
      subscription.reconnectTimer = undefined;
      if (!readyToReconnect(subscription)) return;
      resolveAndConnect(subscription);
    }, delay);
  }

  async function connect(subscription: Subscription, supabase: SupabaseClient) {
    loadedClient = supabase;
    ensureAuthListener(supabase);
    const { data } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
    const token = data.session?.access_token;
    const userId = data.session?.user?.id;
    if (!revisionValid(subscription)) return;
    if (!token || !userId) {
      broadcast(subscription, "degraded");
      release(subscription);
      return;
    }
    try {
      await supabase.realtime.setAuth(token);
    } catch {
      if (revisionValid(subscription)) {
        broadcast(subscription, "degraded");
        release(subscription);
      }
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
          subscription.connecting = false;
          subscription.reconnectAttempts = 0;
          subscription.connectedAt = deps.now();
          broadcast(subscription, "live");
          return;
        }
        if (subscription.delivery !== "degraded") broadcast(subscription, "degraded");
        if (status === "CLOSED" || status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          subscription.channel = null;
          subscription.connecting = false;
          void loadedClient?.removeChannel(channel);
          scheduleReconnect(subscription);
        }
      });
  }

  function resolveAndConnect(subscription: Subscription) {
    if (subscription.connecting) return;
    subscription.connecting = true;
    const candidate = deps.getClient();
    if (candidate instanceof Promise) {
      void candidate.then((supabase) => {
        if (!revisionValid(subscription)) return;
        if (!supabase) {
          broadcast(subscription, "degraded");
          release(subscription);
          return;
        }
        void connect(subscription, supabase);
      }).catch(() => {
        if (revisionValid(subscription)) {
          broadcast(subscription, "degraded");
          release(subscription);
        }
      });
      return;
    }
    if (!candidate) {
      broadcast(subscription, "degraded");
      release(subscription);
      return;
    }
    void connect(subscription, candidate);
  }

  function subscribe(
    organizationId: string,
    sessionRevision: string | null,
    invalidateListener: () => void,
    statusListener: StatusListener,
  ) {
    const activeRevision = deps.getSessionRevision();
    pruneForeignSessions(activeRevision);
    if (activeRevision !== sessionRevision || !deps.enabled()) {
      statusListener("degraded", null);
      return () => {};
    }
    ensureRevisionObserver();
    const key = subscriptionKey(organizationId, sessionRevision);
    let subscription = subscriptions.get(key);
    let created = false;
    if (!subscription) {
      created = true;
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
        connecting: false,
        pending: undefined,
        releasing: undefined,
        reconnectTimer: undefined,
        reconnectAttempts: 0,
      };
      subscriptions.set(key, subscription);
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
    if (created) resolveAndConnect(current);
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
