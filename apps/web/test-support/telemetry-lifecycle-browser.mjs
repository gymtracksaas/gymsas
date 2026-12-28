import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { createRequire } from "node:module";
import ts from "../../../scripts/dev/ts-api.mjs";
import { chromium } from "@playwright/test";
import { logoutResponse } from "./logout-route-fixture.mjs";
import { callbackResponse } from "./callback-route-fixture.mjs";
import { hasExactHostname } from "./url-match.mjs";

const require = createRequire(new URL("../package.json", import.meta.url));

const ANALYTICS_CONSENT_KEY = "gymtrack.analytics-permission.v1";

const ENV = {
  NODE_ENV: "test",
  NEXT_PUBLIC_TELEMETRY_ALLOWED: "true", NEXT_PUBLIC_TELEMETRY_ENVIRONMENT: "preproduction",
  NEXT_PUBLIC_TELEMETRY_RELEASE: "a".repeat(40), NEXT_PUBLIC_POSTHOG_ENABLED: "true",
  NEXT_PUBLIC_POSTHOG_KEY: "phc_synthetic", NEXT_PUBLIC_POSTHOG_HOST: "https://eu.i.posthog.com",
  NEXT_PUBLIC_SUPABASE_URL: "https://synthetic.supabase.co",
};

async function fixture(t, responseStatus = 200) {
  const modules = new Map();
  for (const name of ["auth/session-revision", "telemetry/analytics", "telemetry/config", "telemetry/policy"]) {
    const source = await readFile(new URL(`../src/lib/${name}.ts`, import.meta.url), "utf8");
    modules.set(`/${name.replace("telemetry/", "")}.ts`, ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Referrer-Policy", "no-referrer");
    if (req.url === "/logout" || req.url === "/auth/callback?code=synthetic-success") {
      const response = req.url === "/logout"
        ? await logoutResponse(`http://${req.headers.host}/logout`, req.method)
        : await callbackResponse(`http://${req.headers.host}${req.url}`);
      for (const [key, value] of response.headers) if (key !== "set-cookie") res.setHeader(key, value);
      res.setHeader("set-cookie", response.headers.getSetCookie());
      res.statusCode = response.status;
      res.end();
      return;
    }
    if (modules.has(req.url)) {
      res.setHeader("Content-Type", "text/javascript");
      res.end(modules.get(req.url));
    } else {
      res.setHeader("Content-Type", "text/html");
      res.end(`<script>globalThis.process={env:${JSON.stringify(ENV)}};globalThis.analyticsConsentKey=${JSON.stringify(ANALYTICS_CONSENT_KEY)}</script><script type="module">import * as analytics from '/analytics.ts';window.analytics=analytics;window.analytics.subscribePermission(() => {});</script>`);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36" });
  const payloads = [];
  const outgoing = [];
  await context.route("**/*", async (route) => {
    const request = route.request();
    if (request.url().startsWith(origin)) return route.continue();
    outgoing.push(request.url());
    assert.equal(request.headers().referer, undefined);
    const url = new URL(request.url());
    const body = request.postDataBuffer();
    if (/^\/(?:i\/v0\/)?e\/?$/.test(url.pathname) && body) {
      const raw = body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body).toString() : body.toString();
      const data = new URLSearchParams(raw).get("data");
      payloads.push(JSON.parse(data ? Buffer.from(data, "base64").toString() : raw));
    }
    return route.fulfill({ status: responseStatus, contentType: "application/json", body: '{"status":1}' });
  });
  async function newPage(path = "/dashboard?organizationId=PRIVATE-ORG&token=PRIVATE-TOKEN") {
    const page = await context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(document, "visibilityState", { get: () => "visible", configurable: true });
    });
    await page.goto(`${origin}${path}`);
    await page.waitForFunction(() => !!window.analytics);
    return page;
  }
  return { origin, context, newPage, payloads, outgoing };
}

async function waitForCount(payloads, n, timeout = 4000) {
  const start = Date.now();
  while (payloads.length < n && Date.now() - start < timeout) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(payloads.length >= n, `expected at least ${n} payloads, got ${payloads.length}`);
}
function eventsOf(payloads) {
  return payloads.flatMap((p) => p.batch ?? (Array.isArray(p) ? p : [p]));
}

