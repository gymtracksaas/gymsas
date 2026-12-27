import assert from "node:assert/strict";
import test from "node:test";

import {
  monitorSessionExpiry,
  nextLocalCheck,
  parseSessionDeadlines,
  recordSessionStart,
  renewalDue,
  SESSION_ACTIVITY_PATH,
  SESSION_EXPIRY_KEY,
  sessionPhase,
} from "./session-expiry.ts";
import { SESSION_REVISION_COOKIE } from "./session-revision.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 11, 27, 9);

const deadlines = (idleAt, absoluteAt, confirmed = true) => ({ revision: "first", idleAt, absoluteAt, confirmed });

test("the warning opens two minutes before the earlier limit", () => {
  const idle = deadlines(START + HOUR, START + 8 * HOUR);
  assert.deepEqual(sessionPhase(idle, START + 58 * MINUTE - 1), { kind: "active" });
  assert.deepEqual(sessionPhase(idle, START + 58 * MINUTE), { kind: "warning", cause: "idle", endsAt: START + HOUR });
  assert.deepEqual(sessionPhase(idle, START + HOUR), { kind: "expired" });
  const absolute = deadlines(START + 2 * HOUR, START + HOUR);
  assert.deepEqual(sessionPhase(absolute, START + 59 * MINUTE), { kind: "warning", cause: "absolute", endsAt: START + HOUR });
  assert.deepEqual(sessionPhase(absolute, START + HOUR), { kind: "expired" });
});

test("renewal waits about five minutes and stops when only the absolute limit is left", () => {
  const idle = deadlines(START + HOUR, START + 8 * HOUR);
  assert.equal(renewalDue(idle, START + 5 * MINUTE), false);
  assert.equal(renewalDue(idle, START + 5 * MINUTE + 15_000), true);
  assert.equal(renewalDue(deadlines(START + HOUR, START + HOUR), START + 59 * MINUTE), false);
  assert.equal(renewalDue(deadlines(START + HOUR, START + 8 * HOUR, false), START), true);
});

test("a visible page checks its own clock within 30 seconds and a hidden page waits for the boundary", () => {
  const idle = deadlines(START + HOUR, START + 8 * HOUR);
  assert.equal(nextLocalCheck(idle, START, false), 30_000);
  assert.equal(nextLocalCheck(idle, START, true), 58 * MINUTE);
  assert.equal(nextLocalCheck(idle, START + HOUR - 1_000, false), 1_000);
});

test("stored limits are refused for another session, a wrong shape or an impossible time", () => {
  const stored = (value) => parseSessionDeadlines(JSON.stringify(value), "first", START);
  const valid = { revision: "first", idleAt: START + HOUR, absoluteAt: START + 8 * HOUR };
  assert.deepEqual(stored(valid), { ...valid, confirmed: true });
  assert.equal(stored({ ...valid, revision: "second" }), null);
  assert.equal(stored({ ...valid, idleAt: "soon" }), null);
  assert.equal(stored({ ...valid, idleAt: START + 3 * HOUR }), null);
  assert.equal(stored({ ...valid, absoluteAt: START + 12 * HOUR }), null);
  assert.equal(parseSessionDeadlines("{", "first", START), null);
  assert.equal(parseSessionDeadlines(null, "first", START), null);
});

