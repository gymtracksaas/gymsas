import assert from "node:assert/strict";
import test from "node:test";

import { checkOffer, copyOf, datesText, draftOf, emptyDraft, offerPageResponse, readReduction, reducedPriceMinor, resultText } from "./contracts.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const monthly = { id: id(30), name: "Mensuel", isActive: true, priceMinor: "25000" };
const yearly = { id: id(31), name: "Annuel", isActive: true, priceMinor: "200000" };
const plans = [monthly, yearly];
const TODAY = "2026-09-10";
const draft = { ...emptyDraft, name: " Rentrée ", value: "20", planIds: [id(30)] };
const offer = {
  id: id(20), name: "Rentrée", audience: "new", reduction: "percent", amountMinor: null, percentOff: 20,
  startsOn: "2026-09-01", endsOn: "2026-09-30", state: "active", uses: 3, collectedMinor: "60000",
  plans: [{ ...monthly, offerPriceMinor: "20000" }, { ...yearly, isActive: false, offerPriceMinor: "160000" }],
};
const reduced = (reduction, value, priceMinor = "25000") => {
  const read = readReduction({ reduction, value });
  return read.ok ? reducedPriceMinor(priceMinor, read.terms) : "refused";
};

test("the preview uses the same prices and rounding as the API", () => {
  assert.equal(reduced("percent", "20"), "20000");
  assert.equal(reduced("percent", "33 %", "9999"), "6699");
  assert.equal(reduced("amount", "50"), "20000");
  assert.equal(reduced("amount", "49,50"), "20050");
  assert.equal(reduced("price", "199.99"), "19999");
  for (const [reduction, value, price] of [["amount", "250"], ["amount", "300"], ["price", "250"], ["price", "260"], ["percent", "50", "1"], ["percent", "20", "0"]]) {
    assert.equal(reduced(reduction, value, price), null, `${reduction} ${value}`);
  }
  for (const [reduction, value] of [["percent", "0"], ["percent", "100"], ["percent", "12,5"], ["percent", ""], ["amount", "0"], ["price", "-5"], ["price", "abc"]]) {
    assert.equal(reduced(reduction, value), "refused", `${reduction} ${value}`);
  }
});

test("a valid offer becomes exactly the body of the API", () => {
  assert.deepEqual(checkOffer(draft, plans, TODAY), { ok: true, terms: {
    name: "Rentrée", audience: "all", reduction: "percent", amount: null, percentOff: 20, startsOn: null, endsOn: null, planIds: [id(30)],
  } });
  const dated = checkOffer({ ...draft, reduction: "amount", value: "50", startsOn: "2026-09-01", endsOn: TODAY }, plans, TODAY);
  assert.deepEqual([dated.terms.amount, dated.terms.percentOff, dated.terms.startsOn, dated.terms.endsOn], ["50.00", null, "2026-09-01", TODAY]);
});

test("a refused offer names the field, and every plan at or below 0 MAD", () => {
  const refusal = (change) => checkOffer({ ...draft, ...change }, plans, TODAY);
  for (const [change, field] of [
    [{ name: "  " }, "name"], [{ value: "" }, "value"], [{ planIds: [] }, "planIds"], [{ planIds: [id(99)] }, "planIds"],
    [{ endsOn: "2026-09-09" }, "endsOn"], [{ startsOn: "2026-10-02", endsOn: "2026-10-01" }, "endsOn"],
  ]) assert.equal(refusal(change).field, field, JSON.stringify(change));
  assert.match(refusal({ planIds: [id(30), id(99)] }).message, /n’est plus disponible/, "a chosen plan is never dropped in silence");
  const free = refusal({ reduction: "amount", value: "250", planIds: [id(30), id(31)] });
  assert.equal(free.field, "planIds");
  assert.match(free.message, /Mensuel/);
  assert.doesNotMatch(free.message, /Annuel/);
  assert.match(refusal({ reduction: "amount", value: "2000", planIds: [id(30), id(31)] }).message, /Mensuel, Annuel/);
});

test("changing keeps every value, copying drops past dates and inactive plans", () => {
  assert.deepEqual(draftOf(offer), {
    name: "Rentrée", audience: "new", reduction: "percent", value: "20", startsOn: "2026-09-01", endsOn: "2026-09-30", planIds: [id(30), id(31)],
  });
  assert.equal(draftOf({ ...offer, reduction: "price", percentOff: null, amountMinor: "19950" }).value, "199.50");
  const copy = copyOf(offer, TODAY);
  assert.deepEqual([copy.name, copy.startsOn, copy.endsOn, copy.planIds], ["Rentrée (copie)", "", "2026-09-30", [id(30)]]);
  assert.equal(copyOf(offer, "2026-10-01").endsOn, "");
  assert.equal(copyOf({ ...offer, name: "a".repeat(100) }, TODAY).name.length, 100);
});

test("the dates say what happens without a first or a last day", () => {
  const dates = (startsOn, endsOn, state) => datesText({ ...offer, startsOn, endsOn, state });
  assert.equal(dates("2026-09-01", "2026-09-30", "active"), "Du 01/09/2026 au 30/09/2026 inclus");
  assert.equal(dates("2026-09-01", null, "active"), "À partir du 01/09/2026, jusqu’à ce que vous l’arrêtiez");
  assert.equal(dates("2026-09-01", null, "ended"), "À partir du 01/09/2026, arrêtée par le propriétaire");
  assert.equal(dates(null, "2026-09-30", "planned"), "Jusqu’au 30/09/2026 inclus, à démarrer par vous");
  assert.equal(dates(null, null, "planned"), "À démarrer par vous");
  assert.equal(dates(null, "2026-09-30", "ended"), "Jusqu’au 30/09/2026 inclus, jamais démarrée");
});

test("an answer that is not an offer page is refused", () => {
  const page = { items: [offer], limit: 25, offset: 0, hasMore: false };
  const read = offerPageResponse(0);
  assert.deepEqual(read(page), { items: [offer], hasMore: false });
  for (const wrong of [
    null, { ...page, offset: 25 }, { ...page, items: [{ ...offer, state: "paused" }] }, { ...page, items: [{ ...offer, percentOff: null }] },
    { ...page, items: [{ ...offer, amountMinor: "100" }] }, { ...page, items: [{ ...offer, startsOn: "2026-02-30" }] },
    { ...page, items: [{ ...offer, plans: [{ ...monthly, offerPriceMinor: 200 }] }] },
    { ...page, items: [{ ...offer, uses: -1 }] }, { ...page, items: [{ ...offer, collectedMinor: 60000 }] },
  ]) assert.throws(() => read(wrong));
});

test("the result says how often an offer was used and the money received", () => {
  assert.equal(resultText(offer).replace(/\u00a0/g, " "), "Utilisée 3 fois · 600,00 MAD encaissés");
  assert.equal(resultText({ ...offer, uses: 0, collectedMinor: "0" }), "Pas encore utilisée");
});
