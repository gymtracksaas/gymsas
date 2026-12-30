import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = new URL("../../../", pathToFileURL(`${HERE}${path.sep}`));
const API_LIBRARY_PATH = new URL("lib/api/", WEB_SRC).href;

const HEADERS_STUB = `
export async function cookies() {
  return { get: (name) => name === "gymtrack-session-revision" && globalThis.__optionsProbe.revision !== null ? { value: globalThis.__optionsProbe.revision } : undefined };
}
`;
const API_AUTH_STUB = `
export async function getRequestAuth() {
  return globalThis.__optionsProbe.auth;
}
`;

const probe = {
  revision: "rev-1",
  auth: { user: { id: "00000000-0000-4000-8000-000000000010", email: "owner@example.test" }, accessToken: "verified-token" },
};
globalThis.__optionsProbe = probe;

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/headers") return { url: "test-stub:next-headers", shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY_PATH)) {
      return { url: "test-stub:api-auth", shortCircuit: true };
    }
    if (specifier.startsWith("@/")) return nextResolve(new URL(`${specifier.slice(2)}.ts`, WEB_SRC).href, context);
    if (context.parentURL?.startsWith(WEB_SRC.href) && /^\.{1,2}\/[A-Za-z0-9/_-]+$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test-stub:next-headers") return { format: "module", source: HEADERS_STUB, shortCircuit: true };
    if (url === "test-stub:api-auth") return { format: "module", source: API_AUTH_STUB, shortCircuit: true };
    return nextLoad(url, context);
  },
});

process.env.NEXT_PUBLIC_API_URL = "https://api.example.test";
const { loadStaffRoleOptions } = await import("../staff/role-options.ts");
const { loadMemberOffers } = await import("../memberships/member-offers.ts");
const { loadRegistrationPlans } = await import("../members/register-plans.ts");

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORGANIZATION_ID = id(1);
const calls = [];
let respond;
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), headers: init.headers });
  return respond(String(url));
};

beforeEach(() => {
  calls.length = 0;
  probe.revision = "rev-1";
  respond = () => { throw new Error("no API answer configured"); };
});

const rolePage = { items: [], limit: 100, offset: 0, hasMore: false, catalog: { catalogVersion: 1, items: [] } };
const plan = (overrides = {}) => ({
  id: id(12), organizationId: ORGANIZATION_ID, name: "Mensuel", price: "300.00", currency: "MAD", durationMonths: 1, isActive: true, ...overrides,
});
const planPage = (items) => ({ items, limit: 100, offset: 0, hasMore: false });
const failure = (status) => Response.json({ statusCode: status, message: "refused" }, { status });

test("role options make exactly one bounded read and no context read", async () => {
  respond = () => Response.json(rolePage);
  const result = await loadStaffRoleOptions(ORGANIZATION_ID, "rev-1");
  assert.deepEqual(result, { kind: "ready", page: rolePage });
  assert.deepEqual(calls.map(({ url }) => new URL(url).pathname + new URL(url).search), ["/staff-roles?limit=100&offset=0"]);
  assert.equal(calls[0].headers["x-organization-id"], ORGANIZATION_ID);
});

test("role options refuse a changed session, a foreign payload and forged input before any read", async () => {
  respond = () => Response.json(rolePage);
  assert.deepEqual(await loadStaffRoleOptions(ORGANIZATION_ID, "rev-0"), { kind: "denied" });
  probe.revision = null;
  assert.deepEqual(await loadStaffRoleOptions(ORGANIZATION_ID, "rev-1"), { kind: "denied" });
  assert.deepEqual(await loadStaffRoleOptions("not-a-uuid", null), { kind: "denied" });
  assert.deepEqual(await loadStaffRoleOptions({ id: ORGANIZATION_ID }, "rev-1"), { kind: "denied" });
  assert.deepEqual(await loadStaffRoleOptions(ORGANIZATION_ID, 7), { kind: "denied" });
  assert.equal(calls.length, 0);
  probe.revision = "rev-1";
  respond = () => Response.json({ ...rolePage, items: [{ id: id(9), organizationId: id(2), name: "Foreign", catalogVersion: 1, permissions: [], createdAt: "2026-11-01T10:00:00.000Z" }] });
  assert.deepEqual(await loadStaffRoleOptions(ORGANIZATION_ID, "rev-1"), { kind: "unavailable" }, "another organization's role is never an option");
});