test("cookie-only callback replacement invalidates old-tab outcomes without a broadcast", { timeout: 20000 }, async (t) => {
  const { origin, context, newPage, payloads } = await fixture(t);
  const page = await newPage();
  const other = await newPage();
  await context.addCookies([{ name: "sb-synthetic-auth-token", value: "PRIVATE-old-session", url: origin }]);
  await page.evaluate(() => {
    window.analytics.setAnalyticsScope("PRIVATE-old-account:/onboarding/first-site:");
    window.analytics.setAnalyticsPermission(true);
    window.pendingEpoch = window.analytics.analyticsEpoch();
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }, window.pendingEpoch);
  });
  await waitForCount(payloads, 1);
  await other.evaluate(() => fetch("/auth/callback?code=synthetic-success", { redirect: "manual" }));
  const cookies = await context.cookies();
  assert.equal(cookies.find((cookie) => cookie.name === "sb-synthetic-auth-token").value, "synthetic-new-session");
  assert.ok(cookies.some((cookie) => cookie.name === "gymtrack-session-revision"));
  await page.evaluate(() => {
    window.analytics.captureProductEvent({ event: "first_site_completion_observed" }, window.pendingEpoch);
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" });
    window.analytics.setAnalyticsScope(null);
    window.analytics.setAnalyticsScope("PRIVATE-cached-old-account:/onboarding/first-site:", null);
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" });
  });
  await page.waitForTimeout(150);
  assert.equal(payloads.length, 1, "cookie-only replacement stops both old outcomes and stale-scope events");
  await page.evaluate((revision) => {
    window.analytics.setAnalyticsScope("PRIVATE-new-verified-account:/onboarding/first-site:", revision);
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" });
    window.analytics.captureProductEvent({ event: "first_site_completion_observed" }, window.pendingEpoch);
  }, cookies.find((cookie) => cookie.name === "gymtrack-session-revision").value);
  await waitForCount(payloads, 2);
  await page.waitForTimeout(100);
  assert.equal(payloads.length, 2, "fresh scope resumes without reviving the previous session's epoch");
  assert.equal(JSON.stringify(payloads).includes("PRIVATE"), false);
});

test("actual cookie-backed logout invalidates pending and new events in another tab without polling", { timeout: 20000 }, async (t) => {
  const { origin, context, newPage, payloads } = await fixture(t);
  const page = await newPage();
  const other = await newPage();
  await context.addCookies([{ name: "sb-synthetic-auth-token", value: "PRIVATE-session", url: origin }]);
  await page.evaluate(() => {
    window.analytics.setAnalyticsScope("PRIVATE-account:/onboarding/first-site:");
    window.analytics.setAnalyticsPermission(true);
    window.pendingEpoch = window.analytics.analyticsEpoch();
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }, window.pendingEpoch);
  });
  await waitForCount(payloads, 1);
  await other.evaluate(() => fetch("/logout", { method: "POST", redirect: "manual" }));
  const cookies = await context.cookies();
  assert.equal(cookies.some((cookie) => cookie.name === "sb-synthetic-auth-token"), false);
  assert.ok(cookies.some((cookie) => cookie.name === "gymtrack-session-revision"));
  await page.evaluate(() => {
    window.analytics.captureProductEvent({ event: "first_site_completion_observed" }, window.pendingEpoch);
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" });
  });
  await page.waitForTimeout(150);
  assert.equal(payloads.length, 1, "cookie revision invalidates old outcomes and stale-screen submissions");
  await page.evaluate((revision) => {
    window.analytics.setAnalyticsScope("PRIVATE-verified-new-account:/onboarding/first-site:", revision);
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" });
    window.analytics.captureProductEvent({ event: "first_site_completion_observed" }, window.pendingEpoch);
  }, cookies.find((cookie) => cookie.name === "gymtrack-session-revision").value);
  await waitForCount(payloads, 2);
  await page.waitForTimeout(100);
  assert.equal(payloads.length, 2, "fresh verified scope resumes but never revives old outcomes");
  assert.equal(JSON.stringify(payloads).includes("PRIVATE"), false);
});

