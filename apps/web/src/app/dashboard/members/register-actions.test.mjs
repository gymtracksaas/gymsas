import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CUSTOMER_API_PATH = pathToFileURL(path.join(HERE, "../../../lib/api/customer-api.ts")).href;
const API_LIBRARY_PATH = pathToFileURL(path.join(HERE, "../../../lib/api/")).href;

const NEXT_CACHE_STUB = `
export function revalidatePath(path, type) {
  globalThis.__registerProbe.revalidated.push({ path, type });
}
`;

const NEXT_NAVIGATION_STUB = `
export function redirect(url) {
  globalThis.__registerProbe.redirects.push(url);
  const error = new Error("NEXT_REDIRECT:" + url);
  error.digest = "NEXT_REDIRECT;replace;" + url + ";303;";
  throw error;
}
`;

const API_AUTH_STUB = `
export async function getRequestAuth() {
  return globalThis.__registerProbe.auth;
}
`;

const probe = {
  auth: { user: { id: "00000000-0000-4000-8000-000000000010", email: "staff@example.test" }, accessToken: "verified-token" },
  revalidated: [],
  redirects: [],
};
globalThis.__registerProbe = probe;

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/cache") return { url: "test-stub:next-cache", shortCircuit: true };
    if (specifier === "next/navigation") return { url: "test-stub:next-navigation", shortCircuit: true };
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API_PATH, shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY_PATH)) {
      return { url: "test-stub:api-auth", shortCircuit: true };
    }
    if (specifier === "./contracts") return nextResolve("./contracts.ts", context);
    if (specifier === "./register-contract") return nextResolve("./register-contract.ts", context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test-stub:next-cache") {
      return { format: "module", source: NEXT_CACHE_STUB, shortCircuit: true };
    }
    if (url === "test-stub:next-navigation") {
      return { format: "module", source: NEXT_NAVIGATION_STUB, shortCircuit: true };
    }
    if (url === "test-stub:api-auth") {
      return { format: "module", source: API_AUTH_STUB, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { lookupRegistrationReceiptAction, registerAndCollectAction } = await import("./actions.ts");

const API_URL = "https://api.example.test";
process.env.NEXT_PUBLIC_API_URL = API_URL;

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORGANIZATION_ID = id(1);
const SITE_ID = id(2);
const MEMBER_ID = id(3);
const PLAN_ID = id(12);
const ATTEMPT_KEY = id(44);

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
  planId: PLAN_ID,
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
  plan: { id: PLAN_ID, name: "Mensuel", durationMonths: 1 },
  startDate: "2026-11-01",
  endDate: "2026-11-30",
  nextPaymentDate: "2026-11-30",
  amountMinor: "30000",
  currency: "MAD",
  recordedAt: "2026-11-01T10:30:00.000Z",
};

const owner = {
  id: ORGANIZATION_ID,
  name: "Gym",
  role: "owner",
  status: "active",
  sites: [{ id: SITE_ID, name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: true,
  hasCashPin: true,
};

const calls = [];
let respond = () => {
  throw new Error("no API answer configured");
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const method = (init.method ?? "GET").toUpperCase();
  const target = String(url);
  calls.push({ method, url: target, body: init.body, headers: init.headers });
  return respond({ method, url: target, body: init.body });
};

let contextOrganizations = [owner];

beforeEach(() => {
  calls.length = 0;
  probe.revalidated = [];
  probe.redirects = [];
  contextOrganizations = [owner];
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) return contextResponse();
    return Response.json({ member, membership, periodId: id(31), receipt });
  };
});

function contextResponse() {
  return Response.json({
    user: { id: id(10), email: "staff@example.test" },
    organizations: contextOrganizations,
    platformAdmin: false,
  });
}

function serverError() {
  return Response.json(
    { statusCode: 500, error: "Internal Server Error", code: "INTERNAL_ERROR", message: "boom" },
    { status: 500 },
  );
}

function clientError(status, code) {
  return Response.json({ statusCode: status, error: "Bad Request", code, message: "refused" }, { status });
}

function registrationForm(overrides = {}) {
  const form = new FormData();
  form.set("organizationId", ORGANIZATION_ID);
  form.set("siteId", SITE_ID);
  form.set("idempotencyKey", ATTEMPT_KEY);
  form.set("fullName", "Amina Idrissi");
  form.set("planId", PLAN_ID);
  form.set("startDate", "2026-11-01");
  form.set("phone", "0612345678");
  form.set("pin", "5614");
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) form.delete(key);
    else form.set(key, value);
  }
  return form;
}

