import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  canReadPlans,
  customGrantedPermissions,
  findCreatedPlan,
  parsePlanForm,
  parsePlanPrice,
  planFailureMessage,
  planPriceMessage,
  planReadDeniedMessage,
  validateMembershipPlan,
  validateMembershipPlanPage,
} from "./contracts.ts";

const plan = {
  id: "c8d54f4d-5156-4bdc-9a9d-4adf8b8e3eaf",
  organizationId: "457f4504-38ba-4b2a-9b32-93fb2a3e8ec3",
  name: "Monthly",
  description: null,
  durationMonths: 1,
  price: "300.00",
  currency: "MAD",
  isActive: true,
  createdAt: "2026-10-12T09:30:00.000Z",
  updatedAt: "2026-10-12T09:30:00.000Z",
};

test("validates exact decimal plan responses without converting price", () => {
  assert.equal(validateMembershipPlan(plan).price, "300.00");
  assert.equal(validateMembershipPlan({ ...plan, price: "9999999999.99" }).price, "9999999999.99");
  for (const price of [300, "300", "300.0", "300.000", "1e2", "10000000000.00"]) {
    assert.throws(() => validateMembershipPlan({ ...plan, price }));
  }
});

test("rejects plan values outside the resource contract", () => {
  for (const malformed of [
    { ...plan, name: " " },
    { ...plan, name: "x".repeat(151) },
    { ...plan, description: "x".repeat(2001) },
    { ...plan, durationMonths: 2147483648 },
    { ...plan, createdAt: "not-a-date" },
    { ...plan, updatedAt: "2026-02-30T12:00:00.000Z" },
  ]) assert.throws(() => validateMembershipPlan(malformed));
});

test("validates bounded list response and each plan", () => {
  const response = validateMembershipPlanPage({ items: [{ ...plan, secret: "not forwarded" }], limit: 25, offset: 0, hasMore: false }, { limit: 25, offset: 0 });
  assert.deepEqual(response.items, [plan]);
  assert.throws(() => validateMembershipPlanPage({ items: [{ ...plan, price: 300 }], limit: 25, offset: 0, hasMore: false }, { limit: 25, offset: 0 }));
  assert.throws(() => validateMembershipPlanPage({ items: [plan], limit: 101, offset: 0, hasMore: false }, { limit: 25, offset: 0 }));
  assert.throws(() => validateMembershipPlanPage({ items: Array(26).fill(plan), limit: 25, offset: 0, hasMore: false }, { limit: 25, offset: 0 }));
  assert.throws(() => validateMembershipPlanPage({ items: [plan], limit: 25, offset: 1, hasMore: false }, { limit: 25, offset: 0 }));
  assert.throws(() => validateMembershipPlanPage({ items: [plan], limit: 25, offset: 0, hasMore: true }, { limit: 25, offset: 0 }));
  assert.throws(() => validateMembershipPlanPage({ items: [], limit: 25, offset: 0, hasMore: true }, { limit: 25, offset: 0 }));
});

test("does not emit a next-page link beyond the supported offset boundary", async () => {
  const source = await readFile(new URL("./page.tsx", import.meta.url), "utf8");
  assert.match(source, /result\.data\.hasMore\s*&&\s*offset\s*<=\s*MAX_OFFSET\s*-\s*LIMIT/);
});

test("builds allowlisted plan fields and keeps price as an exact string", () => {
  const data = new FormData();
  data.set("name", "  Monthly  ");
  data.set("description", "  ");
  data.set("durationMonths", "1");
  data.set("price", "300.00");
  data.set("currency", "USD");
  data.set("isActive", "true");
  data.set("organizationId", "foreign input is excluded");
  assert.deepEqual(parsePlanForm(data), {
    ok: true,
    payload: { name: "Monthly", description: null, durationMonths: 1, price: "300.00", currency: "MAD", isActive: true },
  });
  for (const [input, price] of [
    ["200", "200.00"],
    ["200.5", "200.50"],
    ["200.05", "200.05"],
    ["200,5", "200.50"],
    ["200,05", "200.05"],
    ["0", "0.00"],
    ["0,00", "0.00"],
    ["300,00", "300.00"],
    ["300.00", "300.00"],
    ["299,90", "299.90"],
    ["9999999999.99", "9999999999.99"],
  ]) {
    data.set("price", input);
    const result = parsePlanForm(data);
    assert.equal(result.ok && result.payload.price, price, input);
  }
  for (const price of ["", "300.001", "300,001", "9999999999.999", "10000000000", "-200", "0200", "200.", "200,", "1,2,3", "1.2.3", "1,2.3", "1 000", "1e2", "300,00 MAD", ".5", ",5"]) {
    data.set("price", price);
    const result = parsePlanForm(data);
    assert.equal(result.ok, false, price);
    assert.equal(typeof result.priceError, "string", price);
  }
  data.set("price", "300.00");
  data.set("durationMonths", "24");
  const longest = parsePlanForm(data);
  assert.equal(longest.ok && longest.payload.durationMonths, 24);
  for (const duration of ["", "0", "-1", "1.5", "2e1", "25"]) {
    data.set("durationMonths", duration);
    assert.deepEqual(parsePlanForm(data), { ok: false }, duration);
  }
});

