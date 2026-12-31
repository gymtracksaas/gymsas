import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import "../../../../test-support/page-render.mjs";
import { parseMembershipChanged } from "./membership-creation.ts";
import { offersField, onlyOffersChanged, postedOffer, sameOffers, selectOffer } from "./offers.ts";

const { OfferChoiceField } = await import("../_components/offer-choice.tsx");
const { extrasSubmitLabel, InsuranceChoice } = await import("../_components/insurance-choice.tsx");
const { MembershipChangedNotice } = await import("../_components/quote-detail.tsx");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const quote = (totalMinor, letter) => ({
  version: letter.repeat(64), lines: [{ kind: "membership", label: "Mensuel", quantity: 1, amountMinor: totalMinor }], totalMinor,
});
const best = { id: id(1), name: "Rentrée", endsOn: "2026-12-31", priceMinor: "15000", quote: quote("15000", "a") };
const second = { id: id(2), name: "Étudiants", endsOn: null, priceMinor: "18000", quote: quote("18000", "b") };
const plan = { quote: quote("20000", "c"), offers: [best, second] };
const change = { planId: id(9), planName: "Mensuel", price: "200.00", startDate: "2026-11-01", endDate: "2026-11-30", planActive: true };
const words = (element) => renderToStaticMarkup(element).replace(/<[^>]+>/g, " ").replace(/[\s\u00a0]+/g, " ").trim();
const field = (props) => createElement(OfferChoiceField, { canChangePrice: false, normalPrice: "200.00", offer: best, offers: [best, second], onPick() {}, ...props });

test("the best offer is selected until staff pick another one or none", () => {
  assert.deepEqual(selectOffer(plan, null, undefined), { offers: [best, second], offer: best, quote: best.quote });
  assert.deepEqual(selectOffer(plan, null, second.id).quote, second.quote);
  assert.deepEqual(selectOffer(plan, null, null), { offers: [best, second], offer: null, quote: plan.quote });
  assert.deepEqual(selectOffer({ quote: plan.quote }, null, undefined), { offers: [], offer: null, quote: plan.quote });
  assert.deepEqual(selectOffer(undefined, null, undefined), { offers: [], offer: null, quote: undefined });
});

test("after a change the total confirmed by the API is shown, never an offer nobody chose", () => {
  const normal = quote("20000", "d");
  const ended = selectOffer(plan, { quote: normal, offerId: null, offers: [second] }, undefined);
  assert.deepEqual(ended, { offers: [second], offer: null, quote: normal });
  const kept = selectOffer(plan, { quote: second.quote, offerId: second.id, offers: [second] }, undefined);
  assert.deepEqual([kept.offer, kept.quote], [second, second.quote]);
  assert.equal(selectOffer(plan, { quote: normal }, best.id).offer, null, "an offer that left the list is not sent");
  const reduced = selectOffer(plan, { quote: second.quote, offerId: second.id, offers: [second] }, null);
  assert.deepEqual([reduced.offer, reduced.quote], [null, undefined], "the reduced total is never shown as the normal one");
});

test("an unreadable offer is refused", () => {
  assert.deepEqual(offersField(undefined), {});
  assert.deepEqual(offersField([best]), { offers: [best] });
  for (const wrong of [{}, [null], [{ ...best, id: "1" }], [{ ...best, name: " " }], [{ ...best, endsOn: "2026-02-30" }], [{ ...best, priceMinor: "14000" }], [{ ...best, quote: null }]]) {
    assert.throws(() => offersField(wrong), JSON.stringify(wrong));
  }
});

test("a posted offer needs its version and excludes a changed price", () => {
  const data = (values) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(values)) form.set(key, value);
    return form;
  };
  const posted = { offerId: best.id, quoteVersion: best.quote.version };
  assert.equal(postedOffer(data({})), undefined);
  assert.equal(postedOffer(data({ offerId: "" })), undefined);
  assert.equal(postedOffer(data(posted)), best.id);
  for (const wrong of [{ offerId: "x" }, { quoteVersion: "" }, { finalPrice: "100" }]) assert.equal(postedOffer(data({ ...posted, ...wrong })), null);
});

test("two lists are the same only with the same offers and totals in the same order", () => {
  assert.equal(sameOffers(undefined, []), true);
  assert.equal(sameOffers([best, second], [{ ...best }, second]), true);
  for (const other of [[best], [second, best], [{ ...best, quote: quote("15000", "e") }, second]]) assert.equal(sameOffers([best, second], other), false);
});

test("a changed membership carries the offer in force and the ones left", () => {
  assert.deepEqual(parseMembershipChanged(change), change);
  const answer = { ...change, quote: second.quote, offerId: second.id, offers: [second] };
  assert.deepEqual(parseMembershipChanged(answer), answer);
  assert.equal(parseMembershipChanged({ ...change, offerId: null }).offerId, null);
  assert.throws(() => parseMembershipChanged({ ...change, offerId: "x" }));
});