test("queued consent revoke and regrant cannot revive an old submission", { timeout: 20000 }, async (t) => {
  const { newPage, payloads } = await fixture(t);
  const page = await newPage();
  await page.evaluate(() => {
    localStorage.setItem(window.analyticsConsentKey, "granted");
    window.analytics.setAnalyticsScope("PRIVATE-account:/onboarding/first-site:");
    window.pendingEpoch = window.analytics.analyticsEpoch();
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }, window.pendingEpoch);
  });
  await waitForCount(payloads, 1);
  await page.evaluate(async () => {
    window.transitions = [];
    window.addEventListener("storage", (event) => {
      if (event.key === window.analyticsConsentKey) window.transitions.push([event.oldValue, event.newValue]);
    });
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    iframe.contentWindow.localStorage.setItem(window.analyticsConsentKey, "denied");
    iframe.contentWindow.localStorage.setItem(window.analyticsConsentKey, "granted");
  });
  await page.waitForFunction(() => window.transitions.length === 2);
  assert.deepEqual(await page.evaluate(() => window.transitions), [["granted", "denied"], ["denied", "granted"]]);
  await page.evaluate(() => window.analytics.captureProductEvent({ event: "first_site_completion_observed" }, window.pendingEpoch));
  await page.waitForTimeout(150);
  assert.equal(payloads.length, 1, "queued legacy transitions invalidate even when final storage equals initial storage");

  await page.evaluate(() => {
    window.analytics.setAnalyticsPermission(true);
    window.pendingEpoch = window.analytics.analyticsEpoch();
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }, window.pendingEpoch);
  });
  await waitForCount(payloads, 2);
  await page.evaluate(() => {
    const iframe = document.querySelector("iframe");
    iframe.contentWindow.localStorage.setItem(window.analyticsConsentKey, "denied");
    iframe.contentWindow.localStorage.setItem(window.analyticsConsentKey, `granted:${crypto.randomUUID()}`);
    window.analytics.captureProductEvent({ event: "first_site_completion_observed" }, window.pendingEpoch);
  });
  await page.waitForTimeout(150);
  assert.equal(payloads.length, 2, "versioned grants invalidate before queued notifications arrive");
  await page.evaluate(() => window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }));
  await waitForCount(payloads, 3);
});

test("AbortController teardown cancels in-flight capture on logout, revoke, consent, and visibility suspension", { timeout: 25000 }, async (t) => {
  const { context, newPage, payloads } = await fixture(t);
  let holdNext = false;
  let releaseHeld = null;
  await context.route("https://eu.i.posthog.com/**", async (route) => {
    const request = route.request();
    const body = request.postDataBuffer();
    if (new URL(request.url()).pathname === "/i/v0/e/" && body) {
      payloads.push(JSON.parse(body.toString()));
    }
    if (holdNext) {
      holdNext = false;
      await new Promise((resolve) => { releaseHeld = resolve; });
      return route.fulfill({ status: 200, contentType: "application/json", body: '{"status":1}' }).catch(() => {});
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: '{"status":1}' });
  });
  const page = await newPage();
  const other = await newPage();
  const aborted = [];
  page.on("requestfailed", (request) => {
    if (hasExactHostname(request.url(), "eu.i.posthog.com")) aborted.push(request.failure()?.errorText ?? "");
  });
  await page.evaluate(() => {
    window.analytics.setAnalyticsScope("PRIVATE-account:/onboarding/first-site:");
    window.analytics.setAnalyticsPermission(true);
  });
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).sort()), [ANALYTICS_CONSENT_KEY]);
  for (const kind of ["consent", "visibility", "revoke", "logout"]) {
    const beforeAbort = aborted.length;
    holdNext = true;
    await page.evaluate(() => window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }));
    await page.waitForTimeout(80);
    if (kind === "consent") {
      await page.evaluate(() => window.analytics.setAnalyticsPermission(false));
    } else if (kind === "visibility") {
      await page.evaluate(() => window.analytics.suspendAnalytics());
    } else if (kind === "revoke") {
      await page.evaluate(() => window.analytics.setAnalyticsScope(null));
    } else {
      await other.evaluate(() => fetch("/logout", { method: "POST", redirect: "manual" }));
      await page.evaluate(() => window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }));
    }
    await page.waitForTimeout(100);
    releaseHeld?.();
    assert.equal(aborted.length, beforeAbort + 1, `${kind} aborts in-flight fetch via AbortController`);
    if (kind !== "logout") {
      await page.evaluate(() => {
        window.analytics.setAnalyticsScope("PRIVATE-account:/onboarding/first-site:");
        window.analytics.setAnalyticsPermission(true);
      });
    }
  }
});