const registerCalls = () => calls.filter((call) => call.url.endsWith("/members/register-and-collect"));

test("a paid registration dispatches one idempotent POST and shows the receipt summary", async () => {
  const state = await registerAndCollectAction({ message: null }, registrationForm());

  const dispatched = registerCalls();
  assert.equal(dispatched.length, 1);
  assert.deepEqual(calls.map((call) => call.method), ["POST"], "the API authorizes the write without a context read");
  assert.equal(dispatched[0].headers["idempotency-key"], ATTEMPT_KEY);
  assert.deepEqual(JSON.parse(dispatched[0].body), {
    siteId: SITE_ID,
    fullName: "Amina Idrissi",
    planId: PLAN_ID,
    phone: "0612345678",
    startDate: "2026-11-01",
    pin: "5614",
    confirmedDuplicateIds: [],
  });
  assert.equal(state.outcomeUnknown, undefined);
  assert.equal(state.memberId, MEMBER_ID);
  assert.equal(state.receipt.amountMinor, "30000");
  assert.equal(state.receipt.member.memberCode, "124");
  assert.equal(state.receipt.member.memberNumber, "GT-000123");
  assert.deepEqual(probe.redirects, []);
  assert.deepEqual(probe.revalidated, [], "a confirmed registration never re-renders the register page or reloads its plans");
});

test("a free-plan registration never sends a pin and reports the exempt receipt", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) return contextResponse();
    return Response.json({
      member, membership, periodId: id(31),
      receipt: { ...receipt, paymentId: null, exempt: true, amountMinor: "0" },
    });
  };

  const state = await registerAndCollectAction({ message: null }, registrationForm({ pin: undefined }));
  assert.deepEqual(JSON.parse(registerCalls()[0].body).pin, undefined);
  assert.equal(state.receipt.exempt, true);
  assert.equal(state.receipt.paymentId, null);
  assert.equal(state.receipt.amountMinor, "0");
});

test("a retry after an unknown outcome reuses the same idempotency key and verifies the result", async () => {
  let attempts = 0;
  respond = ({ method, url }) => {
    if (url.endsWith("/v1/me/context")) return contextResponse();
    if (method === "POST") {
      attempts += 1;
      return attempts === 1 ? serverError() : Response.json({ member, membership, periodId: id(31), receipt });
    }
    return Response.json({ member, membership, periodId: id(31), receipt });
  };

  const uncertain = await registerAndCollectAction({ message: null }, registrationForm());
  assert.equal(uncertain.outcomeUnknown, true, "an unconfirmed collection is reported as unresolved");
  assert.match(uncertain.message, /pas pu confirmer/);
  assert.equal(registerCalls().length, 1);
  assert.deepEqual(probe.revalidated, [], "an unresolved collection never revalidates");

  const verified = await registerAndCollectAction(uncertain, registrationForm());
  assert.equal(registerCalls().length, 2, "the retry re-dispatches the same operation");
  assert.equal(registerCalls()[1].headers["idempotency-key"], ATTEMPT_KEY, "the retry reuses the same idempotency key");
  assert.deepEqual(JSON.parse(registerCalls()[1].body), JSON.parse(registerCalls()[0].body), "the retry keeps the same body");
  assert.equal(verified.outcomeUnknown, undefined, "the replay resolves the outcome");
  assert.equal(verified.memberId, MEMBER_ID);
  assert.deepEqual(probe.revalidated, []);
});

