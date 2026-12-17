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

export function observeSessionRevision(check: () => void) {
  let revision = currentSessionRevision();
  function checkRevision() {
    const current = currentSessionRevision();
    if (current === revision) return;
    revision = current;
    check();
  }
  function onStorage(event: StorageEvent) {
    if (event.key === SESSION_SIGNAL_KEY || event.key === null) checkRevision();
  }
  let channel: BroadcastChannel | undefined;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(SESSION_CHANNEL);
      channel.addEventListener("message", checkRevision);
    } catch {
      channel = undefined;
    }
  }
  const cookieStore = window.cookieStore;
  const fallback = cookieStore ? undefined : window.setInterval(() => {
    if (!document.hidden) checkRevision();
  }, 1000);
  cookieStore?.addEventListener("change", checkRevision);
  window.addEventListener("storage", onStorage);
  window.addEventListener("pageshow", checkRevision);
  window.addEventListener("focus", checkRevision);
  document.addEventListener("visibilitychange", checkRevision);
  return () => {
    channel?.close();
    cookieStore?.removeEventListener("change", checkRevision);
    if (fallback !== undefined) window.clearInterval(fallback);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("pageshow", checkRevision);
    window.removeEventListener("focus", checkRevision);
    document.removeEventListener("visibilitychange", checkRevision);
  };
}
