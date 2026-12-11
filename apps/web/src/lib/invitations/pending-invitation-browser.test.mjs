import test from "node:test";
import assert from "node:assert/strict";

import { PENDING_INVITATION_STORAGE_KEY } from "./pending-invitation-store.ts";

const TOKEN = "Q".repeat(43);

function createFakeWindow() {
  const backing = new Map([
    [
      PENDING_INVITATION_STORAGE_KEY,
      JSON.stringify({ version: 1, token: TOKEN, createdAt: 1, expiresAt: 9e15 }),
    ],
    ["unrelated-key", "keep-me"],
  ]);
  const listeners = new Map();
  let blocked = false;
  let hash = "";

  const fakeStorage = {
    getItem(key) {
      if (blocked) throw new Error("storage blocked");
      return backing.has(key) ? backing.get(key) : null;
    },
    setItem(key, value) {
      if (blocked) throw new Error("quota exceeded");
      backing.set(key, String(value));
    },
    removeItem(key) {
      if (blocked) throw new Error("storage blocked");
      backing.delete(key);
    },
  };

  const fakeWindow = {
    localStorage: fakeStorage,
    location: {
      get hash() {
        return hash;
      },
      pathname: "/invite",
      search: "",
    },
    history: {
      replaceState() {
        hash = "";
      },
    },
    dispatchEvent(event) {
      for (const listener of listeners.get(event.type) ?? []) {
        listener(event);
      }
      return true;
    },
    addEventListener(name, listener) {
      const registered = listeners.get(name) ?? new Set();
      registered.add(listener);
      listeners.set(name, registered);
    },
    removeEventListener(name, listener) {
      listeners.get(name)?.delete(listener);
    },
  };

  return {
    backing,
    window: fakeWindow,
    setBlocked(value) {
      blocked = value;
    },
    setHash(value) {
      hash = value;
    },
    visibleHash() {
      return hash;
    },
    dispatchStorageEvent() {
      fakeWindow.dispatchEvent({ type: "storage" });
    },
  };
}

const harness = createFakeWindow();
globalThis.window = harness.window;
const browser = await import("./pending-invitation-browser.ts");

test("an existing profile legacy record is purged on first read and never adopted", () => {
  const state = browser.readPendingInvitation();
  assert.equal(state.status, "empty");
  assert.equal(harness.backing.has(PENDING_INVITATION_STORAGE_KEY), false);
  assert.equal(harness.backing.get("unrelated-key"), "keep-me");
  assert.equal(
    JSON.stringify([...harness.backing.values()]).includes(TOKEN),
    false,
  );
});

test("a valid fragment is captured in memory and stripped even when browser storage is blocked", () => {
  browser.clearPendingInvitation();
  harness.setBlocked(true);
  harness.setHash(`#token=${TOKEN}`);
  const outcome = browser.captureInvitationFromLocation();
  assert.deepEqual(outcome, { status: "captured" });
  assert.equal(harness.visibleHash(), "");
  assert.equal(JSON.stringify(outcome).includes(TOKEN), false);
  const state = browser.readPendingInvitation();
  assert.equal(state.status, "pending");
  assert.equal(state.invitation.token, TOKEN);
  assert.equal(harness.backing.has(PENDING_INVITATION_STORAGE_KEY), false);
  harness.setBlocked(false);
});

test("a malformed fragment is rejected, stripped, and never stored", () => {
  browser.clearPendingInvitation();
  harness.setHash("#token=not-a-valid-token");
  const outcome = browser.captureInvitationFromLocation();
  assert.deepEqual(outcome, {
    status: "rejected",
    capture: { captured: false, reason: "malformed-token" },
  });
  assert.equal(harness.visibleHash(), "");
  assert.equal(browser.readPendingInvitation().status, "empty");
  assert.equal(harness.backing.has(PENDING_INVITATION_STORAGE_KEY), false);
});

test("clear drops the in-memory invitation and storage events no longer couple tabs", () => {
  let notifications = 0;
  const unsubscribe = browser.subscribePendingInvitation(() => {
    notifications += 1;
  });
  harness.setHash(`#token=${TOKEN}`);
  assert.deepEqual(browser.captureInvitationFromLocation(), { status: "captured" });
  assert.ok(notifications >= 1);
  const afterCapture = notifications;
  harness.dispatchStorageEvent();
  assert.equal(notifications, afterCapture);
  browser.clearPendingInvitation();
  assert.ok(notifications > afterCapture);
  assert.equal(browser.readPendingInvitation().status, "empty");
  assert.equal(
    JSON.stringify([...harness.backing.values()]).includes(TOKEN),
    false,
  );
  unsubscribe();
});
