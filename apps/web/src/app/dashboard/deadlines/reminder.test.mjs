import test from "node:test";
import assert from "node:assert/strict";

import { reminderHref, reminderText } from "./reminder.ts";

const NAME = "Amina Idrissi";
const DATE = "2026-11-30";

test("the expiring reminder names the member and the end date", () => {
  const text = reminderText(NAME, DATE, "expiring");
  assert.match(text, /Amina Idrissi/);
  assert.match(text, /30\/11\/2026/);
  assert.match(text, /se termine/, "an expiring membership is not called expired");
});

test("the expired reminder says the subscription has expired", () => {
  const text = reminderText(NAME, DATE, "expired");
  assert.match(text, /a expiré le 30\/11\/2026/);
});

test("an overdue reminder asks for the payment due that day, not the subscription end", () => {
  const text = reminderText(NAME, DATE, "overdue");
  assert.match(text, /règlement/);
  assert.match(text, /dû le 30\/11\/2026/);
  assert.doesNotMatch(text, /abonnement (Gymtrack )?(a expiré|se termine)/,
    "an overdue row's date is a due date, never an expiry");
  assert.doesNotMatch(reminderText(NAME, DATE, "expiring"), /règlement/);
  assert.doesNotMatch(reminderText(NAME, DATE, "expired"), /règlement/);
});

test("an invalid reminder input yields no text and no link", () => {
  assert.equal(reminderText("", DATE, "expired"), "");
  assert.equal(reminderText(NAME, "30/11/2026", "expired"), "", "the contract date shape is required");
  assert.equal(reminderHref("0612345678", "", DATE, "expired"), "");
  assert.equal(reminderHref(null, NAME, DATE, "expired"), "");
  assert.equal(reminderHref("not a phone", NAME, DATE, "expired"), "");
});

test("the reminder link targets wa.me with a Moroccan prefix and the encoded message", () => {
  const href = reminderHref("0612345678", NAME, DATE, "expired");
  assert.match(href, /^https:\/\/wa\.me\/212612345678\?text=/);
  const encoded = new URL(href).searchParams.get("text");
  assert.equal(encoded, reminderText(NAME, DATE, "expired"), "the pre-filled message is exactly the copyable text");
});

test("an international Moroccan number keeps its 212 prefix once", () => {
  assert.match(reminderHref("+212612345678", NAME, DATE, "expiring"), /^https:\/\/wa\.me\/212612345678\?text=/);
  assert.match(reminderHref("212612345678", NAME, DATE, "expiring"), /^https:\/\/wa\.me\/212612345678\?text=/);
});
