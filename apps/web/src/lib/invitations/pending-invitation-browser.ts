"use client";

/**
 * Browser adapter for `PendingInvitationStore` plus the `/invite` fragment
 * capture entry point.
 *
 * This is the ONLY module that touches `window.localStorage`, `window.location`
 * or `window.history`. It contains no business rules and no invitation token
 * handling beyond delegation.
 *
 * Why `localStorage` and not `sessionStorage`: confirming the signup email
 * opens the app in a NEW TAB, and `sessionStorage` is per-tab, so the pending
 * token would be gone by the time `/start` runs. `localStorage` is scoped to
 * the origin, shared across tabs, and is removed aggressively: an explicit
 * 1-hour TTL, removal on read of stale state, and removal on successful
 * acceptance or terminal rejection. The value is namespaced and versioned so a
 * shape change orphans old data instead of misreading it.
 *
 * If GYM-30 hosted evidence shows a different browser behaviour is required,
 * only this adapter changes.
 */

import {
  createPendingInvitationStore,
  type PendingInvitationState,
  type PendingInvitationStore,
} from "./pending-invitation-store.ts";
import {
  captureInvitationFragment,
  type InvitationFragmentOutcome,
} from "./fragment.ts";
import { isLexicallyValidInvitationToken } from "./token.ts";

function browserStorage(): PendingInvitationStore | null {
  if (typeof window === "undefined") return null;
  try {
    const storage = window.localStorage;
    // Touch the API so a blocked-storage environment is detected now rather
    // than throwing later inside `capture`.
    const probe = "gymtrack:pending-invitation:probe";
    storage.setItem(probe, "1");
    storage.removeItem(probe);
  } catch {
    return null;
  }
  return createPendingInvitationStore({
    storage: window.localStorage,
  });
}

function unavailablePendingInvitationStore(): PendingInvitationStore {
  return {
    capture: (token) => ({ captured: false, reason: isLexicallyValidInvitationToken(token) ? "storage-unavailable" : "malformed-token" }),
    read: () => ({ status: "unreadable" }),
    clear: () => {},
    isExpired: () => true,
  };
}

let store: PendingInvitationStore | null = null;
let resolved = false;

function pendingInvitationStore(): PendingInvitationStore | null {
  if (!resolved) {
    store = browserStorage();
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

/**
 * Subscribe to pending-invitation changes: this tab's own writes, plus the
 * `storage` event so a second tab (for example one left open on the
 * confirmation email) is noticed.
 */
export function subscribePendingInvitation(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(PENDING_INVITATION_CHANGED_EVENT, onStoreChange);
  window.addEventListener("storage", onStoreChange);
  return () => {
    window.removeEventListener(PENDING_INVITATION_CHANGED_EVENT, onStoreChange);
    window.removeEventListener("storage", onStoreChange);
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
  const activeStore = pendingInvitationStore() ?? unavailablePendingInvitationStore();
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
