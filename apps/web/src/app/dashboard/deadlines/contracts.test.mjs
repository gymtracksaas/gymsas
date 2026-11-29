import test from "node:test";
import assert from "node:assert/strict";

import { canCollectCash, canReadCashReceipts, canRegisterAndCollect, canRenewWithCollect, canReverseCash } from "./contracts.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const organization = (overrides = {}) => ({
  id: id(1),
  name: "Gym",
  role: "owner",
  status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false,
  hasCashPin: true,
  ...overrides,
});

const custom = (permissions, overrides = {}) => organization({
  role: "custom",
  customRole: { id: id(9), name: "Front desk", permissions },
  ...overrides,
});

test("legacy owner and manager staff keep full cash capabilities while active", () => {
  for (const role of ["owner", "manager"]) {
    const org = organization({ role });
    assert.equal(canCollectCash(org), true);
    assert.equal(canReadCashReceipts(org), true);
    assert.equal(canRenewWithCollect(org), true);
    assert.equal(canRegisterAndCollect(org), true);
  }
});

test("a custom role needs payments.collect and its read co-grants to collect", () => {
  assert.equal(canCollectCash(custom(["payments.collect", "periods.read", "memberships.read", "members.read"])), true);
  assert.equal(canCollectCash(custom(["payments.collect", "periods.read", "memberships.read"])), false, "members.read missing");
  assert.equal(canCollectCash(custom(["periods.read", "memberships.read", "members.read"])), false, "collect action missing");
});

test("a custom role needs the renewal grants to renew and collect", () => {
  const grants = ["memberships.create", "periods.generate", "memberships.read", "plans.read", "payments.collect", "members.read", "periods.read"];
  assert.equal(canRenewWithCollect(custom(grants)), true);
  assert.equal(canRenewWithCollect(custom(grants.slice(1))), false, "one missing grant denies the whole flow");
});

test("a custom role needs the register grants and a site to register and collect", () => {
  const grants = ["members.create", "members.read", "plans.read", "memberships.create", "memberships.read", "periods.generate", "periods.read", "payments.collect"];
  assert.equal(canRegisterAndCollect(custom(grants)), true);
  assert.equal(canRegisterAndCollect(custom(grants.slice(2))), false, "one missing grant denies the flow");
  assert.equal(canRegisterAndCollect(custom(grants, { sites: [] })), false, "no assigned site offers no screen");
});

test("a suspended organization is read-only for every cash action", () => {
  for (const status of ["suspended", "provisioning"]) {
    const org = organization({ status });
    assert.equal(canCollectCash(org), false);
    assert.equal(canReadCashReceipts(org), false);
    assert.equal(canRenewWithCollect(org), false);
    assert.equal(canRegisterAndCollect(org), false);
    assert.equal(canCollectCash(custom(["payments.collect"], { status })), false);
  }
});

test("receipt reversal stays owner-only, never manager or custom", () => {
  assert.equal(canReverseCash(organization()), true);
  assert.equal(canReverseCash(organization({ role: "manager" })), false);
  assert.equal(canReverseCash(custom(["payments.collect", "periods.read", "memberships.read", "members.read"])), false);
  assert.equal(canReverseCash(organization({ status: "suspended" })), false);
});
