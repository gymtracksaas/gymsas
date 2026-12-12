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
  initialReverseDialogState,
  reversalDisplayNotice,
  reversalPinDemandResolved,
  reversalPinSetupNeeded,
  reverseDialogOpenToggled,
  reverseDialogPinShown,
  submitReversal,
} = await import("./reverse-dialog-flow.ts");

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

const submit = (overrides = {}) => submitReversal({
  organizationId: ORGANIZATION_ID,
  paymentId: PAYMENT_ID,
  key: KEY,
  reason: "Erreur de montage",
  pin: null,
  cashPinRequired: false,
  ...overrides,
});

const dispatchedReversals = () => calls.filter((call) => call.url.includes("/reversals") && call.method === "POST");

test("clicking the trigger opens the dialog and closing resets it", () => {
  const opened = reverseDialogOpenToggled(initialReverseDialogState, true, false);
  assert.equal(opened.open, true, "the trigger's open request must never be ignored");
  assert.equal(initialReverseDialogState.open, false, "the closed state is not mutated");

  const closed = reverseDialogOpenToggled({ ...opened, done: true, notice: "x" }, false, false);
  assert.equal(closed.open, false);
  assert.equal(closed.done, false);
  assert.equal(closed.notice, "");

  const kept = reverseDialogOpenToggled(opened, false, true);
  assert.equal(kept, opened, "a close request during the in-flight submit is ignored");
});

test("the dialog submits the reversal after the trigger opens it", async () => {
  let dialog = reverseDialogOpenToggled(initialReverseDialogState, true, false);
  assert.equal(dialog.open, true);

  const outcome = await submit({ pin: null, cashPinRequired: false });
  assert.equal(outcome.kind, "recorded");
  assert.match(outcome.notice, /Correction enregistrée/);

  const posts = dispatchedReversals();
  assert.equal(posts.length, 1, "the submit path reached the API exactly once");
  assert.equal(posts[0].headers["idempotency-key"], KEY);
  assert.deepEqual(JSON.parse(posts[0].body), { reason: "Erreur de montage" });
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

  const state = { ...initialReverseDialogState, pinDemanded: outcome.pinDemanded };
  assert.equal(reverseDialogPinShown(state, false), true, "the field survives with the policy off");
  assert.equal(reverseDialogPinShown(state, true), true);
  const reopened = reverseDialogOpenToggled(state, false, false);
  assert.equal(reverseDialogPinShown(reopened, false), true, "the field survives reopening");

  assert.equal(reversalPinSetupNeeded(state, false, false), true, "no configured code offers the setup flow");
  assert.equal(reversalPinSetupNeeded(state, false, true), true, "a server-demanded code overrides a stale configured flag after a reset");
  assert.equal(reversalPinDemandResolved(state, 0), false, "the demand is active until a code is saved afterwards");
  assert.equal(reversalPinDemandResolved(state, 1), true, "a code saved after the demand resolves it");
  assert.equal(reversalPinSetupNeeded(state, false, true, 1), false, "once saved, a configured code only needs the field");
  const demanded = { ...state, notice: "Votre code de caisse n’est pas configuré." };
  assert.equal(reversalDisplayNotice(demanded, 0), "Votre code de caisse n’est pas configuré.", "the required-code notice shows until a code is saved");
  assert.equal(reversalDisplayNotice(demanded, 1), "Votre code de caisse a été enregistré. Reprenez votre opération.", "saving the code replaces the stale required notice with the resume action");
  assert.equal(reversalDisplayNotice({ ...demanded, notice: "Code de caisse incorrect." }, 1), "Code de caisse incorrect.", "a later outcome replaces the resume notice");
  assert.equal(reversalDisplayNotice({ ...demanded, notice: "Correction enregistrée." }, 1), "Correction enregistrée.", "a recorded correction replaces the resume notice");
  assert.equal(reversalPinSetupNeeded(initialReverseDialogState, false, false), false, "no PIN demand offers no setup");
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
  const uncertain = await submit({ reason: "  Erreur de montage  ", pin: "5614" });
  assert.equal(uncertain.kind, "uncertain");
  assert.match(uncertain.notice, /Réponse indisponible/);
  const openState = { ...initialReverseDialogState, open: true, attempt: uncertain.attempt };
  assert.equal(reverseDialogOpenToggled(openState, false, false), openState);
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
    ? Response.json({ code: "CASH_CODE_REQUIRED" }, { status: 403 })
    : defaultResponse(call);
  const retry = await submit({ lockedAttempt: initial.attempt, cashPinRequired: true });
  assert.equal(retry.kind, "uncertain");
  assert.equal(retry.attempt, initial.attempt);
  assert.equal(dispatchedReversals().length, 2);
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
