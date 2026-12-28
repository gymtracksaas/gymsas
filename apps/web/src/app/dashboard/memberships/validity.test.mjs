import test from "node:test";
import assert from "node:assert/strict";
import { expectedValidityStatus, validateMembershipDetailRead, validateMembershipRead } from "./validity.ts";
import { membershipFilters } from "./navigation.ts";
import { workspaceHref } from "../_lib/workspace-href.ts";
import { membershipStatusLabel } from "./status-label.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const membership = { id: id(1), organizationId: id(2), siteId: id(3), memberId: id(4), planId: id(5), status: "active", startDate: "2024-02-29", endDate: "2024-02-29", createdAt: "2024-01-01T00:00:00Z", updatedAt: "2024-01-01T00:00:00Z" };
const validity = { status: "active", timezone: "UTC", localDate: "2024-02-29", evaluatedAt: "2024-02-29T23:59:59.999Z" };

test("site-day validity keeps both start and end dates inclusive including leap day", () => {
  assert.equal(expectedValidityStatus(membership, "2024-02-28"), "scheduled");
  assert.equal(expectedValidityStatus(membership, "2024-02-29"), "active");
  assert.equal(expectedValidityStatus(membership, "2024-03-01"), "expired");
  for (const status of ["expired", "cancelled", "suspended"]) {
    assert.equal(expectedValidityStatus({ ...membership, status }, "2024-02-01"), status);
    assert.equal(expectedValidityStatus({ ...membership, status }, "2024-03-01"), status);
  }
});

test("read response preserves the recorded status and verifies the supplied evaluation instant", () => {
  const data = { ...membership, validity };
  assert.deepEqual(validateMembershipRead(data), data);
  const future = validateMembershipRead({ ...membership, validity: { ...validity, status: "scheduled", localDate: "2024-02-28", evaluatedAt: "2024-02-28T23:59:59Z" } });
  assert.equal(future.status, "active");
  assert.equal(future.validity.status, "scheduled");
  assert.equal(membershipStatusLabel(future.validity.status), "À venir");
});

test("malformed or inconsistent validity fails rather than falsely displaying active", () => {
  for (const value of [undefined, null, {}, { ...validity, status: "paid" }, { ...validity, status: "expired" }, { ...validity, timezone: "Invalid/Zone" }, { ...validity, localDate: "2024-02-30" }, { ...validity, localDate: "2024-02-28" }, { ...validity, evaluatedAt: "invalid" }]) {
    assert.throws(() => validateMembershipRead({ ...membership, validity: value }));
  }
  assert.throws(() => validateMembershipRead({ ...membership, status: "suspended", validity }));
  assert.throws(() => validateMembershipRead({ ...membership, validity: { ...validity, evaluatedAt: "2024-02-29" } }));
});

test("evaluation rejects calendar rollover independently of the site-day allowance", () => {
  for (const evaluatedAt of ["2024-02-30T12:00:00Z", "2024-02-29T24:00:00Z", "2024-02-29T12:00:00.1234Z"]) {
    assert.throws(() => validateMembershipRead({ ...membership, validity: { ...validity, evaluatedAt } }), /Invalid membership validity date/);
  }
});

test("membership timestamps require a real date and time with a zone", () => {
  for (const createdAt of ["2024-02-30T12:00:00+01:00", "2024-02-29", "2024-02-29T12:00:00"]) {
    assert.throws(() => validateMembershipRead({ ...membership, createdAt, validity }));
  }
  const createdAt = "2024-02-29T00:30:00+01:00";
  assert.equal(validateMembershipRead({ ...membership, createdAt, validity }).createdAt, createdAt);
});

test("the same instant is evaluated in the site timezone, independent of the browser timezone", () => {
  const evaluatedAt = "2024-02-29T12:00:00Z";
  assert.equal(validateMembershipRead({ ...membership, validity: { status: "expired", timezone: "Pacific/Kiritimati", localDate: "2024-03-01", evaluatedAt } }).validity.status, "expired");
  assert.equal(validateMembershipRead({ ...membership, validity: { status: "active", timezone: "Pacific/Honolulu", localDate: "2024-02-29", evaluatedAt } }).validity.status, "active");
});

test("a one-day timezone-data difference does not reject the server's site date", () => {
  const evaluatedAt = "2026-11-22T23:54:08.216Z";
  const dated = { ...membership, status: "active", startDate: "2026-01-01", endDate: "2026-02-01" };
  for (const localDate of ["2026-11-22", "2026-11-23"]) {
    assert.equal(
      validateMembershipRead({ ...dated, validity: { status: "expired", timezone: "Africa/Casablanca", localDate, evaluatedAt } }).validity.localDate,
      localDate,
    );
  }
  assert.throws(() => validateMembershipRead({
    ...dated,
    validity: { status: "expired", timezone: "Africa/Casablanca", localDate: "2026-11-20", evaluatedAt },
  }));
});

test("detail relations keep granted summaries and carry explicit denial or absence", () => {
  const granted = {
    member: {
      access: "granted",
      id: membership.memberId,
      organizationId: membership.organizationId,
      siteId: membership.siteId,
      firstName: "Sam",
      lastName: "Test",
    },
    plan: {
      access: "granted",
      id: membership.planId,
      organizationId: membership.organizationId,
      name: "Monthly",
      price: "300.00",
      currency: "MAD",
      durationMonths: 1,
    },
  };
  assert.deepEqual(validateMembershipDetailRead({ ...membership, validity, relations: granted }).relations, granted);
  assert.deepEqual(
    validateMembershipDetailRead({
      ...membership,
      validity,
      relations: { member: { access: "denied" }, plan: { access: "missing" } },
    }).relations,
    { member: { access: "denied" }, plan: { access: "missing" } },
  );
  for (const relations of [
    undefined,
    {},
    { member: { access: "granted" }, plan: granted.plan },
    { member: { ...granted.member, id: "not-a-uuid" }, plan: granted.plan },
    { member: granted.member, plan: { ...granted.plan, price: "free" } },
  ]) {
    assert.throws(() => validateMembershipDetailRead({ ...membership, validity, relations }));
  }
});

test("effective status filters include upcoming and survive pagination", () => {
  const filters = membershipFilters({ status: "scheduled", offset: "25" });
  assert.equal(filters.status, "scheduled");
  const url = new URL(workspaceHref("/dashboard/memberships", id(2), { ...filters, offset: 50 }), "https://test.invalid");
  assert.equal(url.searchParams.get("status"), "scheduled");
  assert.equal(url.searchParams.get("offset"), "50");
  assert.throws(() => membershipFilters({ status: "unpaid" }));
});
