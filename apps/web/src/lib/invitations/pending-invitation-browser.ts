"use client";

import {
  createPendingInvitationStore,
  purgeLegacyPendingInvitationRecord,
  type PendingInvitationState,
  type PendingInvitationStorage,
  type PendingInvitationStore,
} from "./pending-invitation-store.ts";
import {
  captureInvitationFragment,
  type InvitationFragmentOutcome,
} from "./fragment.ts";

function memoryPendingInvitationStorage(): PendingInvitationStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

function purgeLegacyBrowserStorage(): void {
  try {
    purgeLegacyPendingInvitationRecord(window.localStorage);
  } catch {
    return;
  }
}

function browserStore(): PendingInvitationStore | null {
  if (typeof window === "undefined") return null;
  purgeLegacyBrowserStorage();
  return createPendingInvitationStore({
    storage: memoryPendingInvitationStorage(),
  });
}

let store: PendingInvitationStore | null = null;
let resolved = false;

function pendingInvitationStore(): PendingInvitationStore | null {
  if (!resolved) {
    store = browserStore();
    resolved = true;
  }
  return store;
}

/** Fired on this tab whenever pending state is written or cleared. */
const PENDING_INVITATION_CHANGED_EVENT = "gymtrack:pending-invitation-changed";

function notifyPendingInvitationChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(PENDING_INVITATION_CHANGED_EVENT));
}

/** Pending invitation state for this browser, or `empty` when unavailable. */
export function readPendingInvitation(): PendingInvitationState {
  return pendingInvitationStore()?.read() ?? { status: "empty" };
}

/** True when a non-expired, lexically valid pending invitation exists. */
export function hasPendingInvitation(): boolean {
  return readPendingInvitation().status === "pending";
}

/** Forget the pending invitation (success, or terminal invalid/revoked/…). */
export function clearPendingInvitation(): void {
  pendingInvitationStore()?.clear();
  notifyPendingInvitationChanged();
}

/**
 * Presence only, as a stable primitive suitable for `useSyncExternalStore`.
 *
 * `"unknown"` is the server snapshot: pending state is browser-only, so during
 * hydration the answer is genuinely not yet known. A caller must not decide
 * anything on `"unknown"` — it exists so the first hydrated commit does not
 * redirect on data it does not have yet.
 */
export type PendingInvitationSnapshot = "unknown" | "present" | "absent";

export function readPendingInvitationSnapshot(): PendingInvitationSnapshot {
  return hasPendingInvitation() ? "present" : "absent";
}

export function subscribePendingInvitation(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(PENDING_INVITATION_CHANGED_EVENT, onStoreChange);
  return () => {
    window.removeEventListener(PENDING_INVITATION_CHANGED_EVENT, onStoreChange);
  };
}

/**
 * Capture `/invite#token=…` and strip the fragment. Invoked from the invite
 * client component on mount, before any network behaviour.
 */
export function captureInvitationFromLocation(): InvitationFragmentOutcome {
  if (typeof window === "undefined") {
    return { status: "absent" };
  }
  const activeStore = pendingInvitationStore();
  if (!activeStore) return { status: "absent" };
  const outcome = captureInvitationFragment({
    getFragment: () => window.location.hash.replace(/^#/, ""),
    stripFragment: () => {
      // replaceState (not pushState) so the token is not recoverable with the
      // browser Back button, and it adds no history entry.
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}`,
      );
    },
    store: activeStore,
  });
  if (outcome.status !== "absent") notifyPendingInvitationChanged();
  return outcome;
}
