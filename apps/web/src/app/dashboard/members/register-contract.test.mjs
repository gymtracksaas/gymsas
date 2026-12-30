import { readFileSync } from "node:fs";
import { acknowledgeRegistrationAttempt, readRegistrationAttempt, saveRegistrationAttempt } from "./register-attempt.ts";
import test from "node:test";
import assert from "node:assert/strict";

import { withConfirmedChange } from "../_lib/membership-creation.ts";
import { registrationReceiptLookup, authorizedChoice, cashCodeSetupResolved, registerPinRequired, registerCollectBody, registerCollectFailureMessage, registerCollectFields, registerCollectValidator, replayableRegistration, retryBlocked } from "./register-contract.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORGANIZATION_ID = id(1);
const SITE_ID = id(2);
const MEMBER_ID = id(3);

const member = {
  id: MEMBER_ID,
  organizationId: ORGANIZATION_ID,
  siteId: SITE_ID,
  fullName: "Amina Idrissi",
  firstName: "Amina",
  lastName: "Idrissi",
  phone: "+212612345678",
  email: null,
  status: "active",
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
};

const membership = {
  id: id(11),
  organizationId: ORGANIZATION_ID,
  siteId: SITE_ID,
  memberId: MEMBER_ID,
  planId: id(12),
  startDate: "2026-11-01",
  endDate: "2026-11-30",
  status: "active",
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
};

const receipt = {
  membershipId: membership.id,
  paymentId: id(21),
  exempt: false,
  member: { id: MEMBER_ID, fullName: "Amina Idrissi", firstName: "Amina", lastName: "Idrissi", phone: "0612345678", memberCode: "124", memberNumber: "GT-000123" },
  site: { id: SITE_ID, name: "Downtown" },
  plan: { id: id(12), name: "Mensuel", durationMonths: 1 },
  startDate: "2026-11-01",
  endDate: "2026-11-30",
  nextPaymentDate: "2026-11-30",
  amountMinor: "30000",
  currency: "MAD",
  recordedAt: "2026-11-01T10:30:00.000Z",
};

const payload = () => ({ member, membership, periodId: id(31), receipt });

test("a registration response parses when it belongs to the requested organization", () => {
  const parsed = registerCollectValidator(ORGANIZATION_ID)(payload());
  assert.equal(parsed.member.id, MEMBER_ID);
  assert.equal(parsed.membership.status, "active");
  assert.equal(parsed.receipt.amountMinor, "30000");
});

test("a registration answer from another organization is a contract error", () => {
  assert.throws(() => registerCollectValidator(id(99))(payload()));
  for (const bad of [null, [], { ...payload(), receipt: { ...receipt, exempt: "no" } }, { member, membership, periodId: "x", receipt }]) {
    assert.throws(() => registerCollectValidator(ORGANIZATION_ID)(bad), JSON.stringify(bad)?.slice(0, 60));
  }
});

test("an unpaid registration has no receipt and changed terms are read only when they were sent", () => {
  assert.equal(registerCollectValidator(ORGANIZATION_ID, "later")({ ...payload(), receipt: null }).receipt, null);
  assert.throws(() => registerCollectValidator(ORGANIZATION_ID, "later")(payload()));
  assert.throws(() => registerCollectValidator(ORGANIZATION_ID, "cash")({ ...payload(), receipt: null }));
  const membershipChanged = { planId: id(12), planName: "Mensuel", price: "350.00", startDate: "2026-11-01", endDate: "2026-11-30", planActive: true };
  assert.deepEqual(registerCollectValidator(ORGANIZATION_ID, "cash")({ membershipChanged }), { kind: "changed", membershipChanged });
  assert.throws(() => registerCollectValidator(ORGANIZATION_ID)({ membershipChanged }));
});

function form(overrides = {}) {
  const data = new FormData();
  data.set("organizationId", ORGANIZATION_ID);
  data.set("siteId", SITE_ID);
  data.set("idempotencyKey", id(44));
  data.set("fullName", "  Amina Idrissi ");
  data.set("planId", id(12));
  data.set("startDate", "2026-11-01");
  for (const [key, entry] of Object.entries(overrides)) {
    if (entry === undefined) data.delete(key);
    else data.set(key, entry);
  }
  return data;
}