test("finding 3: SDK and unrelated storage keys keep scope; sign-out and clear fail closed", { timeout: 20000 }, async (t) => {
  const { newPage, payloads, outgoing } = await fixture(t);
  const page = await newPage();
  await page.evaluate(() => {
    window.analytics.setAnalyticsScope("PRIVATE-account:/dashboard:");
    window.analytics.setAnalyticsPermission(true);
    window.analytics.captureProductEvent({ event: "screen_viewed", screen: "dashboard" });
  });
  await waitForCount(payloads, 1);

  await page.evaluate(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: "gymtrack.analytics-sdk-permission.v1", newValue: "granted" }));
    window.dispatchEvent(new StorageEvent("storage", { key: "unrelated.feature.flag", newValue: "1" }));
  });
  await page.waitForTimeout(150);
  await page.evaluate(() => window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }));
  await waitForCount(payloads, 2);

  await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", { key: "sb-synthetic-auth-token", newValue: null })));
  await page.waitForTimeout(150);
  await page.evaluate(() => window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }));
  await page.waitForTimeout(200);
  assert.equal(payloads.length, 2, "sign-out (auth token removal) invalidates scope immediately");

  await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", { key: null, newValue: null })));
  await page.waitForTimeout(150);
  await page.evaluate(() => window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }));
  await page.waitForTimeout(200);
  assert.equal(payloads.length, 2, "localStorage.clear fails closed");
  assert.ok(outgoing.every((url) => /^\/(?:i\/v0\/)?e\/?$/.test(new URL(url).pathname)), "only ingest requests");
});

test("finding 3: cross-tab withdrawal stops capture and re-opt-in resumes a stationary tab with a fresh ID", { timeout: 20000 }, async (t) => {
  const { newPage, payloads } = await fixture(t);
  const page = await newPage();
  await page.evaluate(() => {
    window.analytics.setAnalyticsScope("PRIVATE-account:/dashboard:");
    window.analytics.setAnalyticsPermission(true);
    window.analytics.captureProductEvent({ event: "screen_viewed", screen: "dashboard" });
  });
  await waitForCount(payloads, 1);
  const firstId = eventsOf(payloads)[0].distinct_id;

  const other = await newPage();
  await other.evaluate(() => localStorage.setItem("gymtrack.analytics-permission.v1", "denied"));
  await page.waitForTimeout(150);
  await page.evaluate(() => window.analytics.captureProductEvent({ event: "screen_viewed", screen: "dashboard" }));
  await page.waitForTimeout(200);
  assert.equal(payloads.length, 1, "no events after cross-tab withdrawal");

  await other.evaluate(() => localStorage.setItem("gymtrack.analytics-permission.v1", "granted"));
  await page.waitForTimeout(150);
  await page.evaluate(() => window.analytics.captureProductEvent({ event: "screen_viewed", screen: "dashboard" }));
  await waitForCount(payloads, 2);
  assert.notEqual(eventsOf(payloads)[1].distinct_id, firstId, "new consent period uses a new anonymous ID");
  await other.close();
});

test("account changes fail closed but same-account refreshes keep the verified scope", { timeout: 20000 }, async (t) => {
  const { newPage, payloads } = await fixture(t);
  const page = await newPage();
  const other = await newPage();
  await page.evaluate(() => {
    window.analytics.setAnalyticsScope("PRIVATE-account:/dashboard:");
    window.analytics.setAnalyticsPermission(true);
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" });
  });
  await waitForCount(payloads, 1);
  await page.evaluate(() => {
    window.dispatchEvent(new StorageEvent("storage", {
      key: "sb-synthetic-auth-token",
      oldValue: JSON.stringify({ user: { id: "PRIVATE-first" }, access_token: "old" }),
      newValue: JSON.stringify({ user: { id: "PRIVATE-first" }, access_token: "refreshed" }),
    }));
  });
  await other.evaluate(() => {
    window.channel = new BroadcastChannel("sb-synthetic-auth-token");
    window.channel.postMessage({ event: "TOKEN_REFRESHED", session: { user: { id: "PRIVATE-first" } } });
  });
  await page.waitForTimeout(100);
  await page.evaluate(() => window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }));
  await waitForCount(payloads, 2);
  await page.evaluate(() => {
    window.dispatchEvent(new StorageEvent("storage", {
      key: "sb-synthetic-auth-token",
      oldValue: JSON.stringify({ user: { id: "PRIVATE-first" } }),
      newValue: JSON.stringify({ user: { id: "PRIVATE-second" } }),
    }));
    window.analytics.captureProductEvent({ event: "first_site_completion_observed" });
  });
  await page.waitForTimeout(150);
  assert.equal(payloads.length, 2, "storage account switch invalidates the old verified scope");
  await page.evaluate(() => window.analytics.setAnalyticsScope("PRIVATE-second:/dashboard:"));
  await other.evaluate(() => window.channel.postMessage({ event: "SIGNED_IN", session: { user: { id: "PRIVATE-third" } } }));
  await page.waitForTimeout(150);
  await page.evaluate(() => window.analytics.captureProductEvent({ event: "first_site_completion_observed" }));
  await page.waitForTimeout(150);
  assert.equal(payloads.length, 2, "Supabase cookie-session sign-in broadcast also invalidates scope");
  await other.evaluate(() => window.channel.close());
  assert.equal(JSON.stringify(payloads).includes("PRIVATE"), false);
});

