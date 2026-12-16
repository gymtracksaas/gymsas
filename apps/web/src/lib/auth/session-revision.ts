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
    return;
  }
  if (seen !== null && seen !== current) publishSessionChange();
}

export function observeSessionRevision(check: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === SESSION_SIGNAL_KEY || event.key === null) check();
  }
  let channel: BroadcastChannel | undefined;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(SESSION_CHANNEL);
      channel.addEventListener("message", check);
    } catch {
      channel = undefined;
    }
  }
  window.cookieStore?.addEventListener("change", check);
  window.addEventListener("storage", onStorage);
  window.addEventListener("pageshow", check);
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", check);
  return () => {
    channel?.close();
    window.cookieStore?.removeEventListener("change", check);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("pageshow", check);
    window.removeEventListener("focus", check);
    document.removeEventListener("visibilitychange", check);
  };
}
