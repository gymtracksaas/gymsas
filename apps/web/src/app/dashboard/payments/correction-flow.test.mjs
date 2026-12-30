import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CUSTOMER_API_PATH = pathToFileURL(path.join(HERE, "../../../lib/api/customer-api.ts")).href;
const API_LIBRARY_PATH = pathToFileURL(path.join(HERE, "../../../lib/api/")).href;

const API_AUTH_STUB = `
export async function getRequestAuth() {
  return globalThis.__reversalProbe.auth;
}
`;

globalThis.__reversalProbe = {
  auth: { user: { id: "00000000-0000-4000-8000-000000000010", email: "owner@example.test" }, accessToken: "verified-token" },
};

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API_PATH, shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY_PATH)) {
      return { url: "test-stub:api-auth", shortCircuit: true };
    }
    if (/^\.{1,2}\/[A-Za-z0-9/_-]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test-stub:api-auth") {
      return { format: "module", source: API_AUTH_STUB, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const {
  correctionAnswered,
  correctionDisplayNotice,
  correctionLoaded,
  correctionMayClose,
  correctionPinDemandResolved,
  correctionPinSetupNeeded,
  correctionPinShown,
  correctionRetry,
  effectText,
  initialCorrectionState,
  submitCorrection,
} = await import("./correction-flow.ts");

const API_URL = "https://api.example.test";
process.env.NEXT_PUBLIC_API_URL = API_URL;

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORGANIZATION_ID = id(1);
const PAYMENT_ID = id(40);
const KEY = id(30);

const organization = (overrides = {}) => ({
  id: ORGANIZATION_ID,
  name: "Gym",
  role: "owner",
  status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false,
  hasCashPin: true,
  ...overrides,
});

let currentOrganization = organization();
const calls = [];
let respond = () => {
  throw new Error("no API answer configured");
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  calls.push({ method: (init.method ?? "GET").toUpperCase(), url: String(url), body: init.body, headers: init.headers });
  return respond({ method: (init.method ?? "GET").toUpperCase(), url: String(url) });
};

beforeEach(() => {
  calls.length = 0;
  currentOrganization = organization();
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "owner@example.test" },
        organizations: [currentOrganization],
        platformAdmin: false,
      });
    }
    if (url.includes("/reversals")) {
      return Response.json({ id: PAYMENT_ID, amountMinor: "30000", receivedAt: "2026-11-29T10:30:00.000Z", reversal: { reason: "x", reversedAt: "2026-11-29T12:00:00.000Z" } });
    }
    throw new Error("unexpected dispatch to " + url);
  };
});

const submit = ({ lockedAttempt = null, reason = "Erreur de montage", pin = null, key = KEY, cashPinRequired = false, command } = {}) => submitCorrection({
  organizationId: ORGANIZATION_ID,
  paymentId: PAYMENT_ID,
  attempt: lockedAttempt ?? { key, command: command ?? { kind: "cancel", reason }, pin },
  pinShown: cashPinRequired,
  retry: lockedAttempt !== null,
});

const dispatchedReversals = () => calls.filter((call) => call.url.includes("/reversals") && call.method === "POST");
const dispatchedTo = (path) => calls.filter((call) => call.url.endsWith(path) && call.method === "POST");
const answering = (path, answer) => {
  const others = respond;
  respond = (call) => call.url.endsWith(path) ? answer() : others(call);
};

test("the popup closes only when nothing is being recorded or waiting for its result", () => {
  assert.equal(correctionMayClose(initialCorrectionState, false), true);
  assert.equal(correctionMayClose(initialCorrectionState, true), false);
  assert.equal(correctionMayClose({ ...initialCorrectionState, attempt: {} }, false), false);
});

test("a cancellation is sent once with its reason", async () => {
  const outcome = await submit();
  assert.equal(outcome.kind, "recorded");
  assert.match(outcome.notice, /Paiement annulé/);

  const posts = dispatchedReversals();
  assert.equal(posts.length, 1, "the submit path reached the API exactly once");
  assert.equal(posts[0].headers["idempotency-key"], KEY);
  assert.deepEqual(JSON.parse(posts[0].body), { reason: "Erreur de montage" });
});

