import module from "node:module";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";

const CUSTOMER_API_PATH = new URL("../../../lib/api/customer-api.ts", import.meta.url).href;
const API_LIBRARY_PATH = new URL("../../../lib/api/", import.meta.url).href;

const stubs = {
  "test-stub:next-cache": "export function revalidatePath(path) { globalThis.__planActionsProbe.revalidated.push(path); }",
  "test-stub:next-navigation": "export const RedirectType = { push: 'push', replace: 'replace' }; export function redirect(url, type = 'push') { throw new Error('NEXT_REDIRECT:' + type + ':' + url); }",
  "test-stub:api-auth": "export async function getRequestAuth() { return globalThis.__planActionsProbe.auth; }",
};

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/cache") return { url: "test-stub:next-cache", shortCircuit: true };
    if (specifier === "next/navigation") return { url: "test-stub:next-navigation", shortCircuit: true };
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API_PATH, shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY_PATH)) {
      return { url: "test-stub:api-auth", shortCircuit: true };
    }
    if (specifier === "./contracts") return nextResolve("./contracts.ts", context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (Object.hasOwn(stubs, url)) return { format: "module", source: stubs[url], shortCircuit: true };
    return nextLoad(url, context);
  },
});

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORGANIZATION_ID = id(1);
const PLAN_ID = id(2);
const probe = { auth: { user: { id: id(10), email: "staff@example.test" }, accessToken: "verified-token" }, revalidated: [] };
globalThis.__planActionsProbe = probe;
process.env.NEXT_PUBLIC_API_URL = "https://api.example.test";

const { createPlanAction, updatePlanAction } = await import("./actions.ts");

const plan = {
  id: PLAN_ID, organizationId: ORGANIZATION_ID, name: "Monthly", description: null, durationMonths: 1,
  price: "250.00", currency: "MAD", isActive: true,
  createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
};

const calls = [];
const bodies = [];
let respond;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  calls.push(`${init.method ?? "GET"} ${new URL(url).pathname}`);
  bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : null);
  return respond();
};
after(() => { globalThis.fetch = realFetch; });
beforeEach(() => {
  calls.length = 0;
  bodies.length = 0;
  probe.revalidated = [];
});

function planForm() {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    organizationId: ORGANIZATION_ID, planId: PLAN_ID, name: "Monthly", durationMonths: "1", price: "250.00", currency: "MAD", isActive: "true",
  })) form.set(key, value);
  return form;
}

test("a popup plan update refreshes only after the popup closes", async () => {
  respond = () => Response.json(plan);
  const form = planForm();
  form.set("inDialog", "true");
  assert.deepEqual(await updatePlanAction({ message: null }, form), {
    message: null,
    savedHref: `/dashboard/plans/${PLAN_ID}?organization=${ORGANIZATION_ID}`,
    refreshOnClose: true,
  });
  assert.deepEqual(calls, [`PATCH /membership-plans/${PLAN_ID}`]);
  assert.deepEqual(probe.revalidated, []);
});

for (const [name, action, write, expectedRedirect] of [
  ["create", createPlanAction, "POST /membership-plans", `NEXT_REDIRECT:replace:/dashboard/plans?organization=${ORGANIZATION_ID}&created=${PLAN_ID}`],
  ["update", updatePlanAction, `PATCH /membership-plans/${PLAN_ID}`, `NEXT_REDIRECT:push:/dashboard/plans/${PLAN_ID}?organization=${ORGANIZATION_ID}`],
]) {
  test(`plan ${name} is one scoped write and redirects to the expected destination`, async () => {
    respond = () => Response.json(plan);
    const tampered = planForm();
    tampered.set("currency", "EUR");
    await assert.rejects(action({ message: null }, tampered), {
      message: expectedRedirect,
    });
    assert.deepEqual(calls, [write]);
    assert.equal(bodies[0]?.currency, "MAD");
    assert.equal(probe.revalidated[0], "/dashboard/plans");
  });

  test(`plan ${name} keeps every API refusal definite`, async () => {
    for (const [status, code, message] of [
      [403, "FORBIDDEN", "Seul un propriétaire peut gérer les formules de cette salle."],
      [409, "ORGANIZATION_NOT_ACTIVE", "Cette salle est en lecture seule tant qu’elle n’est pas active."],
      [404, "NOT_FOUND", "Cette formule n’est pas disponible dans la salle sélectionnée."],
      [401, "UNAUTHENTICATED", "Votre session est terminée. Reconnectez-vous."],
    ]) {
      calls.length = 0;
      respond = () => Response.json({ statusCode: status, code, message: "refused" }, { status });
      assert.deepEqual(await action({ message: null }, planForm()), { message });
      assert.deepEqual(calls, [write], `${code}: one write, no context read`);
    }
    assert.deepEqual(probe.revalidated, []);
  });

  test(`plan ${name} reports an outage or an unusable answer during the save as unconfirmed`, async () => {
    for (const answer of [
      () => { throw new TypeError("fetch failed"); },
      () => Response.json({ statusCode: 503, code: "SERVICE_UNAVAILABLE", message: "down" }, { status: 503 }),
      () => Response.json({ ...plan, id: "not-a-plan" }),
      () => Response.json({ ...plan, organizationId: id(9) }),
    ]) {
      calls.length = 0;
      respond = answer;
      const state = await action({ message: null }, planForm());
      assert.match(state.message, /pas pu confirmer/);
      assert.deepEqual(calls, [write], "the save is dispatched once");
    }
    assert.deepEqual(probe.revalidated, []);
  });
}
