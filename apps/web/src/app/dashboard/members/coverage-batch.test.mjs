import assert from "node:assert/strict";
import test from "node:test";

import {
  COVERAGE_DISCLAIMER,
  COVERAGE_UNCERTAIN_MESSAGE,
  coverageAssignValidator,
  coverageAssignedSummary,
  coverageConfirmLabel,
  coverageFailureMessage,
  coverageFilterSearchTooShort,
  coveragePreviewSummary,
  coveragePreviewValidator,
  coverageProtectedReason,
  coverageSelectionLabel,
  coverageSelectionRequest,
  emptyCoverageSelection,
  parseCoverageSelectionRequest,
  sameCoverageFilter,
  selectCoverageFilter,
  toggleCoverageMember,
} from "./coverage-batch.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PLAN_ID = id(6);
const SITE_ID = "abcdef00-0000-4000-8000-000000000021";

const protectedMember = (overrides = {}) => ({
  id: id(200), memberCode: "200", fullName: "Karim Alaoui", siteId: id(2),
  reason: "covered", coveredUntil: "2027-04-30", ...overrides,
});
const preview = (overrides = {}) => {
  const change = Array.from({ length: 37 }, (_, index) => id(100 + index));
  const protectedList = [protectedMember(), protectedMember({ id: id(201), memberCode: "201", reason: "archived", coveredUntil: null }), protectedMember({ id: id(202), memberCode: "202", reason: "inactive", coveredUntil: null })];
  return {
    selected: 40, change, protected: protectedList, missing: 0,
    plan: { id: PLAN_ID, name: "Mensuel" }, endDate: "2027-04-30", ...overrides,
  };
};

test("coverage preview answers accept the bounded contract and refuse malformed lists", () => {
  const valid = preview();
  assert.deepEqual(coveragePreviewValidator(valid), valid);
  const one = preview({ selected: 1, change: [id(100)], protected: [], missing: 0 });
  assert.deepEqual(coveragePreviewValidator(one), one);
  const missing = preview({ selected: 40, change: one.change, protected: [], missing: 39 });
  assert.deepEqual(coveragePreviewValidator(missing), missing);

  const malformed = [
    { ...valid, selected: 0 },
    { ...valid, selected: 501 },
    { ...valid, change: valid.change.slice(1) },
    { ...valid, change: [...valid.change.slice(0, 36), valid.change[0]] },
    { ...valid, missing: -1 },
    { ...valid, missing: 501 },
    { ...valid, endDate: "2027-02-29" },
    { ...valid, endDate: "30/04/2027" },
    { ...valid, plan: { id: PLAN_ID, name: " " } },
    { ...valid, plan: { id: "x", name: "Mensuel" } },
    { ...valid, change: [...valid.change.slice(0, 36), "x"] },
  ];
  for (const badProtected of [
    protectedMember({ reason: "other" }), protectedMember({ coveredUntil: "2027-02-31" }),
    protectedMember({ coveredUntil: "30/04/2027" }),
    protectedMember({ memberCode: "099" }), protectedMember({ memberCode: null }), protectedMember({ memberCode: 200 }),
    protectedMember({ fullName: "  " }), protectedMember({ siteId: "x" }), protectedMember({ id: "x" }),
  ]) {
    malformed.push({ ...valid, protected: [badProtected, ...valid.protected.slice(1)] });
  }
  for (const invalid of malformed) {
    assert.throws(() => coveragePreviewValidator(invalid), undefined, JSON.stringify(invalid).slice(0, 120));
  }
  for (const invalid of [null, [], "preview", { ...valid, change: "ids" }, { ...valid, protected: {} }]) {
    assert.throws(() => coveragePreviewValidator(invalid));
  }
});

test("coverage assign answers accept assigned and changed shapes only", () => {
  for (const count of [1, 37, 500]) {
    assert.deepEqual(coverageAssignValidator({ state: "assigned", count }), { state: "assigned", count });
  }
  const changed = { state: "changed", change: [id(100)], protected: [protectedMember()], missing: 0 };
  assert.deepEqual(coverageAssignValidator(changed), changed);
  const missing = { state: "changed", change: [], protected: [], missing: 2 };
  assert.deepEqual(coverageAssignValidator(missing), missing);

  for (const invalid of [
    null, [], { state: "assigned", count: 0 }, { state: "assigned", count: 501 }, { state: "assigned", count: "1" },
    { state: "ready", count: 1 }, { state: "changed", change: [id(100), id(100)], protected: [], missing: 0 },
    { state: "changed", change: [], protected: [protectedMember({ reason: "other" })], missing: 0 },
    { state: "changed", change: [], protected: [], missing: 501 }, { state: "changed", change: "x", protected: [], missing: 0 },
  ]) assert.throws(() => coverageAssignValidator(invalid), undefined, JSON.stringify(invalid));
});

