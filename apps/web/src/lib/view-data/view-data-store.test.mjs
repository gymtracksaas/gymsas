import test from "node:test";
import assert from "node:assert/strict";

import {
  createViewDataStore,
  ViewDataResetError,
  ViewDataSupersededError,
  viewDataKey,
} from "./view-data-store.ts";

const FIVE_MINUTES = 300_000;
const scope = (overrides = {}) => ({
  sessionRevision: "rev-1",
  organizationId: "11111111-1111-4111-8111-111111111111",
  accessFingerprint: "A".repeat(43),
  ...overrides,
});
const filters = { isActive: true, limit: 100 };
const settle = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function clock(start = 1_000) {
  let current = start;
  return { now: () => current, advance: (ms) => { current += ms; } };
}

function counting(value = "options") {
  const loads = [];
  const load = (signal) => {
    const gate = deferred();
    loads.push({ ...gate, signal });
    return gate.promise.then(() => value);
  };
  return { loads, load };
}

const request = (overrides) => ({
  scope: scope(),
  resource: "plan-options",
  filters,
  freshForMs: FIVE_MINUTES,
  guard: (value) => value !== undefined,
  ...overrides,
});

test("equivalent pending reads share one load and a completed read is reused while fresh", async () => {
  const store = createViewDataStore();
  const { loads, load } = counting();
  const first = store.read(request({ load }));
  const second = store.read(request({ load }));
  assert.equal(loads.length, 1);
  loads[0].resolve();
  const [one, two] = await Promise.all([first, second]);
  assert.deepEqual([one.data, two.data, one.reused, two.reused], ["options", "options", false, false]);
  const third = await store.read(request({ load }));
  assert.equal(third.reused, true);
  assert.equal(loads.length, 1);
  assert.deepEqual(store.stats(), { entries: 1, pending: 0 });
});

test("filter order does not split keys and sensitive or invalid filters are refused", () => {
  const base = viewDataKey(scope(), "plan-options", { limit: 100, isActive: true });
  assert.equal(viewDataKey(scope(), "plan-options", { isActive: true, limit: 100 }), base);
  for (const name of ["pin", "cashPin", "token", "email", "phone", "password", "memberName", "cashCode"]) {
    assert.throws(() => viewDataKey(scope(), "plan-options", { [name]: "x" }), TypeError, name);
  }
  assert.throws(() => viewDataKey(scope(), "plan-options", { limit: Number.NaN }), TypeError);
});

test("session, organization, actor and permission changes never share an entry", async () => {
  const store = createViewDataStore();
  const variants = [
    scope(),
    scope({ sessionRevision: "rev-2" }),
    scope({ sessionRevision: null }),
    scope({ organizationId: "22222222-2222-4222-8222-222222222222" }),
    scope({ accessFingerprint: "B".repeat(43) }),
  ];
  let loads = 0;
  for (const variant of variants) {
    const result = await store.read(request({ scope: variant, load: async () => `load-${++loads}` }));
    assert.equal(result.reused, false);
  }
  assert.equal(loads, variants.length);
  const same = await store.read(request({ scope: scope({ organizationId: scope().organizationId.toUpperCase() }), load: async () => "never" }));
  assert.deepEqual([same.reused, same.data], [true, "load-1"]);
});

test("a rejected read is not cached, does not poison pending state and can be retried", async () => {
  const store = createViewDataStore();
  const failing = store.read(request({ load: () => Promise.reject(new Error("offline")) }));
  await assert.rejects(failing, /offline/);
  assert.deepEqual(store.stats(), { entries: 0, pending: 0 });
  const retried = await store.read(request({ load: async () => "recovered" }));
  assert.deepEqual([retried.data, retried.reused], ["recovered", false]);
});

test("every consumer of a shared failing read sees the failure and the next read starts fresh", async () => {
  const store = createViewDataStore();
  const gate = deferred();
  const load = () => gate.promise;
  const first = store.read(request({ load }));
  const second = store.read(request({ load }));
  gate.reject(new Error("network"));
  await Promise.all([assert.rejects(first, /network/), assert.rejects(second, /network/)]);
  const next = await store.read(request({ load: async () => "ok" }));
  assert.equal(next.data, "ok");
});

test("a consumer cancelling its own read does not cancel another consumer", async () => {
  const store = createViewDataStore();
  const { loads, load } = counting();
  const cancelled = new AbortController();
  const first = store.read(request({ load, signal: cancelled.signal }));
  const second = store.read(request({ load }));
  cancelled.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(loads[0].signal.aborted, false);
  loads[0].resolve();
  assert.equal((await second).data, "options");
  assert.equal(loads.length, 1);
});

