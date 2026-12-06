import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { createRequire } from "node:module";
import { chromium } from "@playwright/test";

const require = createRequire(new URL("../package.json", import.meta.url));
const ts = require("typescript");

const environment = process.env.TEST_TELEMETRY_ENVIRONMENT ?? "preproduction";

test(`real PostHog SDK sends only approved ${environment} payloads after consent and stops on withdrawal`, { timeout: 15000 }, async (t) => {
  const env = {
    NODE_ENV: "test",
    NEXT_PUBLIC_TELEMETRY_ALLOWED: "true", NEXT_PUBLIC_TELEMETRY_ENVIRONMENT: environment,
    NEXT_PUBLIC_TELEMETRY_RELEASE: "a".repeat(40), NEXT_PUBLIC_POSTHOG_ENABLED: "true",
    NEXT_PUBLIC_POSTHOG_KEY: "phc_synthetic", NEXT_PUBLIC_POSTHOG_HOST: "https://eu.i.posthog.com",
  };
  const modules = new Map();
  modules.set("/auth/session-revision.ts", await readFile(new URL("../src/lib/auth/session-revision.ts", import.meta.url), "utf8"));
  for (const name of ["analytics", "config", "policy"]) {
    const source = await readFile(new URL(`../src/lib/telemetry/${name}.ts`, import.meta.url), "utf8");
    modules.set(`/${name}.ts`, ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
  }
  modules.set("/sdk.js", await readFile(new URL("../node_modules/posthog-js/dist/module.no-external.js", import.meta.url), "utf8"));
  const server = createServer((req, res) => {
    res.setHeader("Referrer-Policy", "no-referrer");
    if (modules.has(req.url)) {
      res.setHeader("Content-Type", "text/javascript");
      res.end(modules.get(req.url));
    } else {
      res.setHeader("Content-Type", "text/html");
      res.end(`<script>globalThis.process={env:${JSON.stringify(env)}}</script><script type="importmap">{"imports":{"posthog-js/no-external":"/sdk.js"}}</script><script type="module">import * as analytics from '/analytics.ts';window.analytics=analytics;</script>`);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36" });
  const page = await context.newPage();
  page.on("console", (message) => t.diagnostic(`browser ${message.type()}: ${message.text()}`));
  page.on("pageerror", (error) => t.diagnostic(error.message));
  let responseStatus = 200;
  const outgoing = [];
  const payloads = [];
  await page.context().route("**/*", async (route) => {
    const request = route.request();
    if (request.url().startsWith(origin)) return route.continue();
    outgoing.push(request.url());
    assert.equal(request.headers().referer, undefined);
    const url = new URL(request.url());
    t.diagnostic(`intercepted ${url.pathname} ${url.searchParams.get("compression") ?? "uncompressed"}`);
    const body = request.postDataBuffer();
    if (/^\/(?:i\/v0\/)?e\/?$/.test(url.pathname) && body) {
      const raw = body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body).toString() : body.toString();
      const data = new URLSearchParams(raw).get("data");
      const json = data ? Buffer.from(data, "base64").toString() : raw;
      payloads.push(JSON.parse(json));
    }
    return route.fulfill({ status: responseStatus, contentType: "application/json", body: '{"status":1}' });
  });
  await page.goto(`${origin}/dashboard?organizationId=PRIVATE-ORG&token=PRIVATE-TOKEN`);
  await page.waitForFunction(() => !!window.analytics);
  await page.evaluate(() => {
    window.analytics.setAnalyticsScope("PRIVATE-account:PRIVATE-ORG");
    window.analytics.captureProductEvent({ event: "screen_viewed", screen: "dashboard" });
  });
  assert.deepEqual(outgoing, []);
  assert.equal(await page.evaluate(() => document.cookie), "");
  await page.evaluate(() => {
    window.analytics.setAnalyticsPermission(true);
    window.analytics.captureProductEvent({ event: "screen_viewed", screen: "dashboard", secret: "PRIVATE" });
  });
  await page.waitForFunction(() => performance.getEntriesByType("resource").some((r) => r.name.includes("eu.i.posthog.com")), null, { timeout: 5000 });
  assert.equal(payloads.length, 1);
  const first = payloads[0];
  t.diagnostic(`payload shape ${Object.keys(first).join(",")}`);
  const event = first.batch?.[0] ?? (Array.isArray(first) ? first[0] : first);
  assert.equal(event.event, "screen_viewed");
  assert.equal(JSON.stringify(first).includes("PRIVATE"), false);
  assert.equal(event.properties.token, "phc_synthetic");
  assert.deepEqual(Object.keys(event.properties).sort(), ["$geoip_disable", "$process_person_profile", "distinct_id", "environment", "release", "schema_version", "screen", "token"].sort());
  assert.equal(event.properties.environment, environment);
  assert.match(event.properties.distinct_id, /^[a-f0-9-]{36}$/);
  assert.equal(await page.evaluate(() => document.cookie), "");
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).sort()), ["gymtrack.analytics-permission.v1", "gymtrack.analytics-sdk-permission.v1"]);
  assert.deepEqual(await page.evaluate(() => Object.keys(sessionStorage)), []);
  await page.clock.install();
  responseStatus = 500;
  await page.evaluate(() => window.analytics.captureProductEvent({ event: "first_site_submit_attempted" }));
  await page.waitForResponse((response) => response.url().includes("eu.i.posthog.com") && response.status() === 500);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  assert.equal(payloads.length, 2);
  await page.evaluate(() => {
    window.analytics.setAnalyticsPermission(false);
    window.analytics.captureProductEvent({ event: "first_site_submit_attempted" });
  });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.clock.fastForward(30000);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  assert.equal(payloads.length, 2, "queued failures cannot send after withdrawal, including page unload");
  responseStatus = 200;
  await page.evaluate(() => {
    window.analytics.setAnalyticsScope("PRIVATE-second-account");
    window.analytics.setAnalyticsPermission(true);
    window.analytics.captureProductEvent({ event: "screen_viewed", screen: "members_list" });
  });
  await page.waitForResponse((response) => response.url().includes("eu.i.posthog.com") && response.status() === 200);
  assert.equal(payloads.length, 3);
  assert.notEqual(payloads[2].batch[0].properties.distinct_id, event.properties.distinct_id);
  await page.clock.fastForward(30000);
  await page.waitForTimeout(150);
  assert.equal(payloads.length, 3, "old consent generation remains blocked after re-enabling");
  const privacyPage = await page.context().newPage();
  await privacyPage.addInitScript(() => Object.defineProperty(navigator, "globalPrivacyControl", { value: true }));
  await privacyPage.goto(`${origin}/dashboard`);
  await privacyPage.waitForFunction(() => !!window.analytics);
  await privacyPage.evaluate(() => {
    window.analytics.setAnalyticsScope("PRIVATE-third-account");
    window.analytics.setAnalyticsPermission(true);
    window.analytics.captureProductEvent({ event: "screen_viewed", screen: "dashboard" });
  });
  await privacyPage.waitForTimeout(100);
  assert.equal(payloads.length, 3, "GPC blocks previously consented analytics");
  assert.equal(await privacyPage.evaluate(() => performance.getEntriesByType("resource").some((r) => r.name.endsWith("/sdk.js"))), false);
  await privacyPage.close();
  assert.ok(outgoing.every((url) => /^\/(?:i\/v0\/)?e\/?$/.test(new URL(url).pathname)), "no config, replay, flag, CDN or other product requests");
});