const given = { kind: "return", amountMinor: "35000", staffMembershipId: id(70), source: "drawer" };
const right = { kind: "replace", planId: id(71), startDate: "2026-12-01", endDate: "2026-12-31", price: "300.00", heldMinor: "35000" };

test("money given back is sent with its person, its source and the code", async () => {
  answering("/returns", () => Response.json({ id: PAYMENT_ID, cashReturn: { status: "returned", returned: { amountMinor: "35000" } } }, { status: 201 }));
  assert.equal((await submit({ command: { ...given, staffMembershipId: "" } })).kind, "invalid");
  assert.equal((await submit({ command: given, cashPinRequired: true })).kind, "invalid");
  assert.equal(dispatchedTo("/returns").length, 0);
  assert.equal((await submit({ command: given, pin: "5614", cashPinRequired: true })).kind, "recorded");
  assert.deepEqual(JSON.parse(dispatchedTo("/returns")[0].body), { amountMinor: "35000", staffMembershipId: id(70), source: "drawer", pin: "5614" });
});

test("a return without its confirmation stays uncertain", async () => {
  answering("/returns", () => Response.json({ id: PAYMENT_ID, cashReturn: { status: "pending", returned: null } }, { status: 201 }));
  assert.equal((await submit({ command: given })).kind, "uncertain");
});

test("a replacement is confirmed only by the payment that replaces this one", async () => {
  answering("/replacements", () => Response.json({ payment: { id: id(41), replacesPaymentId: PAYMENT_ID }, replaced: { id: PAYMENT_ID } }, { status: 201 }));
  assert.equal((await submit({ command: right })).kind, "recorded");
  const { kind, ...body } = right;
  assert.equal(kind, "replace");
  assert.deepEqual(JSON.parse(dispatchedTo("/replacements")[0].body), body);

  answering("/replacements", () => Response.json({ payment: { id: id(41), replacesPaymentId: id(42) } }, { status: 201 }));
  assert.equal((await submit({ command: right })).kind, "uncertain");
});

test("a changed plan is shown and nothing is recorded", async () => {
  const change = { planId: id(71), planName: "Mensuel", price: "320.00", startDate: "2026-12-01", endDate: "2026-12-31", planActive: true };
  answering("/replacements", () => Response.json({ membershipChanged: change }));
  assert.deepEqual(await submit({ command: right }), { kind: "changed", change });
});

test("a conflict reloads the situation, also after an uncertain result", async () => {
  answering("/returns", () => Response.json({ code: "BUSINESS_CONFLICT" }, { status: 409 }));
  assert.equal((await submit({ command: given })).kind, "stale");
  assert.equal((await submit({ lockedAttempt: { key: KEY, command: given, pin: null } })).kind, "stale");
});

test("a manager sends no return and no replacement", async () => {
  currentOrganization = organization({ role: "manager" });
  for (const command of [given, right]) assert.equal((await submit({ command })).kind, "refused");
  assert.equal(dispatchedTo("/returns").length + dispatchedTo("/replacements").length, 0);
});

test("each effect says what is owed before and after the cancellation", () => {
  assert.match(effectText("membership_cancelled", false, "35000"), /est annulé.*ne doit rien/);
  assert.match(effectText("unpaid_again", false, "20000"), /redevient non payé : 200,00.MAD à encaisser/);
  assert.match(effectText("unpaid_again", true, "20000"), /est redevenu non payé/);
  assert.match(effectText("period_cancelled", true, null), /sans montant/);
  assert.equal(effectText(null, false, null), "Aucun abonnement ne change.");
});