test("complete form fields are trimmed with contacts and dates optional", () => {
  const fields = registerCollectFields(form({ phone: "0612345678", email: "amina@example.test", pin: "5614" }));
  assert.deepEqual(fields, {
    organizationId: ORGANIZATION_ID,
    siteId: SITE_ID,
    idempotencyKey: id(44),
    fullName: "Amina Idrissi",
    planId: id(12),
    phone: "0612345678",
    email: "amina@example.test",
    startDate: "2026-11-01",
    endDate: null,
    price: null,
    payment: null,
    pin: "5614",
    confirmedDuplicateIds: [],
  });
  const minimal = registerCollectFields(form({ phone: undefined, email: undefined, pin: undefined, startDate: undefined }));
  assert.equal(minimal.phone, null);
  assert.equal(minimal.pin, null);
  assert.equal(minimal.startDate, null);
});

test("an incomplete or tampered form is refused before any request", () => {
  for (const bad of [
    form({ organizationId: "nope" }),
    form({ idempotencyKey: "short" }),
    form({ fullName: "   " }),
    form({ planId: undefined }),
    form({ startDate: "2026-11-1" }),
    form({ pin: "56145" }),
    form({ pin: "561a" }),
    form({ confirmedDuplicateIds: "124" }),
    form({ endDate: "2026-11-30", price: "300.00" }),
    form({ payment: "card", endDate: "2026-11-30", price: "300.00" }),
    form({ payment: "later", endDate: "2026-11-30" }),
    form({ payment: "later", endDate: "2026-10-30", price: "300.00" }),
    form({ payment: "later", endDate: "2026-11-30", price: "300.00", pin: "5614" }),
  ]) {
    assert.equal(registerCollectFields(bad), null, String(bad.get("idempotencyKey")));
  }
});

test("the request body carries the price and dates of the chosen payment", () => {
  const body = registerCollectBody(registerCollectFields(form({ payment: "later", endDate: "2026-11-30", price: "300.00" })));
  assert.equal(body.payment, "later");
  assert.deepEqual([body.price, body.startDate, body.endDate, "pin" in body], ["300.00", "2026-11-01", "2026-11-30", false]);
});

test("the confirmed detail version travels with the payment and a damaged one is refused", () => {
  const paid = { payment: "later", endDate: "2026-11-30", price: "300.00" };
  const quoteVersion = "a".repeat(64);
  assert.equal(registerCollectBody(registerCollectFields(form({ ...paid, quoteVersion }))).quoteVersion, quoteVersion);
  assert.equal("quoteVersion" in registerCollectBody(registerCollectFields(form({ ...paid, quoteVersion: "" }))), false);
  assert.equal(registerCollectFields(form({ ...paid, quoteVersion: "short" })), null);
});

test("the request body carries only the provided fields", () => {
  const full = registerCollectBody(registerCollectFields(form({ phone: "0612345678", pin: "5614" })));
  assert.deepEqual(full, {
    siteId: SITE_ID,
    fullName: "Amina Idrissi",
    planId: id(12),
    phone: "0612345678",
    startDate: "2026-11-01",
    pin: "5614",
    confirmedDuplicateIds: [],
  });
  const minimal = registerCollectBody(registerCollectFields(form({ phone: undefined, email: undefined, pin: undefined, startDate: undefined })));
  assert.deepEqual(minimal, { siteId: SITE_ID, fullName: "Amina Idrissi", planId: id(12), confirmedDuplicateIds: [] });
});

