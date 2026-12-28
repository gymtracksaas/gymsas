type SettleClaim = () => void;

const pending = new Map<symbol, { destination: string; claim: SettleClaim }>();
let installed = false;

function onPopState(event: PopStateEvent) {
  if (pending.size === 0) return;
  const destination = window.location.href;
  for (const [key, entry] of pending) {
    if (entry.destination !== destination) continue;
    pending.delete(key);
    event.stopImmediatePropagation();
    entry.claim();
    return;
  }
}

export function installFormHistorySettleGuard() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("popstate", onPopState, true);
}

export function claimFormHistorySettle(destination: string, claim: SettleClaim) {
  installFormHistorySettleGuard();
  const key = Symbol();
  pending.set(key, { destination, claim });
  return () => { pending.delete(key); };
}