test("role option denials and outages stay distinct and are never ready", async () => {
  for (const [status, kind] of [[401, "denied"], [403, "denied"], [409, "unavailable"], [503, "unavailable"]]) {
    respond = () => failure(status);
    assert.deepEqual(await loadStaffRoleOptions(ORGANIZATION_ID, "rev-1"), { kind }, String(status));
  }
});

test("registration plans make one active-plan read and map only the option fields", async () => {
  respond = () => Response.json(planPage([plan()]));
  const result = await loadRegistrationPlans(ORGANIZATION_ID, "rev-1");
  assert.deepEqual(result, { kind: "ready", plans: [{ id: id(12), name: "Mensuel", price: "300.00", durationMonths: 1 }] });
  assert.deepEqual(calls.map(({ url }) => new URL(url).pathname + new URL(url).search), ["/membership-plans?limit=100&offset=0&isActive=true"]);
});

test("registration plans reject disabled, foreign or malformed plans and forbidden readers", async () => {
  for (const items of [[plan({ isActive: false })], [plan({ organizationId: id(2) })]]) {
    respond = () => Response.json(planPage(items));
    assert.deepEqual(await loadRegistrationPlans(ORGANIZATION_ID, "rev-1"), { kind: "unavailable" });
  }
  respond = () => failure(403);
  assert.deepEqual(await loadRegistrationPlans(ORGANIZATION_ID, "rev-1"), { kind: "denied" });
  respond = () => failure(503);
  assert.deepEqual(await loadRegistrationPlans(ORGANIZATION_ID, "rev-1"), { kind: "unavailable" });
});

test("registration plans refuse a changed session or forged input before any read", async () => {
  respond = () => Response.json(planPage([plan()]));
  assert.deepEqual(await loadRegistrationPlans(ORGANIZATION_ID, "other"), { kind: "denied" });
  assert.deepEqual(await loadRegistrationPlans("../x", "rev-1"), { kind: "denied" });
  assert.deepEqual(await loadRegistrationPlans(ORGANIZATION_ID, undefined), { kind: "denied" });
  assert.equal(calls.length, 0);
});

test("offers are asked for only by the forms that show them", async () => {
  respond = () => Response.json(planPage([plan({ offers: [] })]));
  await loadRegistrationPlans(ORGANIZATION_ID, "rev-1", true);
  await loadRegistrationPlans(ORGANIZATION_ID, "rev-1", "yes");
  assert.deepEqual(calls.map(({ url }) => new URL(url).search), ["?limit=100&offset=0&isActive=true&include=offers", "?limit=100&offset=0&isActive=true"]);
});

test("the offers of one member take one read, and none for a forged or old session", async () => {
  const quote = { version: "a".repeat(64), lines: [{ kind: "membership", label: "Mensuel", quantity: 1, amountMinor: "25000" }], totalMinor: "25000" };
  const offer = { id: id(40), name: "Rentrée", endsOn: null, priceMinor: "25000", quote };
  respond = () => Response.json(planPage([plan({ offers: [offer] }), plan({ id: id(13) })]));
  assert.deepEqual(await loadMemberOffers(ORGANIZATION_ID, id(5), "rev-1"), { ok: true, offers: { [id(12)]: [offer], [id(13)]: [] } });
  assert.deepEqual(calls.map(({ url }) => new URL(url).search), [`?limit=100&offset=0&isActive=true&memberId=${id(5)}`]);
  calls.length = 0;
  for (const [organization, member, revision] of [["../x", id(5), "rev-1"], [ORGANIZATION_ID, "../x", "rev-1"], [ORGANIZATION_ID, id(5), "rev-0"]]) {
    assert.deepEqual(await loadMemberOffers(organization, member, revision), { ok: false });
  }
  assert.equal(calls.length, 0);
  respond = () => Response.json(planPage([plan({ organizationId: id(2) })]));
  assert.deepEqual(await loadMemberOffers(ORGANIZATION_ID, id(5), "rev-1"), { ok: false });
  respond = () => failure(503);
  assert.deepEqual(await loadMemberOffers(ORGANIZATION_ID, id(5), "rev-1"), { ok: false });
});
