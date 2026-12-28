import assert from "node:assert/strict";
import test from "node:test";

import { deadlineRowKey, selectedPeople, selectRows } from "./reminder-rows.ts";

const row = (n, overrides) => ({
  membershipId: `membership-${n}`, memberId: `member-${n}`, siteId: "site-1", periodId: null, name: `Member ${n}`, memberCode: null,
  memberNumber: "GT-000001", phone: "+212612345678", site: "Centre", plan: null, date: "2026-12-30", amountMinor: null, paymentState: "paid", ...overrides,
});
const names = (selected, rows = [], offset = 0) => selectedPeople(selected, rows, offset).map(({ name }) => name);

test("a selection made on two pages follows the order of the list", () => {
  const first = [row(1), row(2)];
  const second = [row(3), row(4)];
  let selected = selectRows(new Map(), second, 25, [deadlineRowKey(row(4))], true);
  selected = selectRows(selected, first, 0, first.map(deadlineRowKey), true);
  assert.deepEqual(names(selected, first, 0), ["Member 1", "Member 2", "Member 4"]);
  assert.deepEqual(names(selectRows(selected, first, 0, first.map(deadlineRowKey), false)), ["Member 4"]);
});

test("two late periods of one member give one person with the first selected period", () => {
  const rows = [
    row(1, { periodId: "period-1", date: "2026-11-01", amountMinor: "20000" }), row(1, { periodId: "period-2", date: "2026-12-01", amountMinor: "20000" }), row(2),
  ];
  const people = selectedPeople(selectRows(new Map(), rows, 0, rows.map(deadlineRowKey), true), rows, 0);
  assert.deepEqual(people.map(({ memberId, periodId }) => [memberId, periodId]), [["member-1", "period-1"], ["member-2", null]]);
  assert.deepEqual(Object.keys(people[0]), ["membershipId", "memberId", "siteId", "periodId", "name", "phone", "amountMinor"]);
});

test("a member who owes nothing on the first membership is prepared for the later one, at the same place", () => {
  const rows = [row(1, { date: "2026-12-29" }), row(2), row(1, { membershipId: "membership-3", date: "2027-01-02" })];
  const people = selectedPeople(selectRows(new Map(), rows, 0, rows.map(deadlineRowKey), true), rows, 0);
  assert.deepEqual(people.map(({ membershipId }) => membershipId), ["membership-3", "membership-2"]);
});

test("a refreshed page gives its new values and never drops a selected member who left it", () => {
  const selected = selectRows(new Map(), [row(1), row(2)], 0, [deadlineRowKey(row(1)), deadlineRowKey(row(2))], true);
  const people = selectedPeople(selected, [row(2, { siteId: "site-2" })], 0);
  assert.deepEqual(people.map(({ name, siteId }) => [name, siteId]).sort(), [["Member 1", "site-1"], ["Member 2", "site-2"]]);
});