test("the shared load aborts only when its last consumer cancels and is not stored", async () => {
  const store = createViewDataStore();
  const { loads, load } = counting();
  const one = new AbortController();
  const two = new AbortController();
  const first = store.read(request({ load, signal: one.signal }));
  const second = store.read(request({ load, signal: two.signal }));
  one.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(loads[0].signal.aborted, false);
  two.abort();
  await assert.rejects(second, { name: "AbortError" });
  assert.equal(loads[0].signal.aborted, true);
  loads[0].resolve();
  await settle();
  assert.deepEqual(store.stats(), { entries: 0, pending: 0 });
  const already = new AbortController();
  already.abort();
  await assert.rejects(store.read(request({ load, signal: already.signal })), { name: "AbortError" });
  assert.equal(loads.length, 1);
});

test("freshness expiry only marks an entry stale: the next read loads and no timer loads for it", async () => {
  const time = clock();
  const store = createViewDataStore({ now: time.now });
  let loads = 0;
  const load = async () => `price-${++loads}`;
  await store.read(request({ load }));
  time.advance(FIVE_MINUTES - 1);
  assert.equal((await store.read(request({ load }))).data, "price-1");
  time.advance(1);
  assert.equal(loads, 1, "expiry alone starts no request");
  const refreshed = await store.read(request({ load }));
  assert.deepEqual([refreshed.data, refreshed.reused, loads], ["price-2", false, 2]);
});

test("a zero freshness budget coalesces pending reads but never reuses the result", async () => {
  const store = createViewDataStore();
  let loads = 0;
  const load = async () => ++loads;
  await store.read(request({ load, freshForMs: 0 }));
  await store.read(request({ load, freshForMs: 0 }));
  assert.equal(loads, 2);
  assert.equal(store.stats().entries, 0);
});

test("an invalidation removes only the affected resource and refetches on the next read", async () => {
  const store = createViewDataStore();
  let plans = 0;
  let roles = 0;
  const readPlans = () => store.read(request({ load: async () => `plans-${++plans}` }));
  const readRoles = () => store.read(request({ resource: "role-options", load: async () => `roles-${++roles}` }));
  await readPlans();
  await readRoles();
  store.invalidate("plan-changed");
  assert.equal(store.stats().entries, 1);
  assert.deepEqual([(await readRoles()).reused, (await readPlans()).data], [true, "plans-2"]);
  store.invalidate("role-changed");
  assert.deepEqual([(await readRoles()).data, (await readPlans()).reused], ["roles-2", true]);
});

test("a read completing after an invalidation is aborted, ignored and consumers receive a fresh load", async () => {
  const store = createViewDataStore();
  const { loads, load } = counting("old-price");
  const inFlight = store.read(request({ load }));
  store.invalidate("plan-changed");
  assert.equal(loads[0].signal.aborted, true, "the superseded load is aborted");
  loads[0].resolve();
  await settle();
  assert.equal(store.stats().entries, 0, "the stale completion was not stored");
  assert.equal(loads.length, 2, "the consumer starts one fresh load");
  loads[1].resolve();
  const result = await inFlight;
  assert.deepEqual([result.data, result.reused], ["old-price", false]);
  assert.equal(store.stats().entries, 1);
});

test("a superseded load that rejects when aborted retries transparently", async () => {
  const store = createViewDataStore();
  const firstGate = deferred();
  let calls = 0;
  const load = (signal) => {
    calls++;
    if (calls === 1) {
      signal.addEventListener("abort", () => firstGate.reject(new DOMException("aborted", "AbortError")), { once: true });
      return firstGate.promise;
    }
    return Promise.resolve("fresh-price");
  };
  const inFlight = store.read(request({ load }));
  store.invalidate("plan-changed");
  const result = await inFlight;
  assert.deepEqual([result.data, result.reused, calls], ["fresh-price", false, 2]);
});