test("parses one decimal separator without treating the other separator or extra digits as a price", () => {
  assert.deepEqual(parsePlanPrice("300,00"), { ok: true, price: "300.00" });
  assert.deepEqual(parsePlanPrice("300.00"), { ok: true, price: "300.00" });
  assert.deepEqual(parsePlanPrice("300"), { ok: true, price: "300.00" });
  assert.deepEqual(parsePlanPrice(" 299,9 "), { ok: true, price: "299.90" });
  assert.deepEqual(parsePlanPrice("1,000"), { ok: false, reason: "precision" });
  assert.deepEqual(parsePlanPrice("1.000"), { ok: false, reason: "precision" });
  assert.deepEqual(parsePlanPrice("1.234,56"), { ok: false, reason: "separator" });
  assert.deepEqual(parsePlanPrice("1,2,3"), { ok: false, reason: "separator" });
  assert.deepEqual(parsePlanPrice("300,00 MAD"), { ok: false, reason: "format" });
  assert.deepEqual(parsePlanPrice("-300"), { ok: false, reason: "format" });
  assert.deepEqual(parsePlanPrice("300,"), { ok: false, reason: "format" });
  assert.deepEqual(parsePlanPrice(""), { ok: false, reason: "empty" });
  for (const reason of ["empty", "separator", "precision", "format"]) assert.match(planPriceMessage(reason), /\w/);
});

const ORG = "00000000-0000-4000-8000-000000000001";
const legacy = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [] };
const custom = (permissions) => ({
  id: ORG,
  name: "Gym",
  role: "custom",
  status: "active",
  sites: [],
  customRole: { id: "00000000-0000-4000-8000-000000000090", name: "Front desk", permissions },
});

test("a custom role reads organization plans only with the effective plans.read grant", () => {
  // The context carries EFFECTIVE grants only: a stored but not activated key
  // never appears here, so the web cannot offer a read the API would deny.
  assert.equal(canReadPlans(custom(["plans.read"])), true);
  assert.equal(canReadPlans(custom([])), false);
  assert.equal(canReadPlans(custom(["members.read"])), false);
  // Plans are organization-wide: a custom role needs no site assignment.
  assert.equal(canReadPlans(custom(["plans.read"])), true);
  // Legacy Owner and Manager keep their organization-wide Plan read.
  assert.equal(canReadPlans(legacy), true);
  assert.equal(canReadPlans({ ...legacy, role: "manager" }), true);
  // A legacy role has no custom-role block, so it exposes no grant list.
  assert.deepEqual(customGrantedPermissions(legacy), []);
  assert.deepEqual(customGrantedPermissions(custom(["plans.read"])), ["plans.read"]);
});

test("a Plan read denial names the real reason and never an outage", () => {
  // No access to the organization at all.
  assert.match(planReadDeniedMessage(undefined), /do not have access to this organization/);
  // A custom role without the Plan-read grant.
  assert.match(planReadDeniedMessage(custom([])), /does not include permission to view membership plans/);
  // The grant changed between the context read and the request.
  assert.match(planReadDeniedMessage(custom(["plans.read"])), /access to plans changed/);
  // A legacy role denied for another reason.
  assert.match(planReadDeniedMessage(legacy), /do not have permission to view plans/);
  // An outage keeps its own message and is never phrased as a denial.
  assert.match(planFailureMessage("unavailable"), /temporarily unavailable/);
  assert.doesNotMatch(planFailureMessage("unavailable"), /permission/);
});

test("custom staff are offered no Plan write control or form, and the API decides submitted saves", async () => {
  // The list page offers Add plan only to an active Owner.
  const list = await readFile(new URL("./page.tsx", import.meta.url), "utf8");
  assert.match(list, /const canWrite = organization\.role === "owner"/);
  // The creation page refuses a non-Owner before any API call.
  const create = await readFile(new URL("./new/screen.tsx", import.meta.url), "utf8");
  assert.match(create, /organization\.role !== "owner"/);
  // The edit page refuses a non-Owner before the Plan read, so a custom role
  // is told the truth instead of a Plan-read denial.
  const edit = await readFile(new URL("./[planId]/edit/screen.tsx", import.meta.url), "utf8");
  assert.match(edit, /organization\.role !== "owner"/);
  assert.match(edit, /Only an Owner can manage membership plans/);
  const actions = await readFile(new URL("./actions.ts", import.meta.url), "utf8");
  assert.equal(actions.match(/createCustomerApiRequester\(\)\.mutate<MembershipPlan>/g)?.length, 2);
  assert.doesNotMatch(actions, /authorizeOrganization|getContext|requestCustomerApi/);
});

test("findCreatedPlan resolves only a matching plan in the loaded organization list", () => {
  const duplicateNamePlan = { ...plan, id: "00000000-0000-4000-8000-000000000055" };
  const foreignOrgPlan = { ...plan, id: "00000000-0000-4000-8000-000000000066", organizationId: "00000000-0000-4000-8000-000000000099" };
  const items = [duplicateNamePlan, plan, foreignOrgPlan];

  assert.equal(findCreatedPlan(items, plan.id.toUpperCase(), plan.organizationId), plan);
  assert.equal(findCreatedPlan(items, duplicateNamePlan.id, plan.organizationId), duplicateNamePlan);
  assert.equal(findCreatedPlan(items, foreignOrgPlan.id, plan.organizationId), null);
  assert.equal(findCreatedPlan(items, "00000000-0000-4000-8000-000000000077", plan.organizationId), null);
  assert.equal(findCreatedPlan(items, "not-a-uuid", plan.organizationId), null);
  assert.equal(findCreatedPlan(items, [plan.id], plan.organizationId), null);
  assert.equal(findCreatedPlan(items, undefined, plan.organizationId), null);
});