test("the retry snapshot preserves every string field of the submitted body", () => {
  const submitted = form({ phone: "06 12 34 56 78", pin: "5614", confirmedDuplicateIds: `${id(51)},${id(52)}` });
  const snapshot = replayableRegistration(submitted);
  assert.deepEqual(registerCollectFields(snapshot), registerCollectFields(submitted),
    "a disabled form cannot contribute fields, so the snapshot alone must satisfy the contract");
  assert.deepEqual(registerCollectBody(registerCollectFields(snapshot)), {
    siteId: SITE_ID,
    fullName: "Amina Idrissi",
    planId: id(12),
    phone: "06 12 34 56 78",
    startDate: "2026-11-01",
    pin: "5614",
    confirmedDuplicateIds: [id(51), id(52)],
  });

  submitted.set("fullName", "Changed");
  assert.equal(snapshot.get("fullName"), "  Amina Idrissi ", "the snapshot is independent of later edits");

  const binary = new FormData();
  binary.set("organizationId", ORGANIZATION_ID);
  binary.append("attachment", new Blob(["x"]));
  const filtered = replayableRegistration(binary);
  assert.equal(filtered.get("organizationId"), ORGANIZATION_ID);
  assert.equal(filtered.get("attachment"), null, "non-string entries never enter a registration replay");
});

test("a required-code refusal stays active until a code is saved afterwards", () => {
  assert.equal(cashCodeSetupResolved({ recovery: "required", codeSavedVersion: 0, requiredVersion: 0 }), false);
  assert.equal(cashCodeSetupResolved({ recovery: "required", codeSavedVersion: 1, requiredVersion: 0 }), true);
  assert.equal(cashCodeSetupResolved({ recovery: "required", codeSavedVersion: 2, requiredVersion: null }), false);
  assert.equal(cashCodeSetupResolved({ recovery: "invalid", codeSavedVersion: 2, requiredVersion: 0 }), false);
  assert.equal(cashCodeSetupResolved({ recovery: undefined, codeSavedVersion: 2, requiredVersion: 0 }), false);
});

test("a free plan never requires a PIN, even after a cash-code recovery signal", () => {
  assert.equal(registerPinRequired({ cashPinRequired: true, recoveryCode: "CASH_CODE_REQUIRED", planPrice: "0.00" }), false);
  assert.equal(registerPinRequired({ cashPinRequired: false, recoveryCode: "CASH_CODE_REQUIRED", planPrice: "0.00" }), false);
  assert.equal(registerPinRequired({ cashPinRequired: true, recoveryCode: "CASH_CODE_REQUIRED", planPrice: null }), false);
  assert.equal(registerPinRequired({ cashPinRequired: true, recoveryCode: "CASH_CODE_REQUIRED", planPrice: "300.00" }), true);
  assert.equal(registerPinRequired({ cashPinRequired: true, recoveryCode: undefined, planPrice: "300.00" }), true);
  assert.equal(registerPinRequired({ cashPinRequired: false, recoveryCode: "CASH_CODE_REQUIRED", planPrice: "300.00" }), true);
  assert.equal(registerPinRequired({ cashPinRequired: false, recoveryCode: "VALIDATION_FAILED", planPrice: "300.00" }), false);
  assert.equal(registerPinRequired({ cashPinRequired: true, recovery: "permission", planPrice: "300.00" }), false, "a role denial never asks for a code");
});

test("registration names the real cash blocker and its next action", () => {
  assert.match(registerCollectFailureMessage("conflict", "CASH_CODE_INVALID"), /Code de caisse incorrect\. Réessayez\./);
  assert.match(registerCollectFailureMessage("conflict", "CASH_CODE_REQUIRED"), /code de caisse n’est pas configuré.*Mon code de caisse.*réessayez le même encaissement/);
  assert.match(registerCollectFailureMessage("conflict", "CASH_CODE_LOCKED"), /Trop de tentatives\. Réessayez dans 15 minutes\./);
  assert.match(registerCollectFailureMessage("forbidden", undefined, "cash"), /pas l’autorisation d’encaisser.*propriétaire de la salle.*droits de votre rôle/);
  assert.match(registerCollectFailureMessage("forbidden", undefined), /pas accès à cette salle ou à ce site/);
});

test("a retry is single-flight: an in-flight or missing attempt blocks the dispatch", () => {
  assert.equal(retryBlocked({ pending: true, retryPending: false, attemptCaptured: true }), true,
    "a second click while a submission is pending dispatches nothing");
  assert.equal(retryBlocked({ pending: false, retryPending: true, attemptCaptured: true }), true,
    "a second click while a retry runs dispatches nothing");
  assert.equal(retryBlocked({ pending: false, retryPending: false, attemptCaptured: false }), true,
    "without a captured body there is nothing to replay");
  assert.equal(retryBlocked({ pending: false, retryPending: false, attemptCaptured: true }), false,
    "the idle captured attempt is the one allowed replay");
});

