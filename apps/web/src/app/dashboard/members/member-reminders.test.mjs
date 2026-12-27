import assert from "node:assert/strict";
import test from "node:test";

import { reminderFacts } from "../deadlines/reminder.ts";
import { membershipReminder, periodReminder } from "./member-reminders.ts";

const membership = (id, status, endDate) => ({ id, endDate, validity: { status } });
const period = (overrides = {}) => ({
  id: "p1", membershipId: "m1", startsOn: "2026-12-01", endsOnExclusive: "2027-01-01", dueDate: "2026-12-05",
  amountMinor: "30000", paymentState: "unpaid", ...overrides,
});

test("only an unpaid or overdue period gets a payment reminder", () => {
  for (const paymentState of ["unpaid", "overdue"]) {
    const { kind, ...row } = periodReminder(period({ paymentState }));
    assert.equal(kind, "overdue");
    assert.deepEqual(reminderFacts(row, kind), {
      purpose: "reminder", periodId: "p1", dateKind: "payment-due", status: "current", ended: false,
      endDate: null, dueDate: "2026-12-05", amountMinor: "30000",
    });
  }
  for (const paymentState of ["paid", "exempt"]) assert.equal(periodReminder(period({ paymentState })), null);
});

test("the most recent active or expired membership gets the end reminder", () => {
  const list = [membership("m3", "scheduled", "2027-01-31"), membership("m2", "cancelled", "2027-06-30"),
    membership("m0", "expired", "2026-11-30"), membership("m1", "active", "2026-12-31")];
  assert.deepEqual(membershipReminder(list, []), { membershipId: "m1", periodId: null, date: "2026-12-31", amountMinor: null, kind: "expiring" });
  assert.equal(membershipReminder(list.slice(0, 3), []).kind, "expired");
  assert.equal(membershipReminder(list.slice(0, 2), []), null);
  assert.equal(membershipReminder([], []), null);
});

test("the end reminder carries the amount owed for the period that covers the end date", () => {
  const list = [membership("m1", "expired", "2026-12-31")];
  const amount = (...periods) => membershipReminder(list, periods).amountMinor;
  assert.equal(amount(period()), "30000");
  assert.equal(amount(period({ paymentState: "paid" })), null);
  assert.equal(amount(period({ membershipId: "m9" })), null);
  assert.equal(amount(period({ endsOnExclusive: "2026-12-31" })), null, "the last day is excluded");
  assert.equal(amount(period({ startsOn: "2027-01-01", endsOnExclusive: "2027-02-01" })), null);
});
