type SettleClaim = () => void;
type TimerHandle = ReturnType<typeof setTimeout>;
type PopStateLike = { stopImmediatePropagation(): void };

export interface FormHistorySettleTarget {
  readonly location: { readonly href: string };
  addEventListener(type: "popstate", listener: (event: PopStateLike) => void, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: "popstate", listener: (event: PopStateLike) => void, options?: boolean | EventListenerOptions): void;
}

type Entry = { destination: string; claim: SettleClaim; expire: SettleClaim; timer: TimerHandle };

export function createFormHistorySettleGuard({
  target,
  timeoutMs = 1000,
  setTimer = (callback, timeout) => setTimeout(callback, timeout),
  clearTimer = (timer) => clearTimeout(timer),
}: {
  target: FormHistorySettleTarget;
  timeoutMs?: number;
  setTimer?: (callback: () => void, timeout: number) => TimerHandle;
  clearTimer?: (timer: TimerHandle) => void;
}) {
  const pending = new Map<symbol, Entry>();
  let listening = false;

  function stopListeningIfIdle() {
    if (!listening || pending.size > 0) return;
    target.removeEventListener("popstate", onPopState, true);
    listening = false;
  }

  function ensureListening() {
    if (listening) return;
    target.addEventListener("popstate", onPopState, true);
    listening = true;
  }

  function onPopState(event: PopStateLike) {
    if (pending.size === 0) return;
    const destination = target.location.href;
    for (const [key, entry] of pending) {
      if (entry.destination !== destination) continue;
      pending.delete(key);
      clearTimer(entry.timer);
      stopListeningIfIdle();
      event.stopImmediatePropagation();
      entry.claim();
      return;
    }
  }

  function claim(destination: string, settled: SettleClaim, expired: SettleClaim = settled) {
    ensureListening();
    const key = Symbol();
    const timer = setTimer(() => {
      const entry = pending.get(key);
      if (!entry) return;
      pending.delete(key);
      stopListeningIfIdle();
      entry.expire();
    }, timeoutMs);
    pending.set(key, { destination, claim: settled, expire: expired, timer });
    return () => {
      const entry = pending.get(key);
      if (!entry) return;
      pending.delete(key);
      clearTimer(entry.timer);
      stopListeningIfIdle();
    };
  }

  function dispose() {
    for (const entry of pending.values()) clearTimer(entry.timer);
    pending.clear();
    stopListeningIfIdle();
  }

  return { claim, dispose };
}

let defaultGuard: ReturnType<typeof createFormHistorySettleGuard> | null = null;

export function claimFormHistorySettle(destination: string, settled: SettleClaim, expired?: SettleClaim) {
  if (typeof window === "undefined") return () => {};
  defaultGuard ??= createFormHistorySettleGuard({ target: window });
  return defaultGuard.claim(destination, settled, expired);
}
