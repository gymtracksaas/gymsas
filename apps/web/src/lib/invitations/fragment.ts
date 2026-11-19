/**
 * Invitation fragment capture — `/invite#token=<raw>`.
 *
 * The fragment is used because browsers never send it to the server, so the raw
 * token is not exposed in a request line, an access log, or the Referer header.
 * The browser is the only place that can see it, which is why `/invite` is a
 * public route and why the token is never passed through React server props.
 *
 * ORDER IS A SECURITY REQUIREMENT (GYM-31 A4), and this module is the single
 * place that guarantees it:
 *
 *   1. read the fragment
 *   2. parse the token value
 *   3. validate the lexical shape (UX only)
 *   4. immediately strip the fragment with `history.replaceState`
 *   5. persist the pending invitation state
 *   6. continue
 *
 * No network call may happen before step 4 — the caller receives control only
 * after the URL has been cleaned, which is why `captureInvitationFragment` is
 * invoked before any resolve/accept request in the invite flow.
 */

import type {
  PendingInvitationCaptureOutcome,
  PendingInvitationStore,
} from "./pending-invitation-store.ts";
import { isLexicallyValidInvitationToken } from "./token.ts";

export interface InvitationFragmentEnvironment {
  /** Reads `window.location.hash`, without the leading `#`. */
  getFragment: () => string;
  /** Removes the fragment from the visible URL (history.replaceState). */
  stripFragment: () => void;
  store: PendingInvitationStore;
}

export type InvitationFragmentOutcome =
  | { status: "captured" }
  /** No fragment on this load (direct visit, or already stripped). */
  | { status: "absent" }
  /** Fragment present but unusable; the fragment was still stripped. */
  | { status: "rejected"; capture: PendingInvitationCaptureOutcome };

/** Extract the raw token from `#token=...`. Returns `null` when absent. */
export function parseInvitationFragmentToken(fragment: string): string | null {
  const normalized = fragment.startsWith("#") ? fragment.slice(1) : fragment;
  if (!normalized) return null;
  const params = new URLSearchParams(normalized);
  const token = params.get("token");
  return token === null || token === "" ? null : token;
}

/**
 * Parse → validate → strip → persist. The returned status is safe to render;
 * it never contains the token.
 */
export function captureInvitationFragment({
  getFragment,
  stripFragment,
  store,
}: InvitationFragmentEnvironment): InvitationFragmentOutcome {
  const fragment = getFragment();
  const token = parseInvitationFragmentToken(fragment);

  // 1–3: parse and shape-check. Nothing has touched the network or storage.
  if (token === null) return { status: "absent" };
  if (!isLexicallyValidInvitationToken(token)) {
    // 4: strip anyway — a malformed token must not linger in the visible URL.
    stripFragment();
    return { status: "rejected", capture: { captured: false, reason: "malformed-token" } };
  }

  // 4: remove the fragment before anything observable happens.
  stripFragment();

  // 5: persist. 6: return control to the caller.
  const capture = store.capture(token);
  if (!capture.captured) {
    return { status: "rejected", capture };
  }
  return { status: "captured" };
}
