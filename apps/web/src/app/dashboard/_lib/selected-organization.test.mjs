import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const mocks = new Map([
  ["next/navigation", "export function redirect(path) { throw new Error(path); }"],
  ["@/lib/api/me-context", "export function getMeContext() { throw new Error('Unexpected fallback context'); }"],
  ["@/lib/api/workspace-bootstrap", "export const SESSION_INVALIDATED_REAUTH_PATH = '/login?reauth=1';"],
]);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const source = mocks.get(specifier);
    return source
      ? { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true }
      : nextResolve(specifier, context);
  },
});
const { resolveSelectedOrganization, selectedOrganization, selectedOwnerRead } =
  await import("./selected-organization.ts");
hooks.deregister();

const owner = { id: "owner-org", role: "owner" };
const staff = { id: "staff-org", role: "staff" };
const context = (...organizations) => ({ getContext: async () => ({ ok: true, context: { organizations } }) });
const path = "/dashboard/payments";

test("supplied route hints pass through for validation by feature requests", async () => {
  const values = [owner.id, staff.id];
  assert.deepEqual(await selectedOrganization(values, path), { organizationId: values });
});

test("missing hints route according to the live organization count", async () => {
  await assert.rejects(selectedOrganization(undefined, path, context()), { message: "/no-access" });
  await assert.rejects(selectedOrganization(undefined, path, context(owner)), {
    message: `${path}?organization=${owner.id}`,
  });
  await assert.rejects(selectedOrganization(undefined, path, context(owner, staff)), {
    message: "/select-organization",
  });
});

test("access failures redirect and outages remain renderable", async () => {
  const result = (reason, code) => ({ getContext: async () => ({ ok: false, reason, ...(code ? { code } : {}) }) });
  await assert.rejects(selectedOrganization(undefined, path, result("unauthenticated")), { message: "/login" });
  await assert.rejects(selectedOrganization(undefined, path, result("unauthenticated", "SESSION_INVALIDATED")), { message: "/login?reauth=1" });
  await assert.rejects(selectedOrganization(undefined, path, result("forbidden")), { message: "/no-access" });
  assert.deepEqual(await selectedOrganization(undefined, path, result("unavailable")), { failure: "unavailable" });
});

test("organization resolution matches an authorized organization case-insensitively", async () => {
  const request = context(owner, staff);
  assert.deepEqual(await resolveSelectedOrganization(staff.id, request), { organization: staff });
  assert.deepEqual(await resolveSelectedOrganization("other", request), { failure: "forbidden" });
});

const ORG = "00000000-0000-4000-8000-000000000001";
const noContext = { getContext: async () => { throw new Error("Unexpected context call"); } };
const ownerOrg = { id: ORG, role: "owner" };

test("Owner reads take their organization from the single projected read", async () => {
  const seen = [];
  const outcome = await selectedOwnerRead(ORG.toUpperCase(), path, noContext, async (id) => {
    seen.push(id);
    return { ok: true, data: { items: [] }, organization: ownerOrg };
  });
  assert.deepEqual(seen, [ORG]);
  assert.equal(outcome.organizationId, ORG);
  assert.deepEqual(outcome.organization, ownerOrg);
  assert.deepEqual(outcome.result.data, { items: [] });
});

test("Owner reads refuse non-owners, malformed selections and failed reads without data", async () => {
  const read = (result) => async () => result;
  assert.deepEqual(await selectedOwnerRead(ORG, path, noContext, read({ ok: true, data: 1, organization: { id: ORG, role: "manager" } })), { failure: "forbidden", organization: { id: ORG, role: "manager" } });
  assert.deepEqual(await selectedOwnerRead(ORG, path, noContext, read({ ok: false, failure: "forbidden" })), { failure: "forbidden" });
  assert.deepEqual(await selectedOwnerRead(ORG, path, noContext, read({ ok: false, failure: "unavailable" })), { failure: "unavailable" });
  assert.deepEqual(await selectedOwnerRead("not-a-uuid", path, noContext, () => { throw new Error("dispatched"); }), { failure: "forbidden" });
  await assert.rejects(selectedOwnerRead(ORG, path, noContext, read({ ok: false, failure: "unauthenticated" })), { message: "/login" });
});

test("Owner reads without a selection route through live context before any read", async () => {
  const neverRead = () => { throw new Error("dispatched"); };
  await assert.rejects(selectedOwnerRead(undefined, path, context(owner, staff), neverRead), { message: "/select-organization" });
  await assert.rejects(selectedOwnerRead([ORG, ORG], path, context(owner), neverRead), { message: `${path}?organization=${owner.id}` });
  await assert.rejects(selectedOwnerRead(undefined, path, context(), neverRead), { message: "/no-access" });
});
