import test from "node:test";
import assert from "node:assert/strict";

import { ledgerPeriod, ledgerRangeDates } from "./ledger-date-period.ts";

test("Caisse shortcuts use the Morocco date before UTC midnight and start weeks on Monday", () => {
  const mondayInMorocco = new Date("2026-07-05T23:30:00Z");
  assert.deepEqual(ledgerRangeDates("Aujourd’hui", mondayInMorocco), { from: "2026-07-06", to: "2026-07-06" });
  assert.deepEqual(ledgerRangeDates("Hier", mondayInMorocco), { from: "2026-07-05", to: "2026-07-05" });
  assert.deepEqual(ledgerRangeDates("Cette semaine", mondayInMorocco), { from: "2026-07-06", to: "2026-07-06" });
  assert.deepEqual(ledgerRangeDates("Ce mois", mondayInMorocco), { from: "2026-07-01", to: "2026-07-06" });
  assert.deepEqual(ledgerRangeDates("Aujourd’hui", new Date("2026-12-27T23:30:00Z")), { from: "2026-12-27", to: "2026-12-27" });
});

test("Caisse labels the applied period, including a single date and open bounds", () => {
  assert.equal(ledgerPeriod(), "Toutes les dates");
  assert.equal(ledgerPeriod("2026-12-22", "2026-12-22"), "22/12/2026");
  assert.equal(ledgerPeriod("2026-12-01", "2026-12-22"), "du 01/12/2026 au 22/12/2026");
  assert.equal(ledgerPeriod("2026-12-01"), "depuis le 01/12/2026");
  assert.equal(ledgerPeriod(undefined, "2026-12-22"), "jusqu’au 22/12/2026");
});
