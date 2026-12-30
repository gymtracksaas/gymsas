import test from "node:test";
import assert from "node:assert/strict";

import { dayAfter, parseQuote, parseQuoteChange, quoteField, quoteLineLabel } from "./quote.ts";

const version = "a".repeat(64);
const line = { kind: "membership", label: "Mensuel", quantity: 1, amountMinor: "20000" };
const quote = { version, lines: [line], totalMinor: "20000" };
const siteId = "00000000-0000-4000-8000-000000000002";

test("the web shows the lines and the total of the API and calculates nothing", () => {
  assert.deepEqual(parseQuote({ ...quote, lines: [{ ...line, unitMinor: "20000" }] }), quote);
  const discounted = { ...quote, lines: [line, { kind: "discount", label: "Offre", quantity: 1, amountMinor: "-3000" }], totalMinor: "17000" };
  assert.deepEqual(parseQuote(discounted), discounted);
});

test("an answer from the previous API has no quote", () => {
  assert.deepEqual(quoteField(undefined), {});
  assert.deepEqual(quoteField(null), {});
  assert.equal(parseQuoteChange({ id: siteId }), null);
});

test("an unreadable quote is refused", () => {
  for (const bad of [
    null, {}, { ...quote, version: "short" }, { ...quote, lines: [] }, { ...quote, totalMinor: "-1" }, { ...quote, totalMinor: "200.00" },
    { ...quote, lines: [{ ...line, quantity: 0 }] }, { ...quote, lines: [{ ...line, amountMinor: 20000 }] },
  ]) assert.throws(() => parseQuote(bad), /Invalid quote/);
  const change = { siteId, startDate: "2026-12-01", endDate: "2026-12-31", quote };
  assert.deepEqual(parseQuoteChange({ quoteChanged: change }), change);
  assert.throws(() => parseQuoteChange({ quoteChanged: { ...change, endDate: "2026-11-30" } }), /Invalid quote change/);
});

test("a line names its plan and its quantity", () => {
  assert.equal(quoteLineLabel(line), "Mensuel");
  assert.equal(quoteLineLabel({ ...line, label: null }), "Abonnement");
  assert.equal(quoteLineLabel({ ...line, quantity: 2 }), "Mensuel × 2");
  assert.equal(dayAfter("2026-12-31"), "2027-01-01");
});
