import test from "node:test";
import assert from "node:assert/strict";
import { monday, addDay, validMonday, weekResponse } from "./contracts.ts";
test("schedule dates stay as wall dates across the March transition", () => {
  assert.equal(monday("2027-03-21"), "2027-03-15");
  assert.equal(addDay("2027-03-28", 1), "2027-03-29");
  assert.equal(validMonday("2027-02-30"), false);
  assert.equal(validMonday("2027-03-29"), true);
});
test("disabled schedule is empty and invalid response is rejected", () => {
  const value = {
    canEdit: false,
    canConfigure: false,
    schedule: { enabled: false, siteName: "Atlas", staff: [], shifts: [] },
  };
  assert.deepEqual(weekResponse(value), value);
  assert.throws(() =>
    weekResponse({ ...value, schedule: { ...value.schedule, shifts: [{}] } }),
  );
});