test("caller-supplied fetchedAt bounds freshness and clamps future timestamps", async () => {
  const time = clock(500_000);
  const store = createViewDataStore({ now: time.now });
  const expired = await store.read(request({ fetchedAt: time.now() - FIVE_MINUTES, load: async () => "stale" }));
  assert.deepEqual([expired.fetchedAt, expired.reused], [time.now() - FIVE_MINUTES, false]);
  assert.equal(store.stats().entries, 0, "already-expired seed is not stored");

  const aged = await store.read(request({ fetchedAt: time.now() - 200_000, load: async () => "aged" }));
  assert.equal(aged.fetchedAt, 300_000);
  time.advance(99_999);
  assert.equal((await store.read(request({ load: async () => "never" }))).data, "aged");
  time.advance(1);
  assert.equal((await store.read(request({ load: async () => "reloaded" }))).data, "reloaded");

  const clamped = await store.read(request({ resource: "role-options", fetchedAt: time.now() + 60_000, load: async () => "roles" }));
  assert.equal(clamped.fetchedAt, time.now());
});

test("repeated invalidations during one read end with an explicit superseded error", async () => {
  const store = createViewDataStore();
  const { loads, load } = counting();
  const inFlight = store.read(request({ load }));
  const rejected = assert.rejects(inFlight, ViewDataSupersededError);
  for (let index = 0; index < 3; index++) {
    store.invalidate("plan-changed");
    loads[index].resolve();
    await settle();
  }
  await rejected;
  assert.equal(store.stats().entries, 0);
});

test("an invalidation does not disturb a pending read of another resource", async () => {
  const store = createViewDataStore();
  const { loads, load } = counting("roles");
  const inFlight = store.read(request({ resource: "role-options", load }));
  store.invalidate("plan-changed");
  loads[0].resolve();
  assert.equal((await inFlight).data, "roles");
  assert.equal(loads.length, 1);
  assert.equal(store.stats().entries, 1);
});

test("reset purges entries and fails pending reads without storing late completions", async () => {
  const store = createViewDataStore();
  await store.read(request({ load: async () => "cached" }));
  const { loads, load } = counting("late");
  const inFlight = store.read(request({ resource: "role-options", load }));
  store.reset();
  assert.deepEqual(store.stats(), { entries: 0, pending: 0 });
  assert.equal(loads[0].signal.aborted, true);
  loads[0].resolve();
  await assert.rejects(inFlight, ViewDataResetError);
  assert.deepEqual(store.stats(), { entries: 0, pending: 0 });
  const afterReset = await store.read(request({ load: async () => "fresh" }));
  assert.deepEqual([afterReset.data, afterReset.reused], ["fresh", false]);
});

test("a rejected load after reset reports the reset instead of a cancellation", async () => {
  const store = createViewDataStore();
  const gate = deferred();
  const inFlight = store.read(request({ load: () => gate.promise }));
  store.reset();
  gate.reject(new DOMException("aborted", "AbortError"));
  await assert.rejects(inFlight, ViewDataResetError);
});

test("memory stays bounded and evicts the least recently used entry", async () => {
  const store = createViewDataStore({ maxEntries: 2 });
  const read = (organizationId, load) => store.read(request({ scope: scope({ organizationId }), load }));
  await read("a", async () => "a");
  await read("b", async () => "b");
  assert.equal((await read("a", async () => "never")).reused, true);
  await read("c", async () => "c");
  assert.equal(store.stats().entries, 2);
  assert.equal((await read("b", async () => "b-again")).reused, false, "b was least recently used");
  assert.equal((await read("a", async () => "a-again")).reused, false, "a was evicted by b");
  assert.equal(store.stats().entries, 2);
  assert.throws(() => createViewDataStore({ maxEntries: 0 }), RangeError);
});

test("pending reads of many keys are removed once settled", async () => {
  const store = createViewDataStore({ maxEntries: 1 });
  await Promise.all(Array.from({ length: 20 }, (_, index) => store.read(request({
    scope: scope({ organizationId: `org-${index}` }),
    load: async () => index,
  }))));
  assert.deepEqual(store.stats(), { entries: 1, pending: 0 });
});

test("a cached or shared value that fails the caller guard is never returned", async () => {
  const store = createViewDataStore();
  const strings = (value) => typeof value === "string";
  await store.read(request({ load: async () => "options", guard: strings }));
  const numbers = (value) => typeof value === "number";
  const replaced = await store.read(request({ load: async () => 7, guard: numbers }));
  assert.deepEqual([replaced.data, replaced.reused], [7, false]);
  const gate = deferred();
  const first = store.read(request({ resource: "role-options", load: () => gate.promise, guard: strings }));
  const second = store.read(request({ resource: "role-options", load: async () => "never", guard: numbers }));
  gate.resolve("roles");
  assert.equal((await first).data, "roles");
  await assert.rejects(second, TypeError);
});
