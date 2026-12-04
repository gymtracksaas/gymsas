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
    if (specifier === "@/lib/api/server-api") return nextResolve(new URL("server-api.ts", API_LIBRARY_PATH).href, context);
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

const { canReadCashSummary } = await import("../deadlines/contracts.ts");
const { POST: postCollectorSearch } = await import("./collector-search/route.ts");
const { listPayments, loadDashboardOverview, resolveLedgerCollector, searchLedgerCollectors } = await import("./data.ts");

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
const overviewResponse = (...sections) => new Response(
  sections.map(section => JSON.stringify(section) + "\n").join(""),
  { headers: { "content-type": "application/x-ndjson" } },
);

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
  const request = { method: (init.method ?? "GET").toUpperCase(), url: String(url), headers: init.headers };
  calls.push(request);
  return respond({ ...request, signal: init.signal });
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
    if (url.endsWith("/dashboard-overview")) return overviewResponse(
      { upcoming: { items: [], hasMore: false } },
      { expired: { items: [], hasMore: false } },
      { summary: summaryPayload() },
    );
    if (url.includes("/payments?")) return Response.json({ items: [], limit: 25, offset: 0, hasMore: false });
    if (url.includes("/membership-deadlines?")) return Response.json({ items: [], hasMore: false });
    if (url.includes("/staff?")) return staffPage([], 0, false);
    throw new Error("unexpected dispatch to " + url);
  };
});

const dispatched = (fragment) => calls.filter((call) => call.url.includes(fragment) && !call.url.includes("/v1/me/context"));

test("an owner fetches all three sections with one overview request", async () => {
  const result = loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: true, showCash: true });
  assert.equal((await result.summary).today.netAmountMinor, "30000");
  assert.deepEqual((await result.upcoming).items, []);
  assert.deepEqual((await result.expired).items, []);
  assert.equal(dispatched("/dashboard-overview").length, 1);
  assert.equal(dispatched("/payments/summary").length, 0);
  assert.equal(dispatched("/membership-deadlines").length, 0);
});

test("Manager and custom non-revenue roles discard summary fields", async () => {
  for (const role of [
    organization({ role: "manager" }),
    custom(["payments.collect", "periods.read", "memberships.read", "members.read"]),
  ]) {
    currentOrganization = role;
    assert.equal(canReadCashSummary(role), false);
    const result = loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: true, showCash: canReadCashSummary(role) });
    assert.deepEqual((await result.upcoming).items, []);
    assert.equal(await result.summary, null);
  }
});

test("an invalid or omitted section leaves valid sibling data available", async () => {
  const fallback = respond;
  respond = ({ url }) => url.endsWith("/dashboard-overview")
    ? overviewResponse({ upcoming: { items: [], hasMore: false } }, { summary: {} })
    : fallback({ url });
  const result = loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: true, showCash: true });
  assert.deepEqual((await result.upcoming).items, []);
  assert.equal(await result.expired, null);
  assert.equal(await result.summary, null);
});

test("an overview denied after context resolution carries no data", async () => {
  const fallback = respond;
  respond = ({ url }) => url.endsWith("/dashboard-overview")
    ? Response.json({ code: "FORBIDDEN", message: "forbidden" }, { status: 403 })
    : fallback({ url });
  const result = loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: true, showCash: true });
  assert.deepEqual(await Promise.all(Object.values(result)), [null, null, null]);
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

test("listing payments makes no eager staff calls", async () => {
  const result = await listPayments(ORGANIZATION_ID, {}, 0);
  assert.equal(result.ok, true);
  assert.equal(dispatched("/staff?").length, 0);
});

test("resolveLedgerCollector normalizes UUID casing and returns the matching collector", async () => {
  const mixedId = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    if (url.includes("/staff?")) {
      const parsed = new URL(url);
      assert.equal(parsed.searchParams.get("authUserId"), mixedId.toUpperCase());
      return Response.json({ items: [staffMember(3, { authUserId: mixedId })], limit: 1, offset: 0, hasMore: false });
    }
    throw new Error("unexpected dispatch to " + url);
  };
  const result = await resolveLedgerCollector(ORGANIZATION_ID, mixedId.toUpperCase());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.collector, { authUserId: mixedId, label: "Assistant 3" });
});

test("resolveLedgerCollector resolves a historical deactivated collector", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    if (url.includes("/staff?")) {
      return Response.json({ items: [staffMember(7, { status: "deactivated", revokedAt: "2026-06-01T00:00:00.000Z" })], limit: 1, offset: 0, hasMore: false });
    }
    throw new Error("unexpected dispatch to " + url);
  };
  const result = await resolveLedgerCollector(ORGANIZATION_ID, id(107));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.collector?.authUserId, id(107));
});

test("resolveLedgerCollector propagates lookup failures", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    if (url.includes("/staff?")) {
      return Response.json({ code: "FORBIDDEN", message: "forbidden" }, { status: 403 });
    }
    throw new Error("unexpected dispatch to " + url);
  };
  const result = await resolveLedgerCollector(ORGANIZATION_ID, id(3));
  assert.equal(result.ok, false);
  assert.equal("collector" in result, false);
});

test("resolveLedgerCollector is refused for a non-owner", async () => {
  currentOrganization = organization({ role: "manager" });
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    if (url.includes("/staff?")) {
      return Response.json({ code: "FORBIDDEN", message: "forbidden" }, { status: 403 });
    }
    throw new Error("unexpected dispatch to " + url);
  };
  const result = await resolveLedgerCollector(ORGANIZATION_ID, id(3));
  assert.equal(result.ok, false);
  assert.equal("collector" in result, false);
});

