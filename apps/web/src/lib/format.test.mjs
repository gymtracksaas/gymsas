import assert from "node:assert/strict";
import test from "node:test";
import { formatMad, formatPrice, formatSignedMad, formatSiteDate, formatSiteDateTime } from "./format.ts";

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
  assert.equal(formatMad("9007199254740993123"), "90\u00a0071\u00a0992\u00a0547\u00a0409\u00a0931,23\u00a0MAD");
});

test("amounts group thousands without a breaking space", () => {
  for (const [price, expected] of [
    ["0.00", "0,00"],
    ["0.05", "0,05"],
    ["999.99", "999,99"],
    ["1000.00", "1\u00a0000,00"],
    ["12000.00", "12\u00a0000,00"],
    ["120000.00", "120\u00a0000,00"],
    ["9999999999.99", "9\u00a0999\u00a0999\u00a0999,99"],
  ]) {
    const minor = price.replace(".", "");
    assert.equal(formatPrice(price), `${expected}\u00a0MAD`);
    assert.equal(formatMad(minor), `${expected}\u00a0MAD`);
    assert.doesNotMatch(formatPrice(price) + formatMad(minor), / /);
  }
  assert.equal(formatPrice("1250.00", "EUR"), "1\u00a0250,00\u00a0EUR");
});

test("an invalid amount shows nothing instead of an invented value", () => {
  for (const price of ["", "300", "300.5", "300,00", "300.000", "-300.00", "1e3", "1 000.00", "undefined"]) assert.equal(formatPrice(price), "");
  for (const minor of ["", "-1", "12.50", "12x"]) assert.equal(formatMad(minor), "");
});

test("a total below zero keeps its minus on the same line as the amount", () => {
  assert.equal(formatSignedMad("-1235000"), "\u221212\u00a0350,00\u00a0MAD");
  assert.equal(formatSignedMad("-5"), "\u22120,05\u00a0MAD");
  for (const minor of ["0", "35000"]) assert.equal(formatSignedMad(minor), formatMad(minor));
});

test("consecutive ledger timestamps reuse only the matching locale and zone", (t) => {
  const Native = Intl.DateTimeFormat;
  const instant = "2026-07-01T00:30:00Z";
  let constructions = 0;
  t.mock.method(Intl, "DateTimeFormat", function (...args) {
    constructions++;
    return new Native(...args);
  });
  for (const [locale, timeZone] of [["fr-MA", "UTC"], ["en-GB", "UTC"], ["en-GB", "Africa/Casablanca"]]) {
    const expected = new Native(locale, { timeZone, dateStyle: "short", timeStyle: "medium" });
    for (let i = 0; i < 25; i++) {
      const date = new Date(Date.parse(instant) + i * 1000);
      assert.equal(formatSiteDateTime(date, timeZone, locale), expected.format(date));
    }
  }
  assert.equal(constructions, 3);
});
