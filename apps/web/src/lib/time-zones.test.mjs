import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_TIME_ZONE,
  TIME_ZONE_PAGE_SIZE,
  formatTimeZoneLabel,
  pageOfTimeZones,
  searchTimeZones,
  supportedTimeZones,
  toTimeZoneOption,
} from "./time-zones.ts";

const SAMPLE_ZONES = [
  "Africa/Abidjan",
  "Africa/Casablanca",
  "America/New_York",
  "Asia/Tokyo",
  "Europe/London",
  "Europe/Paris",
];

test("supportedTimeZones returns a non-empty list including Africa/Casablanca", () => {
  const zones = supportedTimeZones();
  assert.ok(Array.isArray(zones));
  assert.ok(zones.length > 0);
  assert.ok(zones.includes(DEFAULT_TIME_ZONE));
});

test("formatTimeZoneLabel replaces underscores with spaces and omits UTC offsets", () => {
  assert.equal(formatTimeZoneLabel("America/New_York"), "America/New York");
  assert.equal(formatTimeZoneLabel("Africa/Casablanca"), "Africa/Casablanca");
  assert.equal(formatTimeZoneLabel("UTC"), "UTC");
  assert.doesNotMatch(toTimeZoneOption("Africa/Casablanca").label, /UTC|GMT|[+-]\d/);
  assert.doesNotMatch(toTimeZoneOption("America/New_York").detail, /GMT|[+-]\d/);
});

test("searchTimeZones matches city, substring, capitals, spaces, and Morocco/Maroc aliases", () => {
  assert.equal(searchTimeZones(SAMPLE_ZONES, "casa")[0], "Africa/Casablanca");
  assert.equal(searchTimeZones(SAMPLE_ZONES, "CASA")[0], "Africa/Casablanca");
  assert.equal(searchTimeZones(SAMPLE_ZONES, "morocco")[0], "Africa/Casablanca");
  assert.equal(searchTimeZones(SAMPLE_ZONES, "Maroc")[0], "Africa/Casablanca");
  assert.equal(searchTimeZones(SAMPLE_ZONES, "paris")[0], "Europe/Paris");
  assert.equal(searchTimeZones(SAMPLE_ZONES, "new york")[0], "America/New_York");
  assert.equal(searchTimeZones(SAMPLE_ZONES, "New_York")[0], "America/New_York");
  assert.deepEqual(searchTimeZones(SAMPLE_ZONES, "not-a-real-zone"), []);
});

test("searchTimeZones preserves a current zone missing from the browser list (e.g. UTC or legacy offset)", () => {
  const withUtc = searchTimeZones(SAMPLE_ZONES, "", "UTC");
  assert.equal(withUtc[0], "UTC");
  assert.deepEqual(searchTimeZones(SAMPLE_ZONES, "utc", "UTC"), ["UTC"]);

  const withLegacyOffset = searchTimeZones([], "", "+01:00");
  assert.deepEqual(withLegacyOffset, ["+01:00"]);
});

test("pageOfTimeZones paginates in slices of 50", () => {
  const many = Array.from({ length: 120 }, (_, i) => `Zone/City_${String(i).padStart(3, "0")}`);
  const p0 = pageOfTimeZones(many, 0);
  const p1 = pageOfTimeZones(many, 1);
  const p2 = pageOfTimeZones(many, 2);

  assert.equal(TIME_ZONE_PAGE_SIZE, 50);
  assert.equal(p0.items.length, 50);
  assert.equal(p0.hasMore, true);
  assert.equal(p1.items.length, 50);
  assert.equal(p1.hasMore, true);
  assert.equal(p2.items.length, 20);
  assert.equal(p2.hasMore, false);
  assert.equal(p0.items[0].value, "Zone/City_000");
  assert.equal(p0.items[0].label, "Zone/City 000");
});