test("resolveLedgerCollector uses the selected organization", async () => {
  const otherOrganizationId = id(5);
  const otherOrganization = organization({ id: otherOrganizationId });
  currentOrganization = otherOrganization;
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    if (url.includes("/staff?")) {
      return Response.json({ items: [], limit: 1, offset: 0, hasMore: false });
    }
    throw new Error("unexpected dispatch to " + url);
  };
  const result = await resolveLedgerCollector(otherOrganizationId, id(3));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.collector, null);
});

test("searchLedgerCollectors pages on demand and keeps deactivated collectors", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    const parsed = new URL(url);
    const offset = Number(parsed.searchParams.get("offset") ?? "0");
    if (offset === 0) {
      return staffPage([
        staffMember(21, { status: "deactivated", revokedAt: "2026-06-01T00:00:00.000Z" }),
        staffMember(22),
      ], 0, true);
    }
    if (offset === 100) {
      return staffPage([staffMember(23)], 100, false);
    }
    throw new Error("unexpected staff page " + url);
  };
  const first = await searchLedgerCollectors({ organizationId: ORGANIZATION_ID, query: "", offset: 0 });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.hasMore, true);
  assert.equal(first.items.length, 2);
  const second = await searchLedgerCollectors({ organizationId: ORGANIZATION_ID, query: "", offset: 100 });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.hasMore, false);
  assert.equal(second.items.length, 1);
});

test("collector search forwards literal terms and uses the API's filtered page", async () => {
  const defaultRespond = respond;
  respond = (request) => {
    if (!request.url.includes("/staff?")) return defaultRespond(request);
    const params = new URL(request.url).searchParams;
    assert.equal(params.get("q"), "%_!&+");
    assert.equal(params.get("offset"), "100");
    return staffPage([staffMember(22)], 100, false);
  };
  const result = await searchLedgerCollectors({ organizationId: ORGANIZATION_ID, query: " %_!&+ ", offset: 100 });
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 1);
  assert.equal(result.hasMore, false);
});

test("collector search relays cancellation to a slow upstream fetch and the next search succeeds", async () => {
  const first = new AbortController();
  const upstream = Promise.withResolvers();
  const defaultRespond = respond;
  let staffCalls = 0;
  respond = (request) => {
    if (!request.url.includes("/staff?")) return defaultRespond(request);
    if (++staffCalls > 1) return staffPage([staffMember(22)]);
    upstream.resolve(request.signal);
    return new Promise((resolve, reject) => {
      request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
      first.signal.addEventListener("abort", () => resolve(staffPage([staffMember(21)])), { once: true });
    });
  };
  const search = (query, signal) => postCollectorSearch(new Request("https://web.example.test/collector-search", {
    method: "POST",
    body: JSON.stringify({ organizationId: ORGANIZATION_ID, query, offset: 0 }),
    signal,
  }));

  const superseded = search("21", first.signal);
  const upstreamSignal = await upstream.promise;
  assert.equal(upstreamSignal.aborted, false);
  first.abort();
  await superseded;
  assert.equal(upstreamSignal.aborted, true);

  const latest = await search("22");
  const outcome = await latest.json();
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.items.map(({ value }) => value), [staffMember(22).authUserId]);
});

test("an already cancelled collector search makes no upstream request", async () => {
  await searchLedgerCollectors({ organizationId: ORGANIZATION_ID, query: "", offset: 0 }, AbortSignal.abort());
  assert.deepEqual(calls, []);
});

test("searchLedgerCollectors is refused for a non-owner", async () => {
  currentOrganization = organization({ role: "manager" });
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    if (url.includes("/staff?")) {
      return Response.json({ code: "FORBIDDEN", message: "forbidden" }, { status: 403 });
    }
    throw new Error("unexpected dispatch to " + url);
  };
  const result = await searchLedgerCollectors({ organizationId: ORGANIZATION_ID, query: "", offset: 0 });
  assert.equal(result.ok, false);
  assert.equal("items" in result, false);
});

test("resolveLedgerCollector keeps a held old-organization lookup from shadowing a newer one", async () => {
  const otherOrganizationId = id(5);
  const otherOrganization = organization({ id: otherOrganizationId });

  let releaseFirst = () => {};
  const heldFirst = new Promise(resolve => { releaseFirst = resolve; });
  let resolveFirstStarted = () => {};
  const firstStarted = new Promise(resolve => { resolveFirstStarted = resolve; });
  let staffCalls = 0;

  respond = async ({ url, headers }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "staff@example.test" },
        organizations: [currentOrganization, otherOrganization],
        platformAdmin: false,
      });
    }
    if (url.includes("/staff?")) {
      staffCalls += 1;
      const callNo = staffCalls;
      const organizationId = new Headers(headers ?? {}).get("x-organization-id");
      if (callNo === 1) {
        resolveFirstStarted();
        await heldFirst;
      }
      const authUserId = organizationId === otherOrganizationId.toLowerCase() ? id(200) : id(100);
      return Response.json({ items: [staffMember(1, { authUserId, organizationId })], limit: 1, offset: 0, hasMore: false });
    }
    throw new Error("unexpected dispatch to " + url);
  };

  currentOrganization = organization();
  const firstPromise = resolveLedgerCollector(ORGANIZATION_ID, id(100));
  try {
    await firstStarted;
    const second = await resolveLedgerCollector(otherOrganizationId, id(200));
    assert.equal(second.ok, true);
    if (second.ok) assert.equal(second.collector?.authUserId, id(200));
    releaseFirst();
    const first = await firstPromise;
    assert.equal(first.ok, true);
    if (first.ok) assert.equal(first.collector?.authUserId, id(100));
  } finally {
    releaseFirst();
  }
});

after(() => {
  globalThis.fetch = realFetch;
});
