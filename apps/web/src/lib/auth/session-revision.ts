export const STALE_ATTRIBUTE = "data-gymtrack-session-stale";
export const SESSION_REVISION_COOKIE = "gymtrack-session-revision";

const SESSION_CHANNEL = "gymtrack-session";
const SESSION_SIGNAL_KEY = "gymtrack-session-signal";
const SEEN_REVISION_KEY = "gymtrack-session-revision-seen";
const SESSION_CHANGED = "session-changed";

export function currentSessionRevision(): string | null {
  return document.cookie.split(";").map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(`${SESSION_REVISION_COOKIE}=`))
    ?.slice(SESSION_REVISION_COOKIE.length + 1) ?? null;
}

export function publishSessionChange() {
  try {
    localStorage.setItem(SESSION_SIGNAL_KEY, crypto.randomUUID());
    localStorage.setItem(SEEN_REVISION_KEY, currentSessionRevision() ?? "");
  } catch {
  }
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const channel = new BroadcastChannel(SESSION_CHANNEL);
    channel.postMessage(SESSION_CHANGED);
    channel.close();
  } catch {
  }
}

export function announceSessionChangeAfterNavigation() {
  const current = currentSessionRevision() ?? "";
  let seen: string | null = null;
  try {
    seen = localStorage.getItem(SEEN_REVISION_KEY);
    localStorage.setItem(SEEN_REVISION_KEY, current);
  } catch {
    publishSessionChange();
    return;
  }
  if (seen !== null && seen !== current) publishSessionChange();
}

const observerListeners = new Set<() => void>();
let observedRevision: string | null = null;
let detachSharedObserver: (() => void) | null = null;

function notifyIfRevisionChanged() {
  const current = currentSessionRevision();
  if (current === observedRevision) return;
  observedRevision = current;
  for (const listener of [...observerListeners]) listener();
}

function onSharedStorage(event: StorageEvent) {
  if (event.key === SESSION_SIGNAL_KEY || event.key === null) notifyIfRevisionChanged();
}

function attachSharedObserver() {
  if (detachSharedObserver) return;
  observedRevision = currentSessionRevision();
  let channel: BroadcastChannel | undefined;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(SESSION_CHANNEL);
      channel.addEventListener("message", notifyIfRevisionChanged);
    } catch {
      channel = undefined;
    }
  }
  const cookieStore = window.cookieStore;
  let fallback: number | undefined;
  function syncFallback() {
    if (cookieStore) return;
    if (document.hidden) {
      if (fallback !== undefined) window.clearInterval(fallback);
      fallback = undefined;
    } else if (fallback === undefined) {
      fallback = window.setInterval(notifyIfRevisionChanged, 1000);
    }
  }
  function onVisibility() {
    syncFallback();
    notifyIfRevisionChanged();
  }
  syncFallback();
  cookieStore?.addEventListener("change", notifyIfRevisionChanged);
  window.addEventListener("storage", onSharedStorage);
  window.addEventListener("pageshow", notifyIfRevisionChanged);
  window.addEventListener("focus", notifyIfRevisionChanged);
  document.addEventListener("visibilitychange", onVisibility);
  detachSharedObserver = () => {
    channel?.close();
    cookieStore?.removeEventListener("change", notifyIfRevisionChanged);
    if (fallback !== undefined) window.clearInterval(fallback);
    window.removeEventListener("storage", onSharedStorage);
    window.removeEventListener("pageshow", notifyIfRevisionChanged);
    window.removeEventListener("focus", notifyIfRevisionChanged);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

export function observeSessionRevision(check: () => void) {
  attachSharedObserver();
  observerListeners.add(check);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    observerListeners.delete(check);
    if (observerListeners.size === 0 && detachSharedObserver) {
      detachSharedObserver();
      detachSharedObserver = null;
    }
  };
}
