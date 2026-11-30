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

const { listLedgerAssistants, listPayments, loadCashSummary, loadDashboardHomeData } = await import("./data.ts");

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

const staffMember = (n, overrides = {}) => ({
  id: id(n),
  organizationId: ORGANIZATION_ID,
  authUserId: id(n + 100),
  displayName: `Assistant ${n}`,
  contactEmail: `assistant-${n}@example.test`,
  customRoleId: null,
  customRoleName: null,
  assignmentRevision: 1,
  role: null,
  status: "active",
  revokedAt: null,
  siteIds: [id(2)],
  createdAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const staffPage = (items, offset = 0, hasMore = false) =>
  Response.json({ items, limit: 100, offset, hasMore });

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
    if (url.includes("/membership-deadlines?")) return Response.json({ items: [], limit: 6, offset: 0, hasMore: false });
    if (url.includes("/staff?")) return staffPage([], 0, false);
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

test("the dashboard loader performs zero summary requests for revenue-private roles", async () => {
  for (const role of [
    organization({ role: "manager" }),
    custom(["payments.collect", "periods.read", "memberships.read", "members.read"]),
  ]) {
    calls.length = 0;
    const loaded = await loadDashboardHomeData(role);
    assert.equal(loaded.summary, null, `${role.role} receives no summary result at all`);
    assert.equal(dispatched("/payments/summary").length, 0,
      `${role.role} never triggers GET /payments/summary`);
    assert.equal(dispatched("/payments?").length, 0, `${role.role} never triggers the ledger`);
    assert.ok(loaded.upcoming && loaded.expired, `${role.role} still loads the action lists`);
    assert.equal(dispatched("/membership-deadlines?").length, 2);
  }
});

test("the dashboard loader fetches every allowed source for an owner", async () => {
  const loaded = await loadDashboardHomeData(organization());
  assert.ok(loaded.upcoming?.ok);
  assert.ok(loaded.expired?.ok);
  assert.equal(loaded.summary?.ok, true);
  assert.equal(dispatched("/payments/summary").length, 1);
  assert.equal(dispatched("/membership-deadlines?").length, 2);
});

test("a mid-session refusal reaches the dashboard with a notice state and no totals", async () => {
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
  const loaded = await loadDashboardHomeData(organization());
  assert.ok(loaded.summary);
  assert.equal(loaded.summary.ok, false, "the refusal renders the notice branch, not totals");
  assert.equal("data" in loaded.summary, false);
  assert.equal(loaded.summary.failure, "forbidden");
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

test("the assistant directory keeps deactivated collectors and pages to its end", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "staff@example.test" },
        organizations: [currentOrganization],
        platformAdmin: false,
      });
    }
    if (url.includes("offset=0")) {
      return staffPage([
        staffMember(21, { status: "deactivated", revokedAt: "2026-06-01T00:00:00.000Z" }),
        staffMember(22),
      ], 0, true);
    }
    if (url.includes("offset=100")) {
      return staffPage([staffMember(23)], 100, false);
    }
    throw new Error("unexpected staff page " + url);
  };

  const result = await listLedgerAssistants(ORGANIZATION_ID);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.assistants, [
    { authUserId: id(121), label: "Assistant 21" },
    { authUserId: id(122), label: "Assistant 22" },
    { authUserId: id(123), label: "Assistant 23" },
  ], "a deactivated collector stays selectable");
  assert.equal(dispatched("/staff?").length, 2, "the directory pages until hasMore is false");
  assert.equal(dispatched("/staff?").some((call) => call.url.includes("offset=100")), true);
});

test("the assistant directory stops at its bounded page cap", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "staff@example.test" },
        organizations: [currentOrganization],
        platformAdmin: false,
      });
    }
    const offset = Number(new URL(url).searchParams.get("offset"));
    return staffPage([staffMember(21 + offset / 100)], offset, true);
  };

  const result = await listLedgerAssistants(ORGANIZATION_ID);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.assistants.length, 10, "at most the bounded page count is loaded");
  assert.equal(dispatched("/staff?").length, 10);
});

test("a non-owner is refused the assistant directory without keeping a payload", async () => {
  currentOrganization = organization({ role: "manager" });
  const result = await listLedgerAssistants(ORGANIZATION_ID);
  assert.equal(result.ok, false);
  assert.equal("assistants" in result, false);
  assert.equal(dispatched("/staff?").length, 1, "the loop stops at the refused first page");
});

after(() => {
  globalThis.fetch = realFetch;
});
