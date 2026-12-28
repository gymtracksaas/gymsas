import assert from "node:assert/strict";
import test from "node:test";

import { createFormHistorySettleGuard } from "./form-history-settle.ts";

function settleHarness() {
  const listeners = new Set();
  const timers = new Map();
  let nextTimer = 1;
  const target = {
    location: { href: "https://gymtrack.test/dashboard/members/new" },
    addEventListener(type, listener, capture) {
      if (type === "popstate" && capture === true) listeners.add(listener);
    },
    removeEventListener(type, listener, capture) {
      if (type === "popstate" && capture === true) listeners.delete(listener);
    },
  };
  const guard = createFormHistorySettleGuard({
    target,
    timeoutMs: 1000,
    setTimer(callback, timeout) {
      const id = nextTimer;
      nextTimer += 1;
      timers.set(id, { callback, timeout });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
  });
  function popstate(href) {
    target.location.href = href;
    let stopped = false;
    const event = { stopImmediatePropagation() { stopped = true; } };
    for (const listener of [...listeners]) {
      if (!listeners.has(listener)) continue;
      listener(event);
      if (stopped) break;
    }
    return stopped;
  }
  function expireAll() {
    for (const [id, timer] of [...timers]) {
      timers.delete(id);
      timer.callback();
    }
  }
  return { guard, target, listeners, timers, popstate, expireAll };
}

test("a matching popstate is claimed once and stops other listeners", () => {
  const { guard, listeners, timers, popstate } = settleHarness();
  const calls = [];
  guard.claim("https://gymtrack.test/dashboard/members/new", () => calls.push("claimed"));
  assert.equal(listeners.size, 1);
  assert.equal(timers.size, 1);

  assert.equal(popstate("https://gymtrack.test/dashboard/members/new"), true);
  assert.deepEqual(calls, ["claimed"]);
  assert.equal(listeners.size, 0);
  assert.equal(timers.size, 0);
  assert.equal(popstate("https://gymtrack.test/dashboard/members/new"), false);
  assert.deepEqual(calls, ["claimed"]);
});

test("a popstate without a claim is left untouched", () => {
  const { popstate, listeners } = settleHarness();
  assert.equal(popstate("https://gymtrack.test/dashboard/members/new"), false);
  assert.equal(listeners.size, 0);
});

test("a popstate for a different destination is not claimed", () => {
  const { guard, listeners, timers, popstate } = settleHarness();
  const calls = [];
  guard.claim("https://gymtrack.test/dashboard/members/new", () => calls.push("claimed"));

  assert.equal(popstate("https://gymtrack.test/dashboard/members/1"), false);
  assert.deepEqual(calls, []);
  assert.equal(listeners.size, 1);
  assert.equal(timers.size, 1);

  assert.equal(popstate("https://gymtrack.test/dashboard/members/new"), true);
  assert.deepEqual(calls, ["claimed"]);
});

test("a disposed claim neither claims nor keeps listening", () => {
  const { guard, listeners, timers, popstate } = settleHarness();
  const calls = [];
  const release = guard.claim("https://gymtrack.test/dashboard/members/new", () => calls.push("claimed"));
  release();

  assert.equal(listeners.size, 0);
  assert.equal(timers.size, 0);
  assert.equal(popstate("https://gymtrack.test/dashboard/members/new"), false);
  assert.deepEqual(calls, []);
});

test("guard disposal clears every pending claim and timer", () => {
  const { guard, listeners, timers, popstate } = settleHarness();
  const calls = [];
  guard.claim("https://gymtrack.test/dashboard/members/new", () => calls.push("first"));
  guard.claim("https://gymtrack.test/dashboard/members/1/edit", () => calls.push("second"));
  guard.dispose();

  assert.equal(listeners.size, 0);
  assert.equal(timers.size, 0);
  assert.equal(popstate("https://gymtrack.test/dashboard/members/new"), false);
  assert.deepEqual(calls, []);
});

test("two claims settle only their own destination", () => {
  const { guard, listeners, timers, popstate } = settleHarness();
  const calls = [];
  guard.claim("https://gymtrack.test/dashboard/members/new", () => calls.push("first"));
  guard.claim("https://gymtrack.test/dashboard/members/1/edit", () => calls.push("second"));

  assert.equal(popstate("https://gymtrack.test/dashboard/members/1/edit"), true);
  assert.deepEqual(calls, ["second"]);
  assert.equal(listeners.size, 1);
  assert.equal(timers.size, 1);

  assert.equal(popstate("https://gymtrack.test/dashboard/members/new"), true);
  assert.deepEqual(calls, ["second", "first"]);
  assert.equal(listeners.size, 0);
});

test("a claim whose popstate never arrives expires and clears itself", () => {
  const { guard, listeners, timers, popstate, expireAll } = settleHarness();
  const settled = [];
  const expired = [];
  guard.claim(
    "https://gymtrack.test/dashboard/members/new",
    () => settled.push("claimed"),
    () => expired.push("expired"),
  );

  expireAll();
  assert.deepEqual(settled, []);
  assert.deepEqual(expired, ["expired"]);
  assert.equal(listeners.size, 0);
  assert.equal(timers.size, 0);
  assert.equal(popstate("https://gymtrack.test/dashboard/members/new"), false);
  assert.deepEqual(settled, []);
});

test("a late popstate after expiry is ignored and left to other listeners", () => {
  const { guard, listeners, timers, popstate, expireAll } = settleHarness();
  const settled = [];
  const expired = [];
  guard.claim(
    "https://gymtrack.test/dashboard/members/new",
    () => settled.push("claimed"),
    () => expired.push("expired"),
  );

  expireAll();
  assert.deepEqual(expired, ["expired"]);
  assert.equal(listeners.size, 0);
  assert.equal(timers.size, 0);
  assert.equal(popstate("https://gymtrack.test/dashboard/members/new"), false);
  assert.deepEqual(settled, []);
  assert.deepEqual(expired, ["expired"]);
  assert.equal(listeners.size, 0);
});

test("expiry resolves the claim by default when no expiry handler is given", () => {
  const { guard, expireAll } = settleHarness();
  const settled = [];
  guard.claim("https://gymtrack.test/dashboard/members/new", () => settled.push("claimed"));

  expireAll();
  assert.deepEqual(settled, ["claimed"]);
});
