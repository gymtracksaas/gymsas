import assert from "node:assert/strict";
import test from "node:test";

import { insurancePriceMinor, normalizeMoroccanPhoneInput, parseGymDetails, validateGymDetailsInput } from "./contracts.ts";
import { receiptText } from "../deadlines/receipt.ts";
import { historySentence } from "../history/sentences.ts";
import { renderDashboardFile } from "../../../../test-support/page-render.mjs";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const LOGO_ID = "22222222-2222-4222-8222-222222222222";

test("parseGymDetails validates valid responses and rejects malformed ones", () => {
  assert.deepEqual(
    parseGymDetails({
      id: ORG_ID,
      name: "Atlas Gym",
      phone: "+212612345678",
      email: "contact@atlas.ma",
      address: "14 bd Zerktouni",
      logoVersion: LOGO_ID,
    }),
    {
      id: ORG_ID,
      name: "Atlas Gym",
      phone: "+212612345678",
      email: "contact@atlas.ma",
      address: "14 bd Zerktouni",
      logoVersion: LOGO_ID,
    },
  );
  assert.throws(() => parseGymDetails({ id: "bad", name: "Atlas Gym" }));
  assert.throws(() => parseGymDetails({ id: ORG_ID, name: "   " }));
  assert.throws(() => parseGymDetails({ id: ORG_ID, name: "Atlas Gym", logoVersion: "not-a-uuid" }));
});

test("normalizeMoroccanPhoneInput formats all Moroccan numbers as +212...", () => {
  for (const input of [
    "0612345678",
    "06 12 34 56 78",
    "06-12-34-56-78",
    "+212 6 12 34 56 78",
    "+212 (0)6 12 34 56 78",
    "00212 6 12 34 56 78",
    "212612345678",
  ]) {
    assert.equal(normalizeMoroccanPhoneInput(input), "+212612345678", input);
  }
  assert.equal(normalizeMoroccanPhoneInput("12345"), null);
});

test("validateGymDetailsInput enforces French validation and trims values", () => {
  assert.deepEqual(
    validateGymDetailsInput({ name: "  Atlas   Club ", phone: "06 12 34 56 78", address: "  Casablanca  " }),
    { ok: true, payload: { name: "Atlas Club", phone: "+212612345678", address: "Casablanca" } },
  );
  const badName = validateGymDetailsInput({ name: "A", phone: "", address: "" });
  assert.equal(badName.ok, false);
  if (!badName.ok) assert.equal(badName.field, "name");

  const badPhone = validateGymDetailsInput({ name: "Atlas Club", phone: "abc", address: "" });
  assert.equal(badPhone.ok, false);
  if (!badPhone.ok) assert.equal(badPhone.field, "phone");
});

test("receiptText includes the gym name when provided", () => {
  const receipt = {
    membershipId: ORG_ID,
    paymentId: LOGO_ID,
    exempt: false,
    member: { id: ORG_ID, firstName: "Amina", lastName: "Idrissi", phone: null, memberCode: "101", memberNumber: "GT-000101" },
    site: { id: ORG_ID, name: "Maarif" },
    plan: { id: ORG_ID, name: "Mensuel", durationMonths: 1 },
    startDate: "2026-12-01",
    endDate: "2026-12-31",
    nextPaymentDate: "2027-01-01",
    amountMinor: "25000",
    currency: "MAD",
    recordedAt: "2026-12-01T10:00:00.000Z",
  };
  const withGym = receiptText(receipt, "Africa/Casablanca", "registration", { gymName: "Atlas Fitness" });
  assert.ok(withGym.startsWith("Reçu d’encaissement — Atlas Fitness · Maarif\n"), withGym);
});

test("historySentence renders settings.organization_updated in French", () => {
  const sentence = historySentence({
    id: ORG_ID,
    action: "settings.organization_updated",
    category: "settings",
    createdAt: "2026-12-28T10:00:00.000Z",
    siteId: null,
    actor: { authUserId: ORG_ID, name: "Abdelilah" },
    member: null,
    target: { type: "organization", id: ORG_ID, name: "Atlas Fitness" },
    membershipId: null,
    amountMinor: null,
    reason: null,
    changes: [{ field: "name", from: "Atlas Gym", to: "Atlas Fitness" }],
    erasedFields: [],
    permissions: null,
    sites: null,
    duplicateCodes: [],
    membershipTerms: null,
    messageText: null,
  });
  assert.match(sentence, /a modifié le nom de la salle/);
});

test("gym details preserve exact insurance terms and reject zero configured prices", () => {
  const insurance = { enabled: true, kind: "yearly", priceMinor: "10000", required: true };
  assert.deepEqual(parseGymDetails({ id: ORG_ID, name: "Atlas Gym", insurance }).insurance, insurance);
  assert.throws(() => parseGymDetails({ id: ORG_ID, name: "Atlas Gym", insurance: { ...insurance, priceMinor: "0" } }));
  assert.deepEqual(parseGymDetails({ id: ORG_ID, name: "Atlas Gym", insurance: { enabled: false, kind: "once", priceMinor: null, required: false } }).insurance, { enabled: false, kind: "once", priceMinor: null, required: false });
});


test("a refused insurance price is announced and linked to its field", async () => {
  const field = (error) => renderDashboardFile("gym/insurance-price-field.tsx", "InsurancePriceField", { error, onChange: () => undefined, value: "0" });
  const refused = await field("Le prix doit être strictement supérieur à 0 MAD.");
  assert.match(refused, /<input[^>]*aria-describedby="insurance-price-error"/);
  assert.match(refused, /<input[^>]*aria-invalid="true"/);
  assert.match(refused, /<p[^>]*id="insurance-price-error"[^>]*role="alert"/);
  const valid = await field(null);
  assert.match(valid, /aria-describedby="insurance-price-hint"/);
  assert.doesNotMatch(valid, /aria-invalid="true"|role="alert"/);
});

test("insurance price accepts exact dirham amounts without rounding", () => {
  assert.equal(insurancePriceMinor("100,50"), "10050");
  assert.equal(insurancePriceMinor("0.01"), "1");
  assert.equal(insurancePriceMinor("9999999999.99"), "999999999999");
  for (const invalid of ["0", "0.00", "-1", "1.123", "1e2", "10000000000"]) assert.equal(insurancePriceMinor(invalid), null);
});
