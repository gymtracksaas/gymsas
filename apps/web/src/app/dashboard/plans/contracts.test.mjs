import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { parsePlanForm, validateMembershipPlan, validateMembershipPlanPage } from "./contracts.ts";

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
  data.set("currency", "MAD");
  data.set("isActive", "true");
  data.set("organizationId", "foreign input is excluded");
  assert.deepEqual(parsePlanForm(data), {
    ok: true,
    payload: { name: "Monthly", description: null, durationMonths: 1, price: "300.00", currency: "MAD", isActive: true },
  });
  data.set("price", "300.001");
  assert.deepEqual(parsePlanForm(data), { ok: false });
});