test("finding 4: unchanged-route hide/show adds no POST while navigation and return do", { timeout: 20000 }, async (t) => {
  const { newPage, payloads } = await fixture(t);
  const page = await newPage();
  await page.evaluate(() => {
    window.analytics.setAnalyticsScope("PRIVATE-account:/dashboard:");
    window.analytics.setAnalyticsPermission(true);
    window.analytics.captureScreen({ event: "screen_viewed", screen: "dashboard" }, "/dashboard:");
  });
  await waitForCount(payloads, 1);

  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => {
      window.dispatchEvent(new Event("pagehide"));
      window.analytics.suspendAnalytics();
      window.dispatchEvent(new Event("pageshow"));
      window.analytics.captureScreen({ event: "screen_viewed", screen: "dashboard" }, "/dashboard:");
    });
  }
  await page.waitForTimeout(200);
  assert.equal(payloads.length, 1, "unchanged-route hide/show cycles add no provider POST");

  await page.evaluate(() => {
    window.analytics.setAnalyticsScope("PRIVATE-account:/dashboard/members:");
    window.analytics.captureScreen({ event: "screen_viewed", screen: "members_list" }, "/dashboard/members:");
  });
  await waitForCount(payloads, 2);

  await page.evaluate(() => {
    window.analytics.setAnalyticsScope("PRIVATE-account:/dashboard:");
    window.analytics.captureScreen({ event: "screen_viewed", screen: "dashboard" }, "/dashboard:");
  });
  await waitForCount(payloads, 3);
  const views = eventsOf(payloads).map((e) => [e.event, e.properties.screen]);
  assert.deepEqual(views, [
    ["screen_viewed", "dashboard"],
    ["screen_viewed", "members_list"],
    ["screen_viewed", "dashboard"],
  ], "return to prior route counts as a new view");
});

test("finding 5: first-site attempt and outcome share the submit eligibility epoch", { timeout: 20000 }, async (t) => {
  const { newPage, payloads } = await fixture(t);
  const page = await newPage();
  await page.evaluate(() => {
    window.analytics.setAnalyticsScope("PRIVATE-account:/onboarding/first-site:");
    window.analytics.setAnalyticsPermission(true);
  });

  await page.evaluate(async () => {
    const epoch = window.analytics.analyticsEpoch();
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }, epoch);
    await new Promise((resolve) => setTimeout(resolve, 30));
    window.analytics.captureProductEvent({ event: "first_site_completion_observed" }, epoch);
  });
  await waitForCount(payloads, 2);
  assert.deepEqual(eventsOf(payloads).slice(0, 2).map((e) => e.event), ["first_site_submit_attempted", "first_site_completion_observed"]);

  await page.evaluate(async () => {
    const epoch = window.analytics.analyticsEpoch();
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }, epoch);
    await new Promise((resolve) => setTimeout(resolve, 30));
    window.analytics.setAnalyticsPermission(false);
    window.analytics.setAnalyticsScope("PRIVATE-second:/onboarding/first-site:");
    window.analytics.setAnalyticsPermission(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    window.analytics.captureProductEvent({ event: "first_site_completion_observed" }, epoch);
  });
  await page.waitForTimeout(200);
  assert.equal(payloads.length, 3, "stale outcome dropped after withdrawal and scope change");

  await page.evaluate(async () => {
    window.analytics.setAnalyticsPermission(false);
    const epoch = window.analytics.analyticsEpoch();
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }, epoch);
    window.analytics.setAnalyticsPermission(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    window.analytics.captureProductEvent({ event: "first_site_completion_observed" }, epoch);
  });
  await page.waitForTimeout(200);
  assert.equal(payloads.length, 3, "outcome for a pre-consent attempt is dropped");

  await page.evaluate(async () => {
    const epoch = window.analytics.analyticsEpoch();
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }, epoch);
    await new Promise((resolve) => setTimeout(resolve, 30));
    window.analytics.captureProductEvent({ event: "first_site_submit_failed", reason: "denied" }, epoch);
  });
  await waitForCount(payloads, 5);
  assert.deepEqual(eventsOf(payloads).slice(3).map((e) => e.event), ["first_site_submit_attempted", "first_site_submit_failed"]);
  assert.equal(eventsOf(payloads)[4].properties.reason, "denied");
});