test("a server-demanded PIN reveals the field even when the policy was off", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "owner@example.test" },
        organizations: [currentOrganization],
        platformAdmin: false,
      });
    }
    return Response.json({ code: "CASH_CODE_REQUIRED", message: "cash code required" }, { status: 403 });
  };

  const outcome = await submit({ pin: null, cashPinRequired: false });
  assert.equal(outcome.kind, "refused");
  assert.equal(outcome.pinDemanded, true, "the refusal demands the PIN");
  assert.match(outcome.notice, /code de caisse/);

  const state = { ...initialCorrectionState, pinDemanded: outcome.pinDemanded };
  assert.equal(correctionPinShown(state, false), true, "the field survives with the policy off");
  assert.equal(correctionPinShown(state, true), true);

  assert.equal(correctionPinSetupNeeded(state, false, false), true, "no configured code offers the setup flow");
  assert.equal(correctionPinSetupNeeded(state, false, true), true, "a server-demanded code overrides a stale configured flag after a reset");
  assert.equal(correctionPinDemandResolved(state, 0), false, "the demand is active until a code is saved afterwards");
  assert.equal(correctionPinDemandResolved(state, 1), true, "a code saved after the demand resolves it");
  assert.equal(correctionPinSetupNeeded(state, false, true, 1), false, "once saved, a configured code only needs the field");
  const demanded = { ...state, notice: "Votre code de caisse n’est pas configuré." };
  assert.equal(correctionDisplayNotice(demanded, 0), "Votre code de caisse n’est pas configuré.", "the required-code notice shows until a code is saved");
  assert.equal(correctionDisplayNotice(demanded, 1), "Votre code de caisse a été enregistré. Reprenez votre opération.", "saving the code replaces the stale required notice with the resume action");
  assert.equal(correctionDisplayNotice({ ...demanded, notice: "Code de caisse incorrect." }, 1), "Code de caisse incorrect.", "a later outcome replaces the resume notice");
  assert.equal(correctionDisplayNotice({ ...demanded, notice: "Paiement annulé." }, 1), "Paiement annulé.", "a recorded correction replaces the resume notice");
  assert.equal(correctionPinSetupNeeded(initialCorrectionState, false, false), false, "no PIN demand offers no setup");
});

test("a refused reversal under the required PIN reports the server message without demanding a PIN", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "owner@example.test" },
        organizations: [currentOrganization],
        platformAdmin: false,
      });
    }
    return Response.json({ code: "CASH_CODE_INVALID", message: "Code de caisse incorrect." }, { status: 403 });
  };
  const outcome = await submit({ pin: "5614", cashPinRequired: true });
  assert.equal(outcome.kind, "refused");
  assert.equal(outcome.pinDemanded, false, "the policy already showed the field");
  assert.match(outcome.notice, /incorrect/);
});

test("an in-validated reason refuses the submission before any dispatch", async () => {
  const outcome = await submit({ reason: "   " });
  assert.equal(outcome.kind, "invalid");
  assert.equal(dispatchedReversals().length, 0, "the reversal never left the server");
});

test("a network failure keeps the retry on the same idempotency key", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "owner@example.test" },
        organizations: [currentOrganization],
        platformAdmin: false,
      });
    }
    throw new TypeError("fetch failed");
  };
  const uncertain = await submit({ reason: "Erreur de montage", pin: "5614" });
  assert.equal(uncertain.kind, "uncertain");
  assert.match(uncertain.notice, /Réponse indisponible/);
  assert.equal(dispatchedReversals().length, 1, "an uncertain result never auto-retries");

  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "owner@example.test" },
        organizations: [currentOrganization],
        platformAdmin: false,
      });
    }
    return Response.json({ id: PAYMENT_ID, amountMinor: "30000", receivedAt: "2026-11-29T10:30:00.000Z", reversal: { reversedAt: "2026-11-29T12:00:00.000Z" } });
  };
  const retry = await submit({ key: id(31), reason: "Changed", pin: "9999", lockedAttempt: uncertain.attempt });
  assert.equal(retry.kind, "recorded");
  assert.equal(dispatchedReversals().length, 2);
  assert.equal(dispatchedReversals()[0].headers["idempotency-key"], KEY, "the retry reuses the same key");
  assert.equal(dispatchedReversals()[1].headers["idempotency-key"], KEY);
  assert.equal(dispatchedReversals()[0].body, dispatchedReversals()[1].body);
  assert.deepEqual(JSON.parse(dispatchedReversals()[1].body), { reason: "Erreur de montage", pin: "5614" });
});

test("a refusal during reconciliation preserves the original uncertain attempt", async () => {
  const defaultResponse = respond;
  respond = (call) => {
    if (call.url.includes("/reversals")) throw new TypeError("fetch failed");
    return defaultResponse(call);
  };
  const initial = await submit();
  assert.equal(initial.kind, "uncertain");

  respond = (call) => call.url.includes("/reversals")
    ? Response.json({ code: "FORBIDDEN" }, { status: 403 })
    : defaultResponse(call);
  const retry = await submit({ lockedAttempt: initial.attempt, cashPinRequired: true });
  assert.equal(retry.kind, "uncertain");
  assert.equal(retry.attempt, initial.attempt);
  assert.equal(dispatchedReversals().length, 2);
});