test("a possible duplicate stops the registration as a certain answer and the confirmed one keeps the key", async () => {
  const possibleDuplicates = [{ id: id(51), memberCode: "124", fullName: "Karim Idrissi", firstName: "Karim", lastName: "Idrissi", siteId: SITE_ID, siteName: "Centre", samePhone: true, sameName: false }];
  respond = () => Response.json({ possibleDuplicates });
  const warned = await registerAndCollectAction({ message: null }, registrationForm());
  assert.deepEqual(warned, { message: null, possibleDuplicates });

  respond = () => Response.json({ member, membership, periodId: id(31), receipt }, { status: 201 });
  const created = await registerAndCollectAction(warned, registrationForm({ confirmedDuplicateIds: id(51) }));
  assert.equal(created.memberId, MEMBER_ID);
  assert.equal(created.possibleDuplicates, undefined);
  assert.deepEqual(registerCalls().map((call) => JSON.parse(call.body).confirmedDuplicateIds), [[], [id(51)]]);
  assert.deepEqual(registerCalls().map((call) => call.headers["idempotency-key"]), [ATTEMPT_KEY, ATTEMPT_KEY]);
});

test("a definite refusal keeps its guidance and never revalidates", async () => {
  respond = ({ method, url }) => {
    if (url.endsWith("/v1/me/context")) return contextResponse();
    if (method === "POST") return clientError(400, "INVALID_MEMBER_PHONE");
    return Response.json({ member, membership, periodId: id(31), receipt });
  };

  const refused = await registerAndCollectAction({ message: null }, registrationForm());
  assert.equal(refused.outcomeUnknown, undefined);
  assert.match(refused.message, /06 12 34 56 78 ou \+212 6 12 34 56 78, ou un numéro étranger/);
  assert.equal(registerCalls().length, 1);
  assert.deepEqual(probe.revalidated, []);

  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) return contextResponse();
    return clientError(403, "FORBIDDEN");
  };
  const forbidden = await registerAndCollectAction({ message: null }, registrationForm());
  assert.equal(forbidden.message, "Vous n’avez pas accès à cette salle ou à ce site.");
  assert.equal(registerCalls().length, 2);
});

test("an incomplete form dispatches nothing at all", async () => {
  const state = await registerAndCollectAction({ message: null }, registrationForm({ idempotencyKey: undefined }));
  assert.match(state.message, /Saisissez les informations du membre/);
  assert.equal(calls.length, 0, "not even the context is read");
  assert.deepEqual(probe.revalidated, []);
});

test("an API refusal for an unassigned site is phrased from live context and never revalidates", async () => {
  contextOrganizations = [{
    ...owner,
    sites: [{ id: id(4), name: "Elsewhere", timezone: "Africa/Casablanca" }],
  }];
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) return contextResponse();
    return clientError(403, "FORBIDDEN");
  };

  const state = await registerAndCollectAction({ message: null }, registrationForm());
  assert.equal(state.message, "Vous n’avez pas accès à cette salle ou à ce site.");
  assert.equal(state.outcomeUnknown, undefined);
  assert.equal(state.memberId, undefined);
  assert.equal(registerCalls().length, 1);
  assert.deepEqual(probe.revalidated, []);
});

test("a mid-session cash-code requirement is a recovery signal, not a dead end", async () => {
  let attempts = 0;
  respond = ({ method, url }) => {
    if (url.endsWith("/v1/me/context")) return contextResponse();
    if (method === "POST") {
      attempts += 1;
      return attempts === 1 ? clientError(400, "CASH_CODE_REQUIRED") : Response.json({ member, membership, periodId: id(31), receipt });
    }
    return Response.json({ member, membership, periodId: id(31), receipt });
  };

  const refused = await registerAndCollectAction({ message: null }, registrationForm());
  assert.equal(refused.outcomeUnknown, undefined);
  assert.equal(refused.code, "CASH_CODE_REQUIRED", "the state carries the recovery signal");
  assert.match(refused.message, /« Mon code de caisse »/);
  assert.equal(registerCalls().length, 1);
  assert.deepEqual(probe.revalidated, []);

  const recovered = await registerAndCollectAction(refused, registrationForm());
  assert.equal(registerCalls().length, 2);
  assert.equal(registerCalls()[1].headers["idempotency-key"], ATTEMPT_KEY, "the recovery retry keeps the same idempotency key");
  assert.equal(recovered.code, undefined);
  assert.equal(recovered.memberId, MEMBER_ID);
  assert.equal(recovered.receipt.amountMinor, "30000");
});

