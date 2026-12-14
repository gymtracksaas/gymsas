import test from "node:test";
import assert from "node:assert/strict";
import { parseProductEvent, screenForPath, telemetryEnvironment, tracesSampleRate, validRelease } from "./policy.ts";
import { telemetryConfig } from "./config.ts";
import { scrubError } from "./sentry-options.ts";

test("production web telemetry requires an explicit Vercel production opt-in", () => {
  for (const env of [{}, { NODE_ENV: "production" }, { NODE_ENV: "development", CI: "1" },
    { VERCEL: "1", VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "develop" },
    { VERCEL_ENV: "production", GYMTRACK_WEB_TELEMETRY_PRODUCTION: "true" },
    { VERCEL: "1", VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feature", GYMTRACK_WEB_TELEMETRY_PRODUCTION: "true" },
    { VERCEL: "1", VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feature" }]) {
    assert.equal(telemetryEnvironment(env), "disabled");
  }
  assert.equal(telemetryEnvironment({ NODE_ENV: "development" }), "development");
  assert.equal(telemetryEnvironment({ CI: "1", VERCEL: "1", VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "develop" }), "preproduction");
  assert.equal(telemetryEnvironment({ VERCEL: "1", VERCEL_ENV: "production", GYMTRACK_WEB_TELEMETRY_PRODUCTION: "true" }), "production");
  assert.equal(validRelease("<git-commit-sha>"), null);
  assert.equal(validRelease("a".repeat(40)), "a".repeat(40));
});

test("browser tracing stays off unless the switch, Sentry and an approved environment agree", () => {
  assert.equal(tracesSampleRate(true, "preproduction", undefined, undefined), null);
  assert.equal(tracesSampleRate(true, "preproduction", "false", "1"), null);
  assert.equal(tracesSampleRate(false, "preproduction", "true", "1"), null);
  for (const environment of ["disabled", "ci", "staging", undefined]) assert.equal(tracesSampleRate(true, environment, "true", "1"), null);
  assert.equal(tracesSampleRate(true, "preproduction", "true", undefined), 0.2);
  assert.equal(tracesSampleRate(true, "production", "true", ""), 0.1);
  assert.equal(tracesSampleRate(true, "development", "true", undefined), null);
  assert.equal(tracesSampleRate(true, "development", "true", "0.5"), 0.5);
  assert.equal(tracesSampleRate(true, "production", "true", "1"), 1);
  assert.equal(tracesSampleRate(true, "production", "true", "1.0"), 1);
  for (const invalid of ["0", "1.5", "-0.1", "NaN", "Infinity", " 0.5", "0.5x", "0x1", "1e-1", ".5", "true"]) {
    assert.equal(tracesSampleRate(true, "preproduction", "true", invalid), null, invalid);
  }
});

test("event boundary discards unexpected names, routes, reasons and private fields", () => {
  assert.equal(screenForPath("/dashboard/members/private-member"), null);
  assert.equal(screenForPath("/dashboard?organizationId=private"), null);
  assert.equal(screenForPath("/login"), null);
  assert.equal(screenForPath("/dashboard/members"), "members_list");
  assert.equal(parseProductEvent("$pageview", {}), null);
  assert.equal(parseProductEvent("screen_viewed", { screen: "/private" }), null);
  assert.equal(parseProductEvent("first_site_submit_failed", { reason: "secret" }), null);
  assert.deepEqual(parseProductEvent("screen_viewed", { screen: "dashboard", email: "private", $current_url: "private" }), { event: "screen_viewed", screen: "dashboard" });
  assert.deepEqual(parseProductEvent("first_site_completion_observed", { name: "private" }), { event: "first_site_completion_observed" });
});

test("malformed configuration fails closed even with enable switches", (t) => {
  const vars = {
    NEXT_PUBLIC_TELEMETRY_ALLOWED: "true", NEXT_PUBLIC_TELEMETRY_ENVIRONMENT: "preproduction",
    NEXT_PUBLIC_TELEMETRY_RELEASE: "a".repeat(40), NEXT_PUBLIC_POSTHOG_ENABLED: "true",
    NEXT_PUBLIC_POSTHOG_KEY: "phc_synthetic", NEXT_PUBLIC_POSTHOG_HOST: "https://eu.i.posthog.com",
    NEXT_PUBLIC_SENTRY_ENABLED: "true", NEXT_PUBLIC_SENTRY_DSN: "https://abc@o123.ingest.de.sentry.io/123",
  };
  for (const [key, value] of Object.entries(vars)) {
    const previous = process.env[key];
    t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous);
    process.env[key] = value;
  }
  assert.equal(telemetryConfig().analytics, true);
  assert.equal(telemetryConfig().sentry, true);
  process.env.NEXT_PUBLIC_TELEMETRY_ENVIRONMENT = "production";
  assert.equal(telemetryConfig().analytics, true);
  assert.equal(telemetryConfig().sentry, true);
  assert.equal(telemetryConfig().tracesSampleRate, null);
  process.env.NEXT_PUBLIC_SENTRY_TRACING_ENABLED = "true";
  t.after(() => { delete process.env.NEXT_PUBLIC_SENTRY_TRACING_ENABLED; });
  assert.equal(telemetryConfig().tracesSampleRate, 0.1);
  process.env.NEXT_PUBLIC_POSTHOG_HOST = "https://untrusted.example";
  process.env.NEXT_PUBLIC_SENTRY_DSN = "invalid";
  assert.equal(telemetryConfig().analytics, false);
  assert.equal(telemetryConfig().sentry, false);
  assert.equal(telemetryConfig().tracesSampleRate, null);
  process.env.NEXT_PUBLIC_TELEMETRY_ALLOWED = "false";
  assert.equal(telemetryConfig().allowed, false);
});

test("Sentry reconstruction removes planted secrets while preserving source locations", () => {
  const secret = "PRIVATE-tenant-token@example.test";
  const result = scrubError({ type: undefined, event_id: "abc", message: secret, user: { email: secret },
    request: { url: `https://app.test/member/${secret}`, headers: { Authorization: secret } },
    breadcrumbs: [{ message: secret }], contexts: { private: { value: secret } }, extra: { secret }, tags: { secret },
    exception: { values: [{ type: "TypeError", value: secret, stacktrace: { frames: [
      { filename: `https://app.test/_next/static/chunk.js?token=${secret}`, lineno: 12, colno: 8, vars: { secret }, function: secret },
      { filename: `https://app.test/member/${secret}`, lineno: 2 },
    ] } }] },
    debug_meta: { images: [{ type: "sourcemap", code_file: "https://app.test/_next/static/chunk.js", debug_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }] },
  });
  assert.ok(result);
  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal(result.request, undefined);
  assert.equal(result.exception.values[0].stacktrace.frames[0].filename, "app:///sentry/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.js");
  assert.equal(result.exception.values[0].stacktrace.frames[0].lineno, 12);
  assert.equal(result.exception.values[0].stacktrace.frames[1].filename, undefined);
  assert.equal(result.debug_meta.images.length, 1);
  assert.equal(scrubError({ type: undefined, message: secret }), null);
});