test("a retry refused for its code keeps the key and the data, and a new code records it", async () => {
  for (const [code, notice, pinDemanded] of [
    ["CASH_CODE_INVALID", /incorrect/, false], ["CASH_CODE_LOCKED", /15 minutes/, false], ["CASH_CODE_REQUIRED", /pas configuré/, true],
  ]) {
    calls.length = 0;
    const accepted = respond;
    const reversal = (answer) => { respond = (call) => call.url.includes("/reversals") ? answer() : accepted(call); };
    reversal(() => { throw new TypeError("fetch failed"); });
    let state = correctionAnswered(initialCorrectionState, await submit({ pin: "1111", cashPinRequired: true }), 0);
    assert.equal(correctionPinShown(state, true), false, "a lost answer asks for nothing");
    assert.equal(correctionRetry(state, "9999"), state.attempt, "without a refused code the retry is identical");

    reversal(() => Response.json({ code }, { status: 403 }));
    state = correctionAnswered(state, await submit({ lockedAttempt: correctionRetry(state, null) }), 0);
    assert.match(state.notice, notice, code);
    assert.equal(state.pinDemanded, pinDemanded, code);
    assert.equal(correctionPinShown(state, false), true, code);
    assert.equal(correctionPinSetupNeeded(state, false, true), pinDemanded, code);
    assert.equal(correctionMayClose(state, false), false, "the first result is still unknown");

    reversal(() => { throw new TypeError("fetch failed"); });
    state = correctionAnswered(state, await submit({ lockedAttempt: correctionRetry(state, "5614") }), 1);
    assert.equal(correctionPinShown(state, true), false, "the new code stays with the attempt after another lost answer");

    respond = accepted;
    state = correctionAnswered(state, await submit({ lockedAttempt: correctionRetry(state, null) }), 1);
    assert.match(state.notice, /Paiement annulé/, code);
    assert.equal(state.attempt, null);
    const posts = dispatchedReversals();
    assert.deepEqual(posts.map((post) => post.headers["idempotency-key"]), [KEY, KEY, KEY, KEY]);
    assert.deepEqual(posts.map((post) => JSON.parse(post.body)), ["1111", "1111", "5614", "5614"].map((pin) => ({ reason: "Erreur de montage", pin })));
  }
});

test("the page behind is refreshed after a recorded change, a conflict or a cancellation it did not show", async () => {
  const read = (reversal) => ({ result: "ready", timeZone: "Africa/Casablanca", correction: { payment: { reversal } } });
  const cancelled = read({ reason: "Erreur" });
  assert.equal(correctionLoaded(initialCorrectionState, cancelled, false).changed, true);
  for (const [outcome, listed] of [[cancelled, true], [read(null), false], [{ result: "denied" }, false], [{ result: "unavailable" }, false]]) {
    assert.equal(correctionLoaded(initialCorrectionState, outcome, listed).changed, false);
  }

  assert.equal(correctionAnswered(initialCorrectionState, await submit(), 0).changed, true);
  assert.equal(correctionAnswered(initialCorrectionState, await submit({ reason: " " }), 0).changed, false);
  answering("/returns", () => Response.json({ code: "BUSINESS_CONFLICT" }, { status: 409 }));
  const stale = correctionAnswered(initialCorrectionState, await submit({ command: given }), 0);
  assert.equal(stale.changed, true);
  assert.equal(correctionLoaded(stale, { result: "unavailable" }, true).changed, true, "a failed reload keeps the request");
  assert.equal(correctionAnswered(stale, await submit({ reason: " " }), 0).changed, true, "a later refusal keeps the request");
});

test("a response without a reversal cannot confirm the correction", async () => {
  const defaultResponse = respond;
  respond = (call) => call.url.includes("/reversals")
    ? Response.json({ id: PAYMENT_ID, amountMinor: "30000", receivedAt: "2026-11-29T10:30:00.000Z", reversal: null })
    : defaultResponse(call);

  const outcome = await submit();
  assert.equal(outcome.kind, "uncertain");
  assert.equal(dispatchedReversals().length, 1);
});

after(() => {
  globalThis.fetch = realFetch;
});