function browser(t, { answer } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
  const stored = new Map();
  const requests = [];
  const saved = Object.fromEntries(["window", "document", "localStorage", "fetch"]
    .map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const define = (name, value) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  define("window", new EventTarget());
  define("document", Object.assign(new EventTarget(), { hidden: false, cookie: `${SESSION_REVISION_COOKIE}=first` }));
  define("localStorage", {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
  });
  const page = { answer: answer ?? (() => Response.json({ idleRemainingMs: HOUR, absoluteRemainingMs: 7 * HOUR })) };
  define("fetch", async (path, init) => {
    requests.push(`${init.method} ${path}`);
    return page.answer();
  });
  const monitors = [];
  t.after(() => {
    for (const monitor of monitors) monitor.stop();
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  return Object.assign(page, {
    stored,
    requests,
    open() {
      const phases = [];
      const monitor = monitorSessionExpiry((phase) => phases.push(phase));
      monitors.push(monitor);
      return { phases, monitor };
    },
    async input(name = "pointerdown", { trusted = true, repeat = false } = {}) {
      const event = new Event(name);
      Object.defineProperty(event, "isTrusted", { value: trusted });
      if (repeat) Object.defineProperty(event, "repeat", { value: true });
      window.dispatchEvent(event);
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
      await new Promise((resolve) => setImmediate(resolve));
    },
    storageChanged() {
      window.dispatchEvent(Object.assign(new Event("storage"), { key: SESSION_EXPIRY_KEY }));
    },
  });
}

test("an idle page sends nothing, warns, then ends", (t) => {
  const page = browser(t);
  recordSessionStart();
  const { phases } = page.open();
  for (let minute = 0; minute < 58; minute += 1) t.mock.timers.tick(MINUTE);
  assert.deepEqual(phases, [{ kind: "warning", cause: "idle", endsAt: START + HOUR }]);
  t.mock.timers.tick(MINUTE);
  t.mock.timers.tick(MINUTE);
  assert.deepEqual(phases.at(-1), { kind: "expired" });
  assert.deepEqual(page.requests, []);
});

test("real input renews at most once per five minutes", async (t) => {
  const page = browser(t);
  recordSessionStart();
  page.open();
  await page.input();
  t.mock.timers.tick(4 * MINUTE);
  await page.input("keydown");
  assert.deepEqual(page.requests, []);
  t.mock.timers.tick(2 * MINUTE);
  await page.input("wheel");
  await page.input("keydown");
  await page.input();
  assert.deepEqual(page.requests, [`POST ${SESSION_ACTIVITY_PATH}`]);
  assert.equal(JSON.parse(page.stored.get(SESSION_EXPIRY_KEY)).idleAt, START + 6 * MINUTE + HOUR);
});

test("scripted events and held keys never renew", async (t) => {
  const page = browser(t);
  recordSessionStart();
  page.open();
  t.mock.timers.tick(10 * MINUTE);
  await page.input("pointerdown", { trusted: false });
  await page.input("keydown", { repeat: true });
  assert.deepEqual(page.requests, []);
});

test("a remount without storage restores the original deadline without renewing", async (t) => {
  const page = browser(t, { answer: () => Response.json({ idleRemainingMs: MINUTE, absoluteRemainingMs: 7 * HOUR }) });
  recordSessionStart();
  const first = page.open();
  t.mock.timers.tick(59 * MINUTE);
  first.monitor.stop();
  page.stored.clear();
  const { phases } = page.open();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(phases, [{ kind: "checking" }, { kind: "warning", cause: "idle", endsAt: START + HOUR }]);
  t.mock.timers.tick(MINUTE);
  assert.deepEqual(phases.at(-1), { kind: "expired" });
  assert.deepEqual(page.requests, [`GET ${SESSION_ACTIVITY_PATH}`]);
});

test("unknown deadlines never expose the page when the server is unavailable", async (t) => {
  const page = browser(t, { answer: () => new Response(null, { status: 503 }) });
  const { phases } = page.open();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(phases, [{ kind: "checking" }, { kind: "expired" }]);
});

test("another tab's renewal closes the warning without a request", (t) => {
  const page = browser(t);
  recordSessionStart();
  const { phases } = page.open();
  t.mock.timers.setTime(START + 59 * MINUTE);
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(phases.at(-1).kind, "warning");
  page.stored.set(SESSION_EXPIRY_KEY, JSON.stringify({ revision: "first", idleAt: START + 119 * MINUTE, absoluteAt: START + 8 * HOUR }));
  page.storageChanged();
  assert.deepEqual(phases.at(-1), { kind: "active" });
  assert.deepEqual(page.requests, []);
});

test("input does not dismiss the warning and an explicit renewal does", async (t) => {
  const page = browser(t);
  recordSessionStart();
  const { phases, monitor } = page.open();
  t.mock.timers.setTime(START + 59 * MINUTE);
  await page.input();
  assert.equal(phases.at(-1).kind, "warning");
  assert.deepEqual(page.requests, []);
  assert.equal(await monitor.renew(), "renewed");
  assert.deepEqual(phases.at(-1), { kind: "active" });
});

for (const [name, wake] of [
  ["return to the tab", () => document.dispatchEvent(new Event("visibilitychange"))],
  ["window focus", () => window.dispatchEvent(new Event("focus"))],
  ["first click", (page) => page.input()],
]) {
  test(`after sleep, the ${name} ends an expired page before any request`, async (t) => {
    const page = browser(t);
    recordSessionStart();
    const { phases } = page.open();
    t.mock.timers.setTime(START + 3 * HOUR);
    await wake(page);
    assert.deepEqual(phases, [{ kind: "expired" }]);
    assert.deepEqual(page.requests, []);
  });
}

test("a new login replaces the limits of the previous session", (t) => {
  const page = browser(t);
  recordSessionStart();
  const { phases } = page.open();
  t.mock.timers.setTime(START + 90 * MINUTE);
  document.cookie = `${SESSION_REVISION_COOKIE}=second`;
  recordSessionStart();
  page.storageChanged();
  assert.deepEqual(phases, []);
});

test("a refused renewal ends the page and an outage keeps it with a delayed retry", async (t) => {
  const page = browser(t, { answer: () => new Response(null, { status: 503 }) });
  recordSessionStart();
  const { phases } = page.open();
  t.mock.timers.tick(6 * MINUTE);
  await page.input();
  await page.input();
  assert.equal(page.requests.length, 1);
  assert.deepEqual(phases, []);
  page.answer = () => new Response(null, { status: 401 });
  t.mock.timers.tick(31_000);
  await page.input();
  assert.equal(page.requests.length, 2);
  assert.deepEqual(phases, [{ kind: "expired" }]);
});

test("an answer for a previous login never ends or extends the new one", async (t) => {
  const page = browser(t, { answer: () => {
    document.cookie = `${SESSION_REVISION_COOKIE}=second`;
    return new Response(null, { status: 401 });
  } });
  recordSessionStart();
  const { phases, monitor } = page.open();
  assert.equal(await monitor.renew(), "failed");
  assert.deepEqual(phases, []);
  assert.equal(JSON.parse(page.stored.get(SESSION_EXPIRY_KEY)).revision, "first");
});

test("the page still ends when browser storage is blocked", async (t) => {
  const page = browser(t);
  localStorage.getItem = () => { throw new Error("blocked"); };
  localStorage.setItem = () => { throw new Error("blocked"); };
  const { phases } = page.open();
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.setTime(START + HOUR);
  window.dispatchEvent(new Event("focus"));
  assert.deepEqual(phases, [{ kind: "checking" }, { kind: "active" }, { kind: "expired" }]);
});