test("coverage selection requests mirror the member list filter rules", () => {
  assert.deepEqual(parseCoverageSelectionRequest({ memberIds: [id(3)] }), { memberIds: [id(3)] });
  const many = Array.from({ length: 500 }, (_, index) => id(1000 + index));
  assert.deepEqual(parseCoverageSelectionRequest({ memberIds: many }), { memberIds: many });
  assert.deepEqual(parseCoverageSelectionRequest({ filter: { q: "  Amine  ", siteId: SITE_ID.toUpperCase(), status: "inactive", coverage: "none" } }), {
    filter: { q: "Amine", siteId: SITE_ID, status: "inactive", coverage: "none" },
  });
  assert.deepEqual(parseCoverageSelectionRequest({ filter: { q: "   " } }), { filter: {} });
  assert.deepEqual(parseCoverageSelectionRequest({ filter: { q: "ab".repeat(50) } }), { filter: { q: "ab".repeat(50) } });
  assert.deepEqual(parseCoverageSelectionRequest({ filter: { status: "active" } }), { filter: { status: "active" } });

  for (const invalid of [
    null, [], "selection", {}, { memberIds: [] }, { memberIds: [id(3), id(3)] }, { memberIds: [id(3), "x"] },
    { memberIds: many.concat(id(9999)) }, { filter: null }, { filter: { q: "a" } }, { filter: { q: "e\u0301" } },
    { filter: { q: "ab".repeat(50) + "c" } }, { filter: { q: 7 } }, { filter: { siteId: "x" } },
    { filter: { status: "archived" } }, { filter: { coverage: "active" } }, { filter: { unknown: true } },
    { memberIds: [id(3)], filter: {} },
  ]) assert.equal(parseCoverageSelectionRequest(invalid), null, JSON.stringify(invalid).slice(0, 100));
});

test("explicit selection stops at 500 and filter selection keeps a normalized snapshot", () => {
  let selection = emptyCoverageSelection();
  assert.equal(selection.kind, "members");
  for (let index = 0; index < 500; index += 1) {
    const next = toggleCoverageMember(selection, { id: id(1000 + index), fullName: `Membre ${index}` }, true);
    assert.equal(next.limitReached, false);
    selection = next.selection;
  }
  assert.equal(selection.members.size, 500);
  const blocked = toggleCoverageMember(selection, { id: id(2000), fullName: "Autre" }, true);
  assert.equal(blocked.limitReached, true);
  assert.equal(blocked.selection, selection);
  const removed = toggleCoverageMember(selection, { id: id(1000), fullName: "Membre 0" }, false);
  assert.equal(removed.limitReached, false);
  assert.equal(removed.selection.members.size, 499);
  const added = toggleCoverageMember(removed.selection, { id: id(2000), fullName: "Autre" }, true);
  assert.equal(added.limitReached, false);
  assert.equal(added.selection.members.size, 500);
  assert.deepEqual(coverageSelectionRequest(added.selection), { memberIds: [...added.selection.members.keys()] });

  assert.equal(coverageSelectionLabel(emptyCoverageSelection()), "0 membre sélectionné");
  assert.equal(coverageSelectionLabel(added.selection), "500 membres sélectionnés");
  const filtered = selectCoverageFilter({ q: "  Amine ", siteId: SITE_ID.toUpperCase(), status: "active", coverage: "none" });
  assert.deepEqual(filtered, { kind: "filter", filter: { q: "Amine", siteId: SITE_ID, status: "active", coverage: "none" } });
  assert.deepEqual(coverageSelectionRequest(filtered), { filter: { q: "Amine", siteId: SITE_ID, status: "active", coverage: "none" } });
  assert.equal(coverageSelectionLabel(filtered), "Tous les membres du filtre sont sélectionnés");
  assert.equal(toggleCoverageMember(filtered, { id: id(3), fullName: "Amine" }, true).selection, filtered);
});

