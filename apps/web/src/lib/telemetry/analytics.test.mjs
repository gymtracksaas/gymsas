import test from "node:test";
import assert from "node:assert/strict";

import { analyticsEpoch, captureProductEvent, setAnalyticsPermission, setAnalyticsScope } from "./analytics.ts";

const release = "a".repeat(40);
const screenViewed = { event: "screen_viewed", screen: "dashboard" };
const requests = [];
const storage = new Map();
const browser = { doNotTrack: null, globalPrivacyControl: false };

Object.assign(process.env, {
  NEXT_PUBLIC_TELEMETRY_ALLOWED: "true",
  NEXT_PUBLIC_TELEMETRY_ENVIRONMENT: "development",
  NEXT_PUBLIC_TELEMETRY_RELEASE: release,
  NEXT_PUBLIC_POSTHOG_ENABLED: "true",
  NEXT_PUBLIC_POSTHOG_KEY: "phc_fixture",
  NEXT_PUBLIC_POSTHOG_HOST: "https://eu.i.posthog.com",
});
Object.defineProperty(globalThis, "navigator", { configurable: true, value: browser });
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => { storage.set(key, String(value)); },
} });
globalThis.document = { cookie: "gymtrack-session-revision=revision-1", visibilityState: "visible" };
globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true };
globalThis.fetch = (url, init) => {
  requests.push({ url, init, body: JSON.parse(init.body) });
  return new Promise(() => {});
};

test.beforeEach(() => {
  setAnalyticsScope(null);
  setAnalyticsPermission(false);
  browser.doNotTrack = null;
  browser.globalPrivacyControl = false;
  requests.length = 0;
});

function consent() {
  setAnalyticsPermission(true);
  setAnalyticsScope("scope-1", "revision-1");
}

test("nothing is sent without permission, against a browser privacy signal or for a stale epoch", () => {
  setAnalyticsScope("scope-1", "revision-1");
  captureProductEvent(screenViewed);
  assert.equal(requests.length, 0, "permission was never granted");

  consent();
  browser.doNotTrack = "1";
  captureProductEvent(screenViewed);
  assert.equal(requests.length, 0, "Do Not Track");

  browser.doNotTrack = null;
  browser.globalPrivacyControl = true;
  captureProductEvent(screenViewed);
  assert.equal(requests.length, 0, "Global Privacy Control");

  browser.globalPrivacyControl = false;
  const stale = analyticsEpoch();
  setAnalyticsScope("scope-2", "revision-1");
  captureProductEvent(screenViewed, stale);
  assert.equal(requests.length, 0, "the event belongs to the previous scope");

  captureProductEvent(screenViewed);
  assert.equal(requests.length, 1);
});

test("an event sends only its allowlisted properties", () => {
  consent();
  captureProductEvent({ ...screenViewed, email: "member@example.test", $current_url: "https://example.test/dashboard/members/1" });
  captureProductEvent({ event: "member_viewed", memberId: "1" });

  assert.equal(requests.length, 1);
  const [{ url, init, body }] = requests;
  assert.equal(url, "https://eu.i.posthog.com/i/v0/e/");
  assert.equal(init.referrerPolicy, "no-referrer");
  const { distinct_id: distinctId, ...rest } = body;
  assert.match(distinctId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(rest, {
    token: "phc_fixture",
    event: "screen_viewed",
    properties: {
      screen: "dashboard",
      $process_person_profile: false,
      $geoip_disable: true,
      schema_version: 1,
      environment: "development",
      release,
    },
  });
});

test("withdrawing permission aborts the request in flight and a later opt-in is a new anonymous visitor", () => {
  consent();
  captureProductEvent(screenViewed);
  const [first] = requests;
  assert.equal(first.init.signal.aborted, false);

  setAnalyticsPermission(false);
  assert.equal(first.init.signal.aborted, true);
  captureProductEvent(screenViewed);
  assert.equal(requests.length, 1);

  setAnalyticsPermission(true);
  captureProductEvent(screenViewed);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].init.signal.aborted, false);
  assert.notEqual(requests[1].body.distinct_id, first.body.distinct_id);
});
