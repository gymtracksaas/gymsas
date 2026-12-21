import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { createRequire } from "node:module";
import { chromium } from "@playwright/test";
import { hasExactHostname, isExactOrigin } from "./url-match.mjs";

const POSTHOG_HOST = "eu.i.posthog.com";

function isPostHogResponse(response, status) {
  try {
    const url = new URL(response.url());
    return url.protocol === "https:" && hasExactHostname(url.href, POSTHOG_HOST) && response.status() === status;
  } catch {
    return false;
  }
}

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
  for (const name of ["auth/session-revision", "telemetry/analytics", "telemetry/config", "telemetry/policy"]) {
    const source = await readFile(new URL(`../src/lib/${name}.ts`, import.meta.url), "utf8");
    modules.set(`/${name.replace("telemetry/", "")}.ts`, ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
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
    if (isExactOrigin(request.url(), origin)) return route.continue();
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
  await page.waitForFunction((host) => performance.getEntriesByType("resource").some((r) => {
    try {
      return new URL(r.name).hostname === host;
    } catch {
      return false;
    }
  }), POSTHOG_HOST, { timeout: 5000 });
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
  await page.waitForResponse((response) => isPostHogResponse(response, 500));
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
  await page.waitForResponse((response) => isPostHogResponse(response, 200));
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

const { ENABLED_ENV, SECRETS, assertNoLeaks, assertNoPropagation, sentryPage, settle } = await import("./sentry-browser-harness.mjs");
const forbiddenSpanAttribute = /^(?:url\.(?!template$)|user|client\.|server\.|device\.|ui\.component_name)|\.(?:element|target|url)$|lcp\.id$|cls\.source/;

async function exerciseErrors(fixture) {
  await fixture.page.evaluate(async ({ email, pin }) => {
    await window.captureBoundary("dashboard", "TypeError", "Failed to fetch");
    await window.captureBoundary("root", "Error", `Minified React error #310 ${email}`);
    await window.captureBoundary("admin", "RangeError", `cash pin ${pin}`);
    await window.captureBoundary("global", "Error", `Hydration failed for ${email}`);
    await window.scheduleThrow("ChunkLoadError", `Loading chunk 42 failed. ${email}`);
  }, SECRETS);
}

for (const [label, env] of [
  ["all telemetry off", { ...ENABLED_ENV, NEXT_PUBLIC_SENTRY_ENABLED: "false", NEXT_PUBLIC_SENTRY_TRACING_ENABLED: "true" }],
  ["unapproved environment", { ...ENABLED_ENV, NEXT_PUBLIC_TELEMETRY_ENVIRONMENT: "disabled", NEXT_PUBLIC_SENTRY_TRACING_ENABLED: "true", NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE: "1" }],
  ["unapproved preview build", { ...ENABLED_ENV, NEXT_PUBLIC_TELEMETRY_ALLOWED: "false", NEXT_PUBLIC_SENTRY_TRACING_ENABLED: "true" }],
]) {
  test(`Sentry toggle matrix: ${label} downloads and initializes no SDK and sends nothing`, { timeout: 30000 }, async (t) => {
    const fixture = await sentryPage(t, env);
    await exerciseErrors(fixture);
    await fixture.callApis();
    await fixture.navigate();
    await settle(fixture.page);
    await fixture.hide();
    await settle(fixture.page, 500);
    assert.ok(fixture.scripts.includes("/sentry-browser.fixture.js"));
    assert.deepEqual(fixture.scripts.filter((path) => path.startsWith("/sentry-browser-")), [], "no SDK chunk download");
    assert.equal(await fixture.page.evaluate(() => "__SENTRY__" in globalThis), false);
    assert.deepEqual(fixture.envelopes, []);
    assertNoPropagation(fixture.outgoing, fixture.origin);
  });
}

for (const [label, env] of [
  ["errors on, tracing off", ENABLED_ENV],
  ["errors on, tracing switch off with override", { ...ENABLED_ENV, NEXT_PUBLIC_SENTRY_TRACING_ENABLED: "false", NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE: "1" }],
  ["invalid sample rate", { ...ENABLED_ENV, NEXT_PUBLIC_SENTRY_TRACING_ENABLED: "true", NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE: "1.5" }],
]) {
  test(`Sentry toggle matrix: ${label} sends classified errors only, with zero spans`, { timeout: 30000 }, async (t) => {
    const fixture = await sentryPage(t, env);
    await exerciseErrors(fixture);
    await fixture.callApis();
    await fixture.navigate();
    await settle(fixture.page);
    await fixture.hide();
    await settle(fixture.page, 1500);
    assert.equal(fixture.items("event").length, 5);
    assert.deepEqual([...new Set(fixture.envelopes.flatMap((envelope) => envelope.items.map(([header]) => header.type)))], ["event"]);
    assert.equal(await fixture.page.evaluate(() => globalThis.__SENTRY__?.[globalThis.__SENTRY__.version]?.defaultCurrentScope?.getClient()?.getOptions().tracesSampleRate), undefined);
    assertNoLeaks(fixture.envelopes);
    assertNoPropagation(fixture.outgoing, fixture.origin);
  });
}

test("Sentry with tracing on streams sanitized spans, Web Vitals and classified Debug-ID errors", { timeout: 40000 }, async (t) => {
  const fixture = await sentryPage(t, { ...ENABLED_ENV, NEXT_PUBLIC_SENTRY_TRACING_ENABLED: "true", NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE: "1" });
  await settle(fixture.page, 300);
  await fixture.page.evaluate(() => {
    const block = document.createElement("div");
    block.style.height = "240px";
    block.textContent = "shift";
    document.getElementById("slot").append(block);
  });
  await fixture.page.mouse.click(...await fixture.page.locator("button").boundingBox().then((box) => [box.x + 5, box.y + 5]));
  await fixture.callApis();
  await settle(fixture.page, 1500);
  await fixture.navigate();
  await settle(fixture.page, 200);
  await exerciseErrors(fixture);
  await settle(fixture.page, 1500);
  await fixture.hide();
  await settle(fixture.page, 2000);

  assertNoLeaks(fixture.envelopes);
  assertNoPropagation(fixture.outgoing, fixture.origin);
  const types = new Set(fixture.envelopes.flatMap((envelope) => envelope.items.map(([header]) => header.type)));
  assert.deepEqual([...types].sort(), ["event", "span"]);
  for (const envelope of fixture.envelopes.filter((item) => item.header.trace)) {
    assert.ok(["/dashboard/members/[memberId]", "/dashboard/plans/[planId]"].includes(envelope.header.trace.transaction), envelope.header.trace.transaction);
  }
  const containers = fixture.items("span");
  assert.ok(containers.every((container) => container.ingest_settings.infer_ip === "never" && container.ingest_settings.infer_user_agent === "never"));
  const spans = containers.flatMap((container) => container.items);
  for (const span of spans) {
    for (const key of Object.keys(span.attributes)) assert.doesNotMatch(key, forbiddenSpanAttribute, `${span.name}: ${key}`);
    assert.equal(span.links, undefined);
  }
  const pageload = spans.find((span) => span.is_segment && span.attributes["sentry.op"].value === "pageload");
  assert.equal(pageload.name, "/dashboard/members/[memberId]");
  for (const vital of ["fcp", "ttfb"]) assert.ok(pageload.attributes[`browser.web_vital.${vital}.value`].value > 0, vital);
  const children = spans.filter((span) => span.trace_id === pageload.trace_id && !span.is_segment);
  assert.ok(children.length > 5);
  assert.ok(children.every((span) => span.parent_span_id === pageload.span_id));
  const vital = (op, metric) => children.find((span) => span.attributes["sentry.op"].value === op)?.attributes[`browser.web_vital.${metric}.value`].value;
  assert.ok(vital("ui.webvital.lcp", "lcp") > 0, "LCP");
  assert.ok(vital("ui.webvital.cls", "cls") > 0, "CLS");
  assert.ok(vital("ui.interaction.click", "inp") >= 100, "INP");
  const requests = children.filter((span) => span.attributes["sentry.op"].value === "http.client").map((span) => span.name).sort();
  assert.deepEqual(requests, ["GET /dashboard/memberships/member-search", "GET external_request"]);
  const navigation = spans.find((span) => span.is_segment && span.attributes["sentry.op"].value === "navigation");
  assert.equal(navigation.name, "/dashboard/plans/[planId]");
  assert.equal(navigation.attributes["navigation.type"].value, "router.push");
  assert.equal(navigation.attributes["url.template"].value, "/dashboard/plans/[planId]");

  const events = fixture.items("event");
  assert.equal(events.length, 5);
  assert.deepEqual(events.map((event) => [event.tags.error_boundary, event.tags.error_class]).sort(), [
    ["admin", "render"], ["dashboard", "network"], ["global", "hydration"], ["root", "render"], ["unhandled", "chunk_load"],
  ]);
  for (const event of events) {
    assert.equal(event.tags.route_template, "/dashboard/plans/[planId]");
    assert.equal(event.tags.viewport_bucket, "desktop");
    assert.deepEqual(Object.keys(event.tags).sort(), ["error_boundary", "error_class", "route_template", "viewport_bucket"]);
    assert.equal(event.exception.values.at(-1).value, "Application error (details withheld)");
    assert.equal(event.contexts.trace.trace_id, navigation.trace_id);
    const frames = event.exception.values.flatMap((value) => value.stacktrace?.frames ?? []);
    const aliased = frames.filter((frame) => frame.filename);
    assert.ok(aliased.length > 0);
    for (const frame of aliased) {
      assert.match(frame.filename, /^app:\/\/\/sentry\/00000000-0000-4000-8000-\d{12}\.js$/);
      assert.ok(Number.isInteger(frame.lineno) && Number.isInteger(frame.colno));
      assert.equal(typeof frame.in_app, "boolean");
    }
    assert.ok(event.debug_meta.images.every((image) => aliased.some((frame) => frame.filename === image.code_file)));
  }
  assert.ok(new Set(events.flatMap((event) => event.debug_meta.images.map((image) => image.debug_id))).size >= 2, "distinct Debug IDs per chunk");
});

test("Sentry tags mobile viewports and keeps tracing off for production builds without the switch", { timeout: 30000 }, async (t) => {
  const fixture = await sentryPage(t, { ...ENABLED_ENV, NEXT_PUBLIC_TELEMETRY_ENVIRONMENT: "production" }, { viewport: { width: 375, height: 740 } });
  await fixture.page.evaluate(() => window.captureBoundary("dashboard", "TypeError", "x is undefined"));
  await settle(fixture.page, 1000);
  const [event] = fixture.items("event");
  assert.deepEqual(event.tags, { error_class: "render", route_template: "/dashboard/members/[memberId]", error_boundary: "dashboard", viewport_bucket: "mobile" });
  assert.equal(event.environment, "production");
  assert.equal(fixture.items("span").length, 0);
});