test("a filter selection is only valid for the same normalized filter", () => {
  const stored = selectCoverageFilter({
    q: "  Amine ",
    siteId: SITE_ID.toUpperCase(),
    status: "active",
    coverage: "none",
  }).filter;
  const current = { q: "Amine", siteId: SITE_ID, status: "active", coverage: "none" };
  assert.equal(sameCoverageFilter(stored, current), true);
  assert.equal(sameCoverageFilter(stored, { ...current, offset: "25" }), true);
  assert.equal(sameCoverageFilter(stored, { ...current, q: "Amina" }), false);
  assert.equal(sameCoverageFilter(stored, { ...current, siteId: id(99) }), false);
  assert.equal(sameCoverageFilter(stored, { ...current, status: "inactive" }), false);
  assert.equal(sameCoverageFilter(stored, { ...current, coverage: undefined }), false);
  assert.equal(sameCoverageFilter({ q: "   ", siteId: SITE_ID.toUpperCase() }, { siteId: SITE_ID }), true);
});

test("a one-character search disables selecting the whole filter", () => {
  assert.equal(coverageFilterSearchTooShort({ q: "a" }), true);
  assert.equal(coverageFilterSearchTooShort({ q: "  É  " }), true);
  assert.equal(coverageFilterSearchTooShort({ q: "e\u0301" }), true);
  assert.equal(coverageFilterSearchTooShort({ q: "" }), false);
  assert.equal(coverageFilterSearchTooShort({ q: "  " }), false);
  assert.equal(coverageFilterSearchTooShort({ q: "ab" }), false);
  assert.equal(coverageFilterSearchTooShort({}), false);
});

test("coverage sentences, protected reasons and failures use the agreed French words", () => {
  const previewData = preview({ selected: 40 });
  assert.equal(coveragePreviewSummary(previewData), "37 membres recevront Mensuel jusqu’au 30/04/2027. 3 sont protégés.");
  assert.equal(coveragePreviewSummary({ change: [id(1)], protected: [], plan: { id: PLAN_ID, name: "Mensuel" }, endDate: "2027-04-30" }), "1 membre recevra Mensuel jusqu’au 30/04/2027. Aucun membre n’est protégé.");
  assert.equal(coveragePreviewSummary({ change: [], protected: [protectedMember()], plan: { id: PLAN_ID, name: "Mensuel" }, endDate: "2027-04-30" }), "Aucun membre ne recevra Mensuel jusqu’au 30/04/2027. 1 est protégé.");
  assert.equal(coverageAssignedSummary(37, "Mensuel", "2027-04-30"), "37 membres ont reçu Mensuel jusqu’au 30/04/2027.");
  assert.equal(coverageAssignedSummary(1, "Mensuel", "2027-04-30"), "1 membre a reçu Mensuel jusqu’au 30/04/2027.");
  assert.equal(coverageConfirmLabel(37), "Donner la formule à 37 membres");
  assert.equal(coverageConfirmLabel(1), "Donner la formule à 1 membre");
  assert.equal(coverageProtectedReason(protectedMember()), "Déjà couvert jusqu’au 30/04/2027");
  assert.equal(coverageProtectedReason({ reason: "covered", coveredUntil: null }), "Déjà couvert");
  assert.equal(coverageProtectedReason({ reason: "archived", coveredUntil: null }), "Archivé");
  assert.equal(coverageProtectedReason({ reason: "inactive", coveredUntil: null }), "Inactif");
  assert.equal(COVERAGE_DISCLAIMER, "Ces membres seront marqués comme déjà payés en dehors de GymTrack. Aucun paiement ni impayé n’est créé.");
  assert.equal(coverageFailureMessage("validation", "COVERAGE_BATCH_TOO_LARGE"), "Plus de 500 membres");
  assert.equal(coverageFailureMessage("conflict", "BUSINESS_CONFLICT"), "Cette formule est archivée. Choisissez une formule active.");
  assert.match(coverageFailureMessage("unauthenticated"), /session est terminée/);
  assert.match(coverageFailureMessage("forbidden"), /pas le droit de donner une formule/);
  assert.match(coverageFailureMessage("not-found"), /pas disponible dans cette salle/);
  assert.match(coverageFailureMessage("organization-inactive"), /lecture seule/);
  assert.match(coverageFailureMessage("validation"), /Vérifiez la formule/);
  assert.match(coverageFailureMessage("conflict"), /en conflit/);
  assert.equal(coverageFailureMessage("uncertain-mutation"), COVERAGE_UNCERTAIN_MESSAGE);
  assert.match(coverageFailureMessage("unavailable"), /Réessayez/);
});