test("pending outcomes are discarded on each independent scope, consent and suspension boundary", { timeout: 20000 }, async (t) => {
  const { newPage, payloads } = await fixture(t);
  const page = await newPage();
  await page.evaluate(() => {
    window.analytics.setAnalyticsScope("PRIVATE-account:/onboarding/first-site:");
    window.analytics.setAnalyticsPermission(true);
  });
  for (const boundary of ["consent", "scope", "suspend"]) {
    const prior = payloads.length;
    await page.evaluate(() => {
      window.pendingEpoch = window.analytics.analyticsEpoch();
      window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }, window.pendingEpoch);
    });
    await waitForCount(payloads, prior + 1);
    await page.evaluate((kind) => {
      if (kind === "consent") {
        window.analytics.setAnalyticsPermission(false);
        window.analytics.setAnalyticsPermission(true);
      } else if (kind === "scope") {
        window.analytics.setAnalyticsScope("PRIVATE-changed:/onboarding/first-site:");
      } else {
        window.analytics.suspendAnalytics();
      }
      window.analytics.captureProductEvent({ event: "first_site_submit_failed", reason: "uncertain" }, window.pendingEpoch);
    }, boundary);
    await page.waitForTimeout(150);
    assert.equal(payloads.length, prior + 1, `${boundary} alone discards the stale failure`);
  }
});

const { ENABLED_ENV, assertNoLeaks, sentryPage, settle } = await import("./sentry-browser-harness.mjs");
const TRACING_ENV = { ...ENABLED_ENV, NEXT_PUBLIC_SENTRY_TRACING_ENABLED: "true", NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE: "1" };

test("router transitions before Sentry readiness never throw and later navigations are traced", { timeout: 30000 }, async (t) => {
  const fixture = await sentryPage(t, TRACING_ENV, { holdSdk: true });
  await fixture.page.evaluate(() => {
    for (const type of ["push", "replace", "traverse"]) window.onRouterTransitionStart(`/dashboard/members/PRIVATE-${type}?q=PRIVATE`, type);
  });
  await settle(fixture.page, 200);
  assert.deepEqual(fixture.envelopes, []);
  fixture.releaseSdk();
  await fixture.page.waitForFunction(() => "__SENTRY__" in globalThis);
  await settle(fixture.page, 300);
  await fixture.navigate();
  await settle(fixture.page, 1500);
  await fixture.hide();
  await settle(fixture.page, 1500);
  const navigations = fixture.items("span").flatMap((container) => container.items)
    .filter((span) => span.is_segment && span.attributes["sentry.op"].value === "navigation");
  assert.deepEqual(navigations.map((span) => span.name), ["/dashboard/plans/[planId]"]);
  assert.deepEqual(fixture.pageErrors, []);
  assertNoLeaks(fixture.envelopes);
});

test("a failed Sentry SDK load leaves navigation and error boundaries working with no telemetry", { timeout: 30000 }, async (t) => {
  const fixture = await sentryPage(t, TRACING_ENV, { sdkStatus: 500 });
  await settle(fixture.page, 300);
  await fixture.navigate();
  await fixture.page.evaluate(() => window.captureBoundary("dashboard", "Error", "PRIVATE").catch(() => {}));
  await settle(fixture.page, 1000);
  assert.equal(await fixture.page.evaluate(() => location.pathname), "/dashboard/plans/11111111-2222-4333-8444-555555555555");
  assert.deepEqual(fixture.pageErrors, []);
  assert.deepEqual(fixture.envelopes, []);
});
