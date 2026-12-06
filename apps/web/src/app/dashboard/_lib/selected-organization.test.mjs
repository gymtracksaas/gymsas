import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const mocks = new Map([
  ["next/navigation", "export function redirect(path) { throw new Error(path); }"],
  ["@/lib/api/me-context", "export function getMeContext() { throw new Error('Unexpected fallback context'); }"],
]);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const source = mocks.get(specifier);
    return source
      ? { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true }
      : nextResolve(specifier, context);
  },
});
const { resolveSelectedOrganization, selectedOrganization, selectedOwnerOrganization } =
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
  const result = (reason) => ({ getContext: async () => ({ ok: false, reason }) });
  await assert.rejects(selectedOrganization(undefined, path, result("unauthenticated")), { message: "/login" });
  await assert.rejects(selectedOrganization(undefined, path, result("forbidden")), { message: "/no-access" });
  assert.deepEqual(await selectedOrganization(undefined, path, result("unavailable")), { failure: "unavailable" });
});

test("Owner pages match an authorized organization case-insensitively", async () => {
  const request = context(owner, staff);
  assert.deepEqual(await selectedOwnerOrganization(owner.id.toUpperCase(), path, request), {
    organizationId: owner.id,
    organization: owner,
  });
  assert.deepEqual(await selectedOwnerOrganization(staff.id, path, request), { failure: "forbidden" });
  assert.deepEqual(await resolveSelectedOrganization(staff.id, request), { organization: staff });
  assert.deepEqual(await resolveSelectedOrganization("other", request), { failure: "forbidden" });
  await assert.rejects(selectedOwnerOrganization([owner.id, staff.id], path, request), {
    message: "/select-organization",
  });
});