test("a custom role without the collect grants is told the real cause of the API refusal", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) return contextResponse();
    return clientError(403, "FORBIDDEN");
  };
  contextOrganizations = [{
    ...owner,
    role: "custom",
    customRole: {
      id: id(9),
      name: "Front desk",
      permissions: ["members.create", "members.read", "plans.read", "memberships.create", "memberships.read", "periods.generate", "periods.read"],
    },
  }];
  const state = await registerAndCollectAction({ message: null }, registrationForm());
  assert.equal(state.recovery, "permission", "the form can hide the code request");
  assert.match(state.message, /pas l’autorisation d’encaisser.*propriétaire de la salle.*droits de votre rôle/);
  assert.equal(state.memberId, undefined);
  assert.equal(registerCalls().length, 1);
  assert.deepEqual(probe.revalidated, []);
});

after(() => {
  globalThis.fetch = realFetch;
});

test("the registration and recovered receipts carry the time formatted by the web server", async () => {
  const state = await registerAndCollectAction({ message: null },
    registrationForm({ ["siteTimeZone:" + SITE_ID]: "Africa/Casablanca" }));
  assert.match(state.receipt.recordedAtText, /01\/11\/2026.*10:30:00/);

  respond = () => Response.json({ status: "found", receipt });
  const found = await lookupRegistrationReceiptAction(ORGANIZATION_ID, ATTEMPT_KEY, { [SITE_ID]: "Africa/Casablanca" });
  assert.equal(found.receipt.recordedAtText, state.receipt.recordedAtText);
});

test("receipt recovery dispatches only the scoped read and never separately fetches context", async () => {
  respond = ({ url }) => url.endsWith("/v1/me/context")
    ? contextResponse()
    : Response.json({ status: "found", receipt });
  const result = await lookupRegistrationReceiptAction(ORGANIZATION_ID, ATTEMPT_KEY);
  assert.equal(result.status, "found");
  assert.deepEqual(calls.map(({ method, url }) => [method, new URL(url).pathname]), [
    ["GET", "/members/register-and-collect/receipt"],
  ]);
  const headers = new Headers(calls[0]?.headers);
  assert.equal(headers.get("x-organization-id"), ORGANIZATION_ID);
  assert.equal(headers.get("idempotency-key"), ATTEMPT_KEY);
  assert.deepEqual(probe.revalidated, []);
});

test("a receipt lookup denied by the API never confirms the payment", async () => {
  respond = ({ url }) => url.endsWith("/v1/me/context")
    ? contextResponse()
    : Response.json({ code: "FORBIDDEN" }, { status: 403 });
  assert.deepEqual(await lookupRegistrationReceiptAction(ORGANIZATION_ID, ATTEMPT_KEY), { status: "unavailable" });
});

test("a registration whose member left the sites is never shown as not registered", async () => {
  respond = () => clientError(404, "NOT_FOUND");
  assert.deepEqual(await lookupRegistrationReceiptAction(ORGANIZATION_ID, ATTEMPT_KEY), { status: "inaccessible" });
});

test("a repeated registration whose member left the sites says that it exists and must not be collected again", async () => {
  respond = ({ url }) => url.endsWith("/v1/me/context") ? contextResponse() : clientError(404, "NOT_FOUND");
  const state = await registerAndCollectAction({ message: null, outcomeUnknown: true }, registrationForm());
  assert.match(state.message, /inscription existe déjà.*plus accessible depuis vos sites\. N’encaissez pas de nouveau/);
  assert.equal(registerCalls()[0].headers["idempotency-key"], ATTEMPT_KEY);
});

test("a replayed registration stays confirmed after the member moved", async () => {
  respond = () => Response.json({ member: { ...member, siteId: id(8) }, membership: { ...membership, siteId: id(8) }, periodId: id(31), receipt });
  const state = await registerAndCollectAction({ message: null, outcomeUnknown: true }, registrationForm());
  assert.equal(state.outcomeUnknown, undefined);
  assert.equal(state.receipt.site.id, SITE_ID);
});
