import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import "../../../../test-support/page-render.mjs";
import { formatMad } from "../../../lib/format.ts";
import { finalPrice, paidPricesField, postedPriceChange, priceChangeRefusal, priceDecision, priceDifference } from "./price-change.ts";

const { PriceChangeField } = await import("../_components/price-change-field.tsx");
const { QuoteLines } = await import("../_components/quote-detail.tsx");
const REASON = "Famille du coach";
const decide = (price, reason = REASON) => priceDecision({ price, reason }, "300.00");
const words = (element) => renderToStaticMarkup(element).replace(/<[^>]+>/g, " ").replace(/[\s\u00a0]+/g, " ").trim();

test("without a changed price the normal one is collected", () => {
  assert.deepEqual(priceDecision(null, "300.00"), { ready: true, problem: null });
  assert.equal(finalPrice(priceDecision(null, "300.00"), "300.00"), "300.00");
});

test("a typed price is read the way it is written in Morocco and never as a thousand", () => {
  for (const [typed, price] of [["250", "250.00"], [" 250,5 ", "250.50"], ["250.05", "250.05"], ["1 250", "1250.00"], ["0250", "250.00"]]) {
    assert.deepEqual(decide(typed).change, { price, reason: REASON }, typed);
    assert.equal(finalPrice(decide(typed), "300.00"), price);
  }
  for (const typed of ["-50", "abc", "1.250", "250,", "12345678901"]) {
    assert.match(decide(typed).problem, /Écrivez un montant/, typed);
    assert.equal(decide(typed).ready, false);
  }
});

test("AC3 and AC7: zero, the same price or no reason cannot be sent, and the message is clear", () => {
  assert.deepEqual(decide("0"), { ready: false, problem: "Le prix final doit être au-dessus de 0 MAD." });
  assert.match(decide("300").problem, /est déjà le prix normal/);
  assert.deepEqual(decide(""), { ready: false, problem: null });
  for (const reason of ["", "   ", "x".repeat(501)]) {
    const { ready, change } = decide("250", reason);
    assert.deepEqual([ready, change], [false, undefined]);
  }
});

test("the difference is always calculated from the normal price", () => {
  assert.deepEqual(priceDifference(decide("250").paid), { lowered: true, amountMinor: "5000" });
  assert.deepEqual(priceDifference(decide("350").paid), { lowered: false, amountMinor: "5000" });
});

test("a posted price needs its reason and a payment in cash", () => {
  const data = (values) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(values)) form.set(key, value);
    return form;
  };
  const posted = { finalPrice: "250,5", priceReason: ` ${REASON} ` };
  assert.equal(postedPriceChange(data({}), "cash"), undefined);
  assert.deepEqual(postedPriceChange(data(posted), "cash"), { price: "250.50", reason: REASON });
  const long = `${"a".repeat(250)}\r\n${"b".repeat(249)}`;
  assert.equal(postedPriceChange(data({ ...posted, priceReason: long }), "cash").reason.length, 500, "a line break counts once, as in the field");
  assert.equal(postedPriceChange(data(posted), "later"), null);
  assert.equal(postedPriceChange(data({ finalPrice: "250" }), "cash"), null);
  assert.equal(postedPriceChange(data({ ...posted, priceReason: " " }), "cash"), null);
  assert.equal(postedPriceChange(data({ ...posted, finalPrice: "x" }), "cash"), null);
});

test("a receipt with two prices that do not match its amount is refused", () => {
  const priceChange = { originalMinor: "30000", finalMinor: "25000" };
  assert.deepEqual(paidPricesField(priceChange, "25000"), { priceChange });
  assert.deepEqual(paidPricesField(undefined, "25000"), {});
  for (const bad of ["x", { originalMinor: "30000" }, { ...priceChange, finalMinor: "20000" }, { originalMinor: "25000", finalMinor: "25000" }]) {
    assert.throws(() => paidPricesField(bad, "25000"), /Invalid changed price/);
  }
});

test("each refusal of the API has its own words", () => {
  assert.match(priceChangeRefusal({ code: "PRICE_CHANGE_INVALID" }, true), /au-dessus de 0 MAD/);
  assert.match(priceChangeRefusal({ code: "PRICE_CHANGE_REASON_REQUIRED" }, true), /motif/);
  assert.match(priceChangeRefusal({ failure: "forbidden" }, true), /prix modifié/);
  assert.equal(priceChangeRefusal({ failure: "forbidden" }, false), null);
});

test("the field starts closed, then asks for a price and a reason with labels a keyboard can reach", () => {
  const show = (draft, problem = null) => renderToStaticMarkup(createElement(PriceChangeField, { draft, onChange() {}, problem }));
  assert.match(show(null), /<button[^>]*type="button"[^>]*>Modifier le prix<\/button>/);
  assert.doesNotMatch(show(null), /<input|<textarea/);
  const open = show({ price: "0", reason: "" }, "Le prix final doit être au-dessus de 0 MAD.");
  for (const [, id] of open.matchAll(/<label[^>]*for="([^"]+)"/g)) assert.ok(open.includes(` id="${id}"`));
  const [input] = open.match(/<input[^>]*>/);
  const [reason] = open.match(/<textarea[^>]*>/);
  for (const attribute of ['aria-invalid="true"', 'name="finalPrice"', 'required=""']) assert.ok(input.includes(attribute), attribute);
  for (const attribute of ['name="priceReason"', 'required=""']) assert.ok(reason.includes(attribute), attribute);
  assert.match(open, /aria-live="polite"[^>]*>Le prix final doit être au-dessus de 0 MAD\./);
  assert.match(open, /Garder le prix normal/);
});

test("the detail to pay shows the normal price and the reduction or the supplement", () => {
  const quote = { version: "a".repeat(64), lines: [{ kind: "membership", label: "Mensuel", quantity: 1, amountMinor: "30000" }], totalMinor: "30000" };
  const plain = (text) => text.replace(/\u00a0/g, " ");
  const normal = plain(formatMad("30000"));
  const difference = plain(formatMad("5000"));
  assert.equal(words(createElement(QuoteLines, { quote, paid: decide("250").paid })), `Mensuel ${normal} Réduction −${difference}`);
  assert.equal(words(createElement(QuoteLines, { paid: decide("350").paid })), `Prix normal ${normal} Supplément ${difference}`);
  assert.equal(words(createElement(QuoteLines, { quote })), `Mensuel ${normal}`);
  assert.equal(words(createElement(QuoteLines, {})), "");
});
