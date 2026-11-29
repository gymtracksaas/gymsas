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
  return globalThis.__ledgerProbe.auth;
}
`;

globalThis.__ledgerProbe = {
  auth: { user: { id: "00000000-0000-4000-8000-000000000010", email: "staff@example.test" }, accessToken: "verified-token" },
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

const { listPayments, loadCashSummary } = await import("./data.ts");

const API_URL = "https://api.example.test";
process.env.NEXT_PUBLIC_API_URL = API_URL;

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORGANIZATION_ID = id(1);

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

const custom = (permissions) => organization({
  role: "custom",
  customRole: { id: id(9), name: "Front desk", permissions },
});

const bucket = { count: 1, netAmountMinor: "30000", reversedCount: 0, reversedAmountMinor: "0" };
const summaryPayload = () => ({
  currency: "MAD",
  today: bucket, week: bucket, month: bucket,
  sites: [], assistants: [],
});

let currentOrganization = organization();
const calls = [];
let respond = () => {
  throw new Error("no API answer configured");
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  calls.push({ method: (init.method ?? "GET").toUpperCase(), url: String(url) });
  return respond({ method: (init.method ?? "GET").toUpperCase(), url: String(url) });
};

beforeEach(() => {
  calls.length = 0;
  currentOrganization = organization();
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "staff@example.test" },
        organizations: [currentOrganization],
        platformAdmin: false,
      });
    }
    if (url.includes("/payments/summary")) return Response.json(summaryPayload());
    if (url.includes("/payments?")) return Response.json({ items: [], limit: 25, offset: 0, hasMore: false });
    throw new Error("unexpected dispatch to " + url);
  };
});

const dispatched = (fragment) => calls.filter((call) => call.url.includes(fragment) && !call.url.includes("/v1/me/context"));

test("an owner fetches the revenue summary", async () => {
  const result = await loadCashSummary(ORGANIZATION_ID);
  assert.equal(result.ok, true);
  assert.equal(result.data.today.netAmountMinor, "30000");
  assert.equal(dispatched("/payments/summary").length, 1);
});

test("the dashboard fetch gate refuses a summary request for revenue-private roles", async () => {
  const { canReadCashSummary } = await import("../deadlines/contracts.ts");
  assert.equal(canReadCashSummary(organization()), true);
  assert.equal(canReadCashSummary(custom(["payments.summary.read", "payments.collect", "periods.read"])), true);
  assert.equal(canReadCashSummary(organization({ role: "manager" })), false,
    "the dashboard never calls loadCashSummary for a legacy manager");
  assert.equal(canReadCashSummary(custom(["payments.collect", "periods.read", "memberships.read", "members.read"])), false,
    "the dashboard never calls loadCashSummary for a payments.collect-only assistant");
});

test("a refused or denied summary result never carries totals", async () => {
  currentOrganization = organization({ role: "manager" });
  const refused = await loadCashSummary(ORGANIZATION_ID);
  assert.equal(refused.ok, false, "the manager's payload is discarded, even if the API answered");

  currentOrganization = organization({ role: "owner" });
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "staff@example.test" },
        organizations: [currentOrganization],
        platformAdmin: false,
      });
    }
    return Response.json({ code: "FORBIDDEN", message: "forbidden" }, { status: 403 });
  };
  const denied = await loadCashSummary(ORGANIZATION_ID);
  assert.equal(denied.ok, false);
  assert.equal(denied.failure, "forbidden", "a mid-session 403 is a graceful refusal, not an outage");
  assert.equal("data" in denied, false);
});

test("the ledger list carries the site and assistant filters", async () => {
  const result = await listPayments(ORGANIZATION_ID, { recordedByAuthUserId: id(3), receivedFrom: "2026-11-01" }, 0);
  assert.equal(result.ok, true);
  const sent = dispatched("/payments?")[0];
  assert.match(sent.url, new RegExp(`recordedByAuthUserId=${id(3)}`));
  assert.match(sent.url, /receivedFrom=2026-11-01/);
});

test("a non-owner is refused the ledger list", async () => {
  currentOrganization = organization({ role: "manager" });
  const result = await listPayments(ORGANIZATION_ID, {}, 0);
  assert.equal(result.ok, false, "the manager's ledger payload is discarded");
  assert.equal("data" in result, false);
});

after(() => {
  globalThis.fetch = realFetch;
});
