import test from "node:test";
import assert from "node:assert/strict";

import {
  captureInvitationFragment,
  parseInvitationFragmentToken,
} from "./fragment.ts";
import {
  createPendingInvitationStore,
  PENDING_INVITATION_STORAGE_KEY,
} from "./pending-invitation-store.ts";

const TOKEN = "Q".repeat(43);
const MALFORMED = "not-a-valid-token";
const CLOCK = 1_000_000;

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

/**
 * A stateful stand-in for `location` + `history` + `localStorage`.
 *
 * `stripFragment` actually clears the fragment, so a later `getFragment()`
 * returns the cleaned URL — which is what makes "stripped before anything else
 * happens" observable rather than assumed. Every side effect is appended to
 * `calls` so ordering can be asserted directly.
 */
function environment({ fragment = "", storage = memoryStorage() } = {}) {
  const calls = [];
  let currentFragment = fragment;

  const tracedStorage = {
    getItem: (key) => storage.getItem(key),
    setItem: (key, value) => {
      calls.push("persist");
      storage.setItem(key, value);
    },
    removeItem: (key) => {
      calls.push("remove");
      storage.removeItem(key);
    },
  };

  return {
    calls,
    storage,
    /** The fragment a network call would still be able to observe. */
    visibleFragment: () => currentFragment,
    read: () => createPendingInvitationStore({ storage, now: () => CLOCK }).read(),
    env: {
      getFragment: () => {
        calls.push("read-fragment");
        return currentFragment;
      },
      stripFragment: () => {
        calls.push("strip-fragment");
        currentFragment = "";
      },
      store: createPendingInvitationStore({ storage: tracedStorage, now: () => CLOCK }),
    },
  };
}

test("a well-formed fragment is parsed", () => {
  assert.equal(parseInvitationFragmentToken(`token=${TOKEN}`), TOKEN);
  assert.equal(parseInvitationFragmentToken(`#token=${TOKEN}`), TOKEN);
  assert.equal(parseInvitationFragmentToken(`token=${TOKEN}&extra=1`), TOKEN);
  assert.equal(parseInvitationFragmentToken(`foo=bar&token=${TOKEN}`), TOKEN);
});

test("an absent or empty fragment yields null", () => {
  assert.equal(parseInvitationFragmentToken(""), null);
  assert.equal(parseInvitationFragmentToken("#"), null);
  assert.equal(parseInvitationFragmentToken("token="), null);
  assert.equal(parseInvitationFragmentToken("other=value"), null);
});

test("a URL-encoded space cannot be smuggled in as a valid token", () => {
  // `+` decodes to a space under application/x-www-form-urlencoded, and a
  // space is outside the base64url alphabet, so it must not validate.
  const { env, storage } = environment({ fragment: `token=${"a".repeat(42)}%2B` });
  assert.deepEqual(captureInvitationFragment(env), {
    status: "rejected",
    capture: { captured: false, reason: "malformed-token" },
  });
  assert.equal(storage.map.has(PENDING_INVITATION_STORAGE_KEY), false);
});

test("the token is captured and persisted", () => {
  const harness = environment({ fragment: `token=${TOKEN}` });
  const outcome = captureInvitationFragment(harness.env);
  assert.deepEqual(outcome, { status: "captured" });
  const state = harness.read();
  assert.equal(state.status, "pending");
  assert.equal(state.invitation.token, TOKEN);
});

test("the capture order is read → strip → persist, with no other observable work", () => {
  const { env, calls } = environment({ fragment: `token=${TOKEN}` });
  captureInvitationFragment(env);
  assert.deepEqual(calls, ["read-fragment", "strip-fragment", "persist"]);
});

test("the fragment is gone from the visible URL before anything can be sent", () => {
  // The capture routine hands control back only after the URL is clean, so a
  // caller's first request cannot carry the token — asserted by reading the
  // fragment back after capture.
  const harness = environment({ fragment: `token=${TOKEN}` });
  const outcome = captureInvitationFragment(harness.env);
  const networkCalledWithFragmentPresent = harness.visibleFragment().includes(TOKEN);
  assert.equal(networkCalledWithFragmentPresent, false);
  assert.equal(outcome.status, "captured");
  // The token is persisted only after stripping, as a separate step.
  assert.ok(harness.storage.map.get(PENDING_INVITATION_STORAGE_KEY).includes(TOKEN));
});

test("a malformed fragment is stripped and rejected, and never persisted", () => {
  const harness = environment({ fragment: `token=${MALFORMED}` });
  const outcome = captureInvitationFragment(harness.env);
  assert.deepEqual(outcome, {
    status: "rejected",
    capture: { captured: false, reason: "malformed-token" },
  });
  assert.deepEqual(harness.calls, ["read-fragment", "strip-fragment"]);
  assert.equal(harness.storage.map.has(PENDING_INVITATION_STORAGE_KEY), false);
  assert.equal(harness.visibleFragment(), "", "a bad token must not linger in the URL");
});

test("a valid token whose storage write is refused is stripped and reported storage-unavailable", () => {
  const refusingStorage = {
    map: new Map(),
    getItem: () => null,
    setItem() {
      throw new Error("quota exceeded");
    },
    removeItem() {},
  };
  const harness = environment({ fragment: `token=${TOKEN}`, storage: refusingStorage });
  const outcome = captureInvitationFragment(harness.env);
  assert.deepEqual(outcome, {
    status: "rejected",
    capture: { captured: false, reason: "storage-unavailable" },
  });
  assert.deepEqual(harness.calls, ["read-fragment", "strip-fragment", "persist"]);
  assert.equal(harness.visibleFragment(), "");
  assert.equal(refusingStorage.map.has(PENDING_INVITATION_STORAGE_KEY), false);
  assert.equal(JSON.stringify(outcome).includes(TOKEN), false);
});

test("a fragment without a token parameter is treated as absent", () => {
  const { env, calls } = environment({ fragment: "utm_source=email" });
  assert.deepEqual(captureInvitationFragment(env), { status: "absent" });
  // Nothing to strip, so the URL is left alone.
  assert.deepEqual(calls, ["read-fragment"]);
});

test("the returned outcome never carries the raw token", () => {
  const { env } = environment({ fragment: `token=${TOKEN}` });
  assert.equal(JSON.stringify(captureInvitationFragment(env)).includes(TOKEN), false);
});

test("a second load after stripping reports absent and leaves the stored token intact", () => {
  const harness = environment({ fragment: `token=${TOKEN}` });
  captureInvitationFragment(harness.env);

  // A fresh page load of the already-cleaned URL.
  const secondLoad = environment({ fragment: harness.visibleFragment(), storage: harness.storage });
  assert.deepEqual(captureInvitationFragment(secondLoad.env), { status: "absent" });

  const state = harness.read();
  assert.equal(state.status, "pending");
  assert.equal(state.invitation.token, TOKEN);
});
