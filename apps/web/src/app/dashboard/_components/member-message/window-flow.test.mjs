import assert from "node:assert/strict";
import test from "node:test";

import { CHECK_TIMEOUT_MS, createWhatsappOpener, popupFeatures } from "./window-flow.ts";

const PHONE = "+212612345678";

function setup({ answer = { result: "ready", phone: PHONE }, target, blocked = false, isCurrent = () => true } = {}) {
  const opened = [];
  const checks = [];
  const opener = createWhatsappOpener();
  const gate = Promise.withResolvers();
  const click = () => opener.open({
    message: "Salut 💪\nسلام",
    openWindow() {
      const page = target ?? { opener: "gymtrack", closed: false, urls: [], close() { this.closed = true; }, location: { replace: (url) => page.urls.push(url) } };
      opened.push(page);
      return blocked ? null : page;
    },
    check(signal) {
      checks.push(signal);
      return gate.promise.then(() => {
        if (answer instanceof Error) throw answer;
        return answer;
      });
    },
    isCurrent,
  });
  return { opener, click, opened, checks, release: () => gate.resolve() };
}

test("the empty window opens on the click and goes to WhatsApp only after a good answer", async () => {
  const { click, opened, release } = setup();
  const result = click();
  assert.equal(opened.length, 1, "the window opens before the answer");
  assert.equal(opened[0].opener, null);
  assert.deepEqual(opened[0].urls, []);
  release();
  assert.deepEqual(await result, { kind: "opened" });
  assert.equal(opened[0].urls.length, 1);
  assert.equal(new URL(opened[0].urls[0]).searchParams.get("text"), "Salut 💪\nسلام");
  assert.equal(opened[0].closed, false);
});

test("every other answer closes the empty window", async () => {
  for (const outcome of [
    { result: "phone-changed", phone: "+212600000009" }, { result: "details-hidden" },
    { result: "details-changed", phone: PHONE, details: { purpose: "receipt", status: "cancelled", startDate: "2026-12-01", endDate: "2026-12-31" } },
    { result: "denied", reason: "access" }, { result: "unavailable" },
  ]) {
    const { click, opened, release } = setup({ answer: outcome });
    release();
    assert.deepEqual(await click(), { kind: "refused", outcome });
    assert.equal(opened[0].closed, true, outcome.result);
    assert.deepEqual(opened[0].urls, []);
  }
  const lost = setup({ answer: new Error("offline") });
  lost.release();
  assert.deepEqual(await lost.click(), { kind: "refused", outcome: { result: "unavailable" } });
  assert.equal(lost.opened[0].closed, true);
  const unusable = setup({ answer: { result: "ready", phone: "123" } });
  unusable.release();
  assert.deepEqual(await unusable.click(), { kind: "refused", outcome: { result: "phone-changed", phone: "123" } });
});

test("a blocked window still checks, then gives a link to the checked phone", async () => {
  const { click, checks, release } = setup({ blocked: true, answer: { result: "ready", phone: "+212600000009" } });
  release();
  const result = await click();
  assert.equal(result.kind, "blocked");
  assert.match(result.href, /\/212600000009\?text=/);
  assert.equal(checks.length, 1);
  const refused = setup({ blocked: true, answer: { result: "details-hidden" } });
  refused.release();
  assert.equal((await refused.click()).kind, "refused");
});

test("a double click opens one window and makes one check, and a later click works again", async () => {
  const { click, opened, checks, release } = setup();
  const first = click();
  assert.deepEqual(await click(), { kind: "ignored" });
  release();
  assert.equal((await first).kind, "opened");
  assert.deepEqual([opened.length, checks.length], [1, 1]);
  assert.equal((await click()).kind, "opened");
  assert.equal(opened.length, 2);
});

test("closing the popup or changing the session closes the window and ignores the answer", async () => {
  const closed = setup();
  const pending = closed.click();
  closed.opener.cancel();
  assert.equal(closed.opened[0].closed, true, "the window closes at once");
  assert.equal(closed.checks[0].aborted, true);
  closed.release();
  assert.deepEqual(await pending, { kind: "ignored" });
  assert.deepEqual(closed.opened[0].urls, []);

  const other = setup({ isCurrent: () => false });
  other.release();
  assert.deepEqual(await other.click(), { kind: "ignored" });
  assert.equal(other.opened[0].closed, true);
  assert.deepEqual(other.opened[0].urls, []);
});

test("a check that never answers stops, closes the window and can be tried again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = { opener: null, closed: false, close() { this.closed = true; }, location: { replace: () => assert.fail("nothing opens") } };
  const opener = createWhatsappOpener();
  const attempt = () => opener.open({
    message: "Salut",
    openWindow: () => page,
    check: (signal) => new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(signal.reason)); }),
    isCurrent: () => true,
  });
  const result = attempt();
  t.mock.timers.tick(CHECK_TIMEOUT_MS - 1);
  assert.equal(page.closed, false);
  t.mock.timers.tick(1);
  assert.deepEqual(await result, { kind: "refused", outcome: { result: "unavailable" } });
  assert.equal(page.closed, true);
  page.closed = false;
  const again = attempt();
  t.mock.timers.tick(CHECK_TIMEOUT_MS);
  assert.equal((await again).kind, "refused", "a later click is not ignored");
});

test("a window closed by the person during the check is not called blocked", async () => {
  const { click, opened, release } = setup();
  const result = click();
  opened[0].close();
  release();
  assert.deepEqual(await result, { kind: "closed" });
});

test("the window is centered on the browser and never larger than it", () => {
  assert.equal(popupFeatures({ left: 100, top: 40, width: 1600, height: 900 }), "popup=yes,width=1000,height=760,left=400,top=110");
  assert.equal(popupFeatures({ left: 0, top: 0, width: 800, height: 600 }), "popup=yes,width=800,height=600,left=0,top=0");
});
