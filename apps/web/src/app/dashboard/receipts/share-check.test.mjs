import assert from "node:assert/strict";
import test from "node:test";

import { createWhatsappOpener } from "../_components/member-message/window-flow.ts";
import { parseDetailedReceipt } from "./contracts.ts";
import { openCheckedReceipt, refusedNotice } from "./share-check.ts";

const id = "00000000-0000-4000-8000-000000000001";
const PHONE = "+212612345678";
const receipt = parseDetailedReceipt({
  receiptNumber: "100", memberId: id, paymentId: id, memberName: "Salma", memberCode: "100", gymName: "Atlas", siteName: "Casa", collectorName: "Karim",
  planName: "Mensuel", periodStart: "2026-12-01", periodEnd: "2026-12-31", membershipFree: false, membershipPaid: true, namesCopiedOn: null,
  amountMinor: "30000", recordedAt: "2026-12-30T12:00:00Z", receivedAt: "2026-12-30T12:00:00Z", timezone: "Africa/Casablanca",
  cancelledAt: null, replacementNumber: null, phone: PHONE,
  lines: [{ kind: "membership", label: "Mensuel", quantity: 1, unitMinor: "30000", amountMinor: "30000", startsOn: null, endsOn: null }],
});

async function click(read, isCurrent = () => true) {
  const page = { opener: "gymtrack", closed: false, urls: [], close() { this.closed = true; }, location: { replace: (url) => page.urls.push(url) } };
  const answer = await openCheckedReceipt({ opener: createWhatsappOpener(), shown: receipt, message: "Reçu 100", openWindow: () => page, read, isCurrent });
  return { ...answer, page };
}

test("an unchanged receipt opens WhatsApp with the phone of the fresh answer", async () => {
  const { result, page } = await click(async () => ({ result: "ready", receipt: { ...receipt, phone: "0612345678" } }));
  assert.equal(result.kind, "opened");
  assert.match(page.urls[0], /^https:\/\/wa\.me\/212612345678\?text=/);
});

test("a changed phone or receipt opens nothing and gives the new state", async () => {
  for (const [change, kind] of [
    [{ phone: "+212600000009" }, "phone-changed"], [{ phone: null }, "phone-changed"],
    [{ cancelledAt: "2026-12-31T09:00:00Z" }, "details-changed"],
    [{ cancelledAt: "2026-12-31T09:00:00Z", replacementNumber: "101" }, "details-changed"],
  ]) {
    const next = { ...receipt, ...change };
    const { result, latest, page } = await click(async () => ({ result: "ready", receipt: next }));
    assert.equal(result.kind, "refused");
    assert.equal(result.outcome.result, kind);
    assert.deepEqual(latest, next);
    assert.deepEqual([page.urls, page.closed], [[], true]);
    assert.match(refusedNotice(result.outcome), /WhatsApp n’a pas été ouvert/);
  }
});

test("lost access, an ended session and a failed request open nothing", async () => {
  for (const [read, notice] of [
    [async () => ({ result: "denied", reason: "access" }), /plus accessible/],
    [async () => ({ result: "denied", reason: "session" }), /session est terminée/],
    [async () => ({ result: "unavailable" }), /Vérification impossible/],
    [async () => { throw new Error("offline"); }, /Vérification impossible/],
  ]) {
    const { result, latest, page } = await click(read);
    assert.equal(result.kind, "refused");
    assert.match(refusedNotice(result.outcome), notice);
    assert.equal(latest, null);
    assert.deepEqual([page.urls, page.closed], [[], true]);
  }
  const changed = await click(async () => ({ result: "ready", receipt }), () => false);
  assert.equal(changed.result.kind, "ignored");
  assert.deepEqual([changed.page.urls, changed.page.closed], [[], true]);
});

test("a check without an answer stops after its time limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const waiting = click(() => new Promise(() => {}));
  t.mock.timers.tick(15_000);
  const { result, page } = await waiting;
  assert.equal(result.outcome.result, "unavailable");
  assert.equal(page.closed, true);
});