test("the choice names each offer, its price and its last day, for a mouse or a keyboard", () => {
  const html = renderToStaticMarkup(field());
  const radios = html.match(/<input[^>]*type="radio"[^>]*>/g);
  assert.equal(radios.length, 3);
  assert.deepEqual(radios.map((radio) => radio.includes("checked")), [true, false, false]);
  assert.equal(new Set(radios.map((radio) => radio.match(/name="([^"]+)"/)[1])).size, 1);
  assert.match(html, /<legend[^>]*>Promotion<\/legend>/);
  const text = words(field());
  assert.match(text, /Rentrée Meilleur prix 150,00 MAD au lieu de .*Jusqu’au 31\/12\/2026 inclus Étudiants 180,00 MAD/);
  assert.match(text, /Sans promotion/);
  assert.doesNotMatch(text, /autre prix/);
  assert.match(words(field({ canChangePrice: true })), /Pour écrire un autre prix, choisissez « Sans promotion »/);
  assert.equal(renderToStaticMarkup(field({ offers: [], offer: null })), "");
});

test("only a new list of offers counts as a changed offer", () => {
  const seen = { name: "Mensuel", price: "200.00", offers: [best, second] };
  assert.equal(onlyOffersChanged({ ...change, offers: [second] }, seen), true);
  for (const other of [{ offers: [best, second] }, { offers: [second], price: "210.00" }, { offers: [second], planActive: false }, { offers: [second], planName: "Autre" }]) {
    assert.equal(onlyOffersChanged({ ...change, ...other }, seen), false, JSON.stringify(other));
  }
  assert.equal(onlyOffersChanged({ ...change, offers: [second] }, null), false);
});

test("the notice says whether the offer or the plan changed", () => {
  assert.match(words(createElement(MembershipChangedNotice, { change, offerOnly: true })), /La promotion a changé pendant la saisie\./);
  assert.match(words(createElement(MembershipChangedNotice, { change })), /La formule a changé pendant la saisie\./);
  assert.match(words(createElement(MembershipChangedNotice, { change, total: "987.00" })), /Prix actuel : 987,00\sMAD/, "the notice follows the offer that staff select after it");
});

test("an insurance quote keeps the chosen promotion and says what is added", () => {
  const insured = { ...change, quote: second.quote, offerId: second.id, offers: [best, second], insuranceConfirmation: { version: "x" } };
  assert.deepEqual(selectOffer(plan, insured, undefined), { offers: [best, second], offer: second, quote: second.quote });
  const text = words(createElement(MembershipChangedNotice, { change: insured }));
  assert.match(text, /Une assurance est proposée avec cet abonnement\. Rien n’a été enregistré\./);
  assert.doesNotMatch(text, /a changé pendant la saisie/);
});

test("the insurance total is hidden once the payment or the price changed after the quote", () => {
  const current = { insurance: { required: true, selected: true, kind: "yearly", priceMinor: "10000", startsOn: "2026-12-01", endsOn: "2027-11-30" },
    quote: { version: "x", totalMinor: "25000", lines: [] }, version: "x" };
  const fee = { choices: [], quantities: {}, totalMinor: "0", selected: false, pick() {} };
  const choice = (outdated, more = {}) => ({ current, outdated, basis: { payment: "cash", amount: "150.00" }, fee, insuranceSelected: true, selected: true, pick() {}, ...more });
  const shown = (outdated) => words(createElement(InsuranceChoice, { canCollect: true, choice: choice(outdated) }));
  assert.match(shown(false), /À encaisser maintenant : 250,00\sMAD/);
  assert.match(shown(true), /le total sera recalculé avant l’encaissement/);
  assert.doesNotMatch(shown(true), /250,00/);
  const casier = { id: id(7), name: "Casier", priceMinor: "3000", required: false, repeatable: true, noPayment: false };
  const paidFee = { ...fee, choices: [casier], quantities: { [casier.id]: 2 }, totalMinor: "6000", selected: true };
  assert.match(extrasSubmitLabel(choice(false, { fee: paidFee })), /Encaisser · 310,00\sMAD/);
  assert.match(extrasSubmitLabel(choice(false, { fee: paidFee, current: undefined, insuranceSelected: false })), /210,00\sMAD/);
  assert.match(extrasSubmitLabel(choice(false, { fee: paidFee, current: undefined, insuranceSelected: false, basis: { payment: "later", amount: "150.00" } })), /Encaisser · 60,00\sMAD/);
  assert.equal(extrasSubmitLabel(choice(true, { fee: paidFee })), "Vérifier le nouveau total");
  assert.equal(extrasSubmitLabel(choice(false, { current: undefined, insuranceSelected: false, selected: false })), null);
  assert.match(words(createElement(MembershipChangedNotice, { change: { ...change, feeConfirmation: { version: "x", choices: [casier] } } })), /Des frais sont proposés avec cet abonnement\. Rien n’a été enregistré\./);
});
