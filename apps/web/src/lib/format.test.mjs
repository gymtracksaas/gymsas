import assert from "node:assert/strict";
import test from "node:test";
import { formatMad, formatSiteDate, formatSiteDateTime } from "./format.ts";

test("the configured site zone controls the displayed day across host timezones", () => {
  const previous = process.env.TZ;
  try {
    for (const hostZone of ["UTC", "Pacific/Honolulu", "Asia/Tokyo"]) {
      process.env.TZ = hostZone;
      assert.match(formatSiteDateTime("2026-11-01T00:30:00Z", "America/New_York", "en-GB"), /^31\/10\/2026.*20:30:00/);
      assert.match(formatSiteDateTime("2026-11-01T00:30:00Z", "Africa/Casablanca", "en-GB"), /^01\/11\/2026.*00:30:00/);
      assert.match(formatSiteDateTime("2026-07-01T00:30:00Z", "Africa/Casablanca", "en-GB"), /^01\/07\/2026.*01:30:00/);
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("Casablanca repeats the hour from 01:00 on 20 September 2026", () => {
  assert.match(formatSiteDateTime("2026-09-20T00:30:00Z", "Africa/Casablanca", "en-GB"), /^20\/09\/2026.*01:30:00/);
  assert.match(formatSiteDateTime("2026-09-20T01:30:00Z", "Africa/Casablanca", "en-GB"), /^20\/09\/2026.*01:30:00/);
});

test("calendar dates and minor units format without timezone conversion or precision loss", () => {
  assert.equal(formatSiteDate("2026-11-01"), "01/11/2026");
  assert.equal(formatSiteDateTime("2026-11-01T00:30:00", "Africa/Casablanca"), "");
  assert.equal(formatSiteDateTime("2026-11-01T00:30:00Z", "Mars/Olympus"), "");
  assert.equal(formatMad("9007199254740993123"), "90071992547409931,23 MAD");
});