test("a selected site or plan survives only while it is still authorized", () => {
  const options = [{ id: id(20) }, { id: id(21) }];
  assert.equal(authorizedChoice(id(21), options), id(21));
  assert.equal(authorizedChoice(id(22), options), "", "a revoked plan or site is cleared");
  assert.equal(authorizedChoice("", options), "");
});

test("a refused phone keeps every other value typed in the registration form", () => {
  const form = readFileSync(new URL("./_components/register-collect-form.tsx", import.meta.url), "utf8");
  for (const field of ["fullName", "phone", "email", "startDate"]) {
    assert.ok(form.includes(`value={draft.${field}}`), field);
  }
});

test("a rejected cash code keeps the registration choices and always clears the code", () => {
  const form = readFileSync(new URL("./_components/register-collect-form.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(form, /<form[^>]*\baction=\{/, "a form action prop makes React reset the plan and site selects after each attempt");
  assert.match(form, /onSubmit=\{submit\}/);
  assert.match(form, /method="post"/, "a pre-hydration submit never puts the cash code in the URL");
  assert.match(form, /event\.preventDefault\(\)/);
  assert.match(form, /pinRef\.current\.value = ""/);
  assert.match(form, /value=\{planId\}/);
  assert.match(form, /value=\{siteId\}/);
  assert.doesNotMatch(form, /localStorage|searchParams/, "the cash code is never placed in shared storage or the URL");
  assert.match(form, /data\.set\("idempotencyKey", attemptKey\)/, "retries send the same idempotency key");
  const page = readFileSync(new URL("./register/screen.tsx", import.meta.url), "utf8");
  assert.match(page, /<RegisterCollectWorkspace\s+key=\{attemptScope\}/, "switching actor or organization starts a different scope");
});

test("only the same opaque registration attempt may survive a reload", () => {
  const entries = new Map();
  const storage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
  const first = "4e87ba51-4d2e-4b1c-8210-0b0dee5a930e";
  const next = "66cbdbe5-d2ba-4b6a-92b4-d18ba91795c3";
  assert.equal(readRegistrationAttempt(storage, "actor-org"), null);
  assert.equal(saveRegistrationAttempt(storage, "actor-org", first), true);
  assert.equal(saveRegistrationAttempt(storage, "actor-org", next), false);
  assert.equal(saveRegistrationAttempt(storage, "actor-org", first), true);
  assert.deepEqual([...entries.values()], [first]);
  assert.equal(readRegistrationAttempt(storage, "actor-other-org"), null);
  acknowledgeRegistrationAttempt(storage, "actor-org", next);
  assert.equal(readRegistrationAttempt(storage, "actor-org"), first);
  acknowledgeRegistrationAttempt(storage, "actor-org", first);
  assert.equal(readRegistrationAttempt(storage, "actor-org"), null);
  assert.equal(saveRegistrationAttempt({ ...storage, getItem() { throw Error("denied"); } }, "actor-org", first), false);
  assert.equal(saveRegistrationAttempt({ ...storage, setItem() {} }, "actor-org", first), false);
});

test("receipt lookup never equates an unknown attempt with a confirmed receipt", () => {
  assert.deepEqual(registrationReceiptLookup({ status: "unconfirmed" }), { status: "unconfirmed" });
  assert.throws(() => registrationReceiptLookup({ status: "unconfirmed", receipt: {} }));
  assert.throws(() => registrationReceiptLookup({ status: "found" }));
});

test("confirmed registration receipt opens in a dialog outside the form and replaces the form and Cancel", () => {
  const form = readFileSync(new URL("./_components/register-collect-form.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("./register/screen.tsx", import.meta.url), "utf8");
  const pending = readFileSync(new URL("./_components/pending-registration-receipt.tsx", import.meta.url), "utf8");
  const dialog = readFileSync(new URL("./_components/registration-receipt-dialog.tsx", import.meta.url), "utf8");

  assert.match(dialog, /DialogTitle[^>]*>Membre inscrit</, "popup announces the registration");
  assert.match(dialog, /DialogDescription/, "popup announces the registered member");
  assert.match(dialog, /DialogClose/, "popup offers a visible close button");
  assert.match(dialog, /onCloseAutoFocus/, "closing the popup returns focus instead of dropping to body");
  assert.match(dialog, /size="icon-operational"/, "close control meets 44 px touch target");

  assert.match(form, /<RegistrationReceiptDialog/, "registration form opens the shared receipt popup");
  assert.match(form, /Annuler/, "Cancel lives inside the unsaved form so it disappears once saved");
  assert.doesNotMatch(page, />\s*Annuler\s*<\/Link>/, "register page does not leave a stale Cancel link outside the form");

  assert.match(pending, /<RegistrationReceiptDialog/, "pending recovery opens the same receipt popup");
  assert.match(pending, /Voir le membre/, "pending recovery keeps the acknowledge action");
});

test("registerCollectFields preserves multi-word, single-word, and Arabic fullName and rejects >200 chars", () => {
  const arabic = registerCollectFields(form({ fullName: "  يوسف بن علي العلوي  " }));
  assert.equal(arabic?.fullName, "يوسف بن علي العلوي");

  const single = registerCollectFields(form({ fullName: "Youssef" }));
  assert.equal(single?.fullName, "Youssef");

  const tooLong = registerCollectFields(form({ fullName: "a".repeat(201) }));
  assert.equal(tooLong, null);
});

test("a wrong cash code keeps the new price of a registration until the next change", () => {
  const change = { planId: id(12), planName: "Mensuel", price: "350.00", startDate: "2026-11-01", endDate: "2026-11-30", planActive: true };
  const asked = withConfirmedChange({ message: null }, { message: null, membershipChanged: change });
  const refused = withConfirmedChange(asked, { message: "Code de caisse incorrect.", code: "CASH_CODE_INVALID" });
  assert.deepEqual(refused.confirmedChange, change);
  assert.equal(refused.membershipChanged, undefined);
  const next = { ...change, price: "400.00" };
  assert.deepEqual(withConfirmedChange(refused, { message: null, membershipChanged: next }).confirmedChange, next);
  assert.deepEqual(withConfirmedChange({ message: null }, { message: null }), { message: null });
});

test("a registration sends the changed price with its reason, and only for a payment in cash", () => {
  const paid = { payment: "cash", endDate: "2026-11-30", price: "300.00", finalPrice: "250", priceReason: "Famille du coach" };
  const body = registerCollectBody(registerCollectFields(form(paid)));
  assert.deepEqual([body.price, body.priceChange], ["300.00", { price: "250.00", reason: "Famille du coach" }]);
  assert.equal("priceChange" in registerCollectBody(registerCollectFields(form({ ...paid, finalPrice: undefined, priceReason: undefined }))), false);
  assert.equal(registerCollectFields(form({ ...paid, priceReason: "" })), null);
  assert.equal(registerCollectFields(form({ ...paid, payment: "later", pin: undefined })), null);
  assert.match(registerCollectFailureMessage("forbidden", "FORBIDDEN", "price"), /prix modifié/);
  assert.match(registerCollectFailureMessage("validation", "PRICE_CHANGE_INVALID"), /au-dessus de 0 MAD/);
});

test("a registration sends the chosen offer with its version, paid now or later", () => {
  const offerId = "00000000-0000-4000-8000-000000000040";
  const chosen = { endDate: "2026-11-30", price: "300.00", offerId, quoteVersion: "a".repeat(64) };
  for (const payment of [{ payment: "cash" }, { payment: "later", pin: undefined }]) {
    const body = registerCollectBody(registerCollectFields(form({ ...chosen, ...payment })));
    assert.deepEqual([body.price, body.offerId, body.quoteVersion], ["300.00", offerId, chosen.quoteVersion]);
  }
  assert.equal("offerId" in registerCollectBody(registerCollectFields(form({ ...chosen, payment: "cash", offerId: "" }))), false);
  assert.equal(registerCollectFields(form({ ...chosen, payment: "cash", quoteVersion: "" })), null);
  assert.equal(registerCollectFields(form({ ...chosen, payment: "cash", finalPrice: "250", priceReason: "Coach" })), null);
});
