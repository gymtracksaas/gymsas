import assert from "node:assert/strict";
import test from "node:test";
import { checkedInsurancePhone } from "./insurance-reminder-check.ts";

const shown = {
  siteId: "site-a", name: "Sam", phone: "+212600000000",
  summary: { status: "expired", endsOn: "2026-12-10" },
};
const current = { ...shown, due: true };

test("only a matching, still due member supplies a WhatsApp number", () => {
  assert.equal(checkedInsurancePhone(shown, current), current.phone);
});

for (const [change, fields] of Object.entries({
  moved: { siteId: "site-b" },
  renamed: { name: "Sara" },
  corrected: { phone: "+212611111111" },
  removed: { phone: null },
  settled: { due: false },
  unavailable: { summary: undefined },
  renewed: { summary: { ...shown.summary, endsOn: "2027-12-10" } },
  paid: { summary: { ...shown.summary, status: "paid" } },
  scheduled: { summary: { ...shown.summary, nextStartsOn: "2027-01-01" } },
})) {
  test(`blocks stale insurance reminder when ${change}`, () => {
    assert.equal(checkedInsurancePhone(shown, { ...current, ...fields }), null);
  });
}
