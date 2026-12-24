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
  return globalThis.__pinProbe.auth;
}
`;

const NEXT_CACHE_STUB = `
export function revalidatePath(path) {
  globalThis.__pinProbe.revalidated.push(path);
}
`;

globalThis.__pinProbe = {
  auth: { user: { id: "00000000-0000-4000-8000-000000000010", email: "owner@example.test" }, accessToken: "verified-token" },
  revalidated: [],
};

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/cache") return { url: "test-stub:next-cache", shortCircuit: true };
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API_PATH, shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY_PATH)) {
      return { url: "test-stub:api-auth", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test-stub:next-cache") {
      return { format: "module", source: NEXT_CACHE_STUB, shortCircuit: true };
    }
    if (url === "test-stub:api-auth") {
      return { format: "module", source: API_AUTH_STUB, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { resetStaffCashPin, setCashPinPolicy } = await import("./pin-actions.ts");

const API_URL = "https://api.example.test";
process.env.NEXT_PUBLIC_API_URL = API_URL;

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORGANIZATION_ID = id(1);
const STAFF_MEMBERSHIP_ID = id(5);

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
let storedPolicy = false;
const calls = [];
let respond = () => {
  throw new Error("no API answer configured");
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  calls.push({ method: (init.method ?? "GET").toUpperCase(), url: String(url), body: init.body });
  return respond({ method: (init.method ?? "GET").toUpperCase(), url: String(url) });
};

beforeEach(() => {
  calls.length = 0;
  currentOrganization = organization();
  storedPolicy = true;
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "owner@example.test" },
        organizations: [currentOrganization],
        platformAdmin: false,
      });
    }
    if (url.includes("/payments/cash-pin-policy")) return Response.json({ cashPinRequired: storedPolicy });
    if (url.includes("/cash-pin/reset")) return Response.json({ reset: true });
    throw new Error("unexpected dispatch to " + url);
  };
});

const dispatched = (fragment, method) =>
  calls.filter((call) => call.url.includes(fragment) && (!method || call.method === method));

test("an active owner toggles the payment PIN policy", async () => {
  const result = await setCashPinPolicy(ORGANIZATION_ID, true);
  assert.equal(result.ok, true);
  assert.equal(result.data.cashPinRequired, true);

  const patches = dispatched("/payments/cash-pin-policy", "PATCH");
  assert.equal(patches.length, 1);
  assert.deepEqual(JSON.parse(patches[0].body), { cashPinRequired: true });
});

test("the toggle reports the stored state, not the requested one", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "owner@example.test" },
        organizations: [currentOrganization],
        platformAdmin: false,
      });
    }
    return Response.json({ cashPinRequired: false });
  };
  const result = await setCashPinPolicy(ORGANIZATION_ID, true);
  assert.equal(result.ok, true);
  assert.equal(result.data.cashPinRequired, false, "a diverging stored state is surfaced as-is");
});

test("a manager or a custom role never dispatches the policy toggle", async () => {
  currentOrganization = organization({ role: "manager" });
  const manager = await setCashPinPolicy(ORGANIZATION_ID, true);
  assert.equal(manager.ok, false);
  assert.equal(dispatched("/cash-pin-policy").length, 0, "the PATCH never left the server");

  currentOrganization = organization({
    role: "custom",
    customRole: { id: id(9), name: "Front desk", permissions: ["payments.collect", "payments.summary.read", "periods.read"] },
  });
  const customCollector = await setCashPinPolicy(ORGANIZATION_ID, true);
  assert.equal(customCollector.ok, false);
  assert.equal(dispatched("/cash-pin-policy").length, 0);
});

test("a suspended organization never dispatches the policy toggle", async () => {
  currentOrganization = organization({ status: "suspended" });
  const result = await setCashPinPolicy(ORGANIZATION_ID, false);
  assert.equal(result.ok, false);
  assert.equal(dispatched("/cash-pin-policy").length, 0);
});

test("an active owner resets a staff member's cash PIN", async () => {
  const result = await resetStaffCashPin(ORGANIZATION_ID, STAFF_MEMBERSHIP_ID);
  assert.equal(result.ok, true);
  assert.equal(result.data, true);
  const posts = dispatched(`/staff/${STAFF_MEMBERSHIP_ID}/cash-pin/reset`, "POST");
  assert.equal(posts.length, 1);
});

test("a non-owner never dispatches the staff PIN reset", async () => {
  currentOrganization = organization({ role: "manager" });
  const result = await resetStaffCashPin(ORGANIZATION_ID, STAFF_MEMBERSHIP_ID);
  assert.equal(result.ok, false);
  assert.equal(dispatched("/cash-pin/reset").length, 0, "the reset never left the server");
});

test("a mid-session withdrawal of the Owner grant is a graceful refusal", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "owner@example.test" },
        organizations: [currentOrganization],
        platformAdmin: false,
      });
    }
    return Response.json({ code: "FORBIDDEN", message: "forbidden" }, { status: 403 });
  };
  const result = await setCashPinPolicy(ORGANIZATION_ID, true);
  assert.equal(result.ok, false);
  assert.match(result.message, /Seul un propriétaire/);
  assert.equal(result.ok === true, false, "no invented success");
});

after(() => {
  globalThis.fetch = realFetch;
});
