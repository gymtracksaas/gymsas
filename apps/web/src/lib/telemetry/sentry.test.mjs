import test from "node:test";
import { channel } from "node:diagnostics_channel";
import assert from "node:assert/strict";
import * as Sentry from "@sentry/nextjs";
import { createRequire } from "node:module";
import { readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { classifyError, routeTemplate, routeTemplates, scrubError, scrubBrowserError, scrubSpan, sentryOptions, serverSentryOptions } from "./sentry-options.ts";

const debugId = "12345678-1234-4321-abcd-1234567890ab";

function syntheticEvent(frames, images) {
  return {
    type: undefined,
    event_id: "test-event",
    timestamp: 1,
    platform: "node",
    exception: { values: [{ type: "TypeError", value: "hidden", stacktrace: { frames } }] },
    debug_meta: { images },
  };
}

async function appRoutes(directory = new URL("../../app/", import.meta.url), prefix = "") {
  const routes = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith("@") || entry.name.startsWith("_")) continue;
      const segment = /^\(.+\)$/.test(entry.name) ? "" : `/${entry.name}`;
      routes.push(...await appRoutes(new URL(`${entry.name}/`, directory), prefix + segment));
    } else if (/^(?:page\.tsx|route\.ts)$/.test(entry.name)) routes.push(prefix || "/");
  }
  return routes;
}

test("route normalizer covers exactly the real App Router routes and never returns raw paths", async () => {
  assert.deepEqual([...routeTemplates].sort(), [...new Set(await appRoutes())].sort());
  for (const template of routeTemplates) assert.equal(routeTemplate(template), template);
  const origin = "https://app.gymtrack.test";
  const id = "8c1f9f0e-4b5a-4c1e-9f3e-2d7a1b6c0e55";
  const cases = [
    [`${origin}/dashboard/announcements?organization=${id}`, "/dashboard/announcements"],
    [`${origin}/dashboard/members/${id}?q=Fatima#token=PRIVATE`, "/dashboard/members/[memberId]"],
    [`${origin}/dashboard/members/new`, "/dashboard/members/new"],
    [`${origin}/dashboard/members/register/`, "/dashboard/members/register"],
    [`${origin}/dashboard/memberships/${id}/edit`, "/dashboard/memberships/[membershipId]/edit"],
    [`${origin}/dashboard/memberships/member-search?q=0612345678`, "/dashboard/memberships/member-search"],
    [`${origin}/admin/organizations/new`, "/admin/organizations/new"],
    [`${origin}/admin/organizations/${id}`, "/admin/organizations/[organizationId]"],
    [`${origin}/admin/organizations/${id}/import/file?siteId=${id}&action=send`, "/admin/organizations/[organizationId]/import/file"],
    [`${origin}/invite#token=eyJhbGciOiJIUzI1NiJ9.PRIVATE.sig`, "/invite"],
    [`${origin}/`, "/"],
    [`${origin}/dashboard/members/${id}/PRIVATE`, "unknown_route"],
    [`${origin}/PRIVATE-fatima@example.test`, "unknown_route"],
    [`${origin}/dashboard//members`, "unknown_route"],
    ["https://evil.example/dashboard/members", "external_request"],
    ["https://synthetic.supabase.co/auth/v1/token?grant_type=password", "external_request"],
    [`/dashboard/plans/${id}`, "/dashboard/plans/[planId]"],
    ["http://[invalid", "unknown_route"],
    [undefined, "unknown_route"],
  ];
  for (const [input, expected] of cases) assert.equal(routeTemplate(input, origin), expected, String(input));
});

test("route attribution survives encoded, relative, protocol-relative and malformed inputs across pageload, navigation, fetch and server actions", () => {
  const origin = "https://app.gymtrack.test";
  const id = "8c1f9f0e-4b5a-4c1e-9f3e-2d7a1b6c0e55";
  const current = `${origin}/dashboard/members/${id}?q=Fatima`;
  const cases = [
    [`${origin}/dashboard`, "/dashboard"],
    [`/dashboard/memberships/${id}?tab=history`, "/dashboard/memberships/[membershipId]"],
    [`/dashboard/deadlines#row-PRIVATE`, "/dashboard/deadlines"],
    ["/dashboard/deadlines/message-texts", "/dashboard/deadlines/message-texts"],
    ["/dashboard/messages?organization=PRIVATE", "/dashboard/messages"],
    ["/dashboard/promotions?organization=PRIVATE&offset=25", "/dashboard/promotions"],
    [`/dashboard/deadlines/reminder-queue`, "/dashboard/deadlines/reminder-queue"],
    [`/dashboard/deadlines/reminder-state?q=PRIVATE`, "/dashboard/deadlines/reminder-state"],
    ["?q=PRIVATE-0612345678", "/dashboard/members/[memberId]"],
    ["#PRIVATE-token", "/dashboard/members/[memberId]"],
    [`${id}/edit`, "/dashboard/members/[memberId]/edit"],
    [`${origin}/dashboard/%6Dembers/new`, "/dashboard/members/new"],
    [`${origin}/dashboard/members/PRIVATE%40example.test`, "/dashboard/members/[memberId]"],
    [`${origin}/dashboard/members/%E0%A4%A`, "unknown_route"],
    [`${origin}/dashboard/members/%2F`, "/dashboard/members/[memberId]"],
    ["//evil.example/dashboard/members", "external_request"],
    ["//app.gymtrack.test/dashboard/plans", "/dashboard/plans"],
    ["http://app.gymtrack.test/dashboard", "external_request"],
    ["mailto:PRIVATE@example.test", "external_request"],
    ["javascript:alert(1)", "external_request"],
    ["http://[invalid", "unknown_route"],
    ["", "unknown_route"],
  ];
  for (const [input, expected] of cases) assert.equal(routeTemplate(input, origin, current), expected, String(input));
  assert.equal(routeTemplate("?q=PRIVATE", origin), "/", "without a current page a relative query resolves against the origin");
  assert.equal(routeTemplate("?q=PRIVATE", origin, "https://evil.example/dashboard/members/new"), "/", "a foreign current page is ignored");
  assert.equal(routeTemplate("?q=PRIVATE", origin, "not a url"), "unknown_route");
});

test("scrubbed spans for navigation, fetch and server actions serialize only route templates", (t) => {
  const origin = "https://app.gymtrack.test";
  const id = "8c1f9f0e-4b5a-4c1e-9f3e-2d7a1b6c0e55";
  const secret = "PRIVATE-fatima@example.test";
  const priorLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { value: { origin, href: `${origin}/dashboard/members/new?name=${secret}` }, configurable: true });
  t.after(() => priorLocation ? Object.defineProperty(globalThis, "location", priorLocation) : delete globalThis.location);
  const base = { trace_id: "a".repeat(32), span_id: "b".repeat(16), start_timestamp: 1, end_timestamp: 2, status: "ok", is_segment: false };
  const http = (method, url) => scrubSpan({ ...base, name: `${method} ${url}`, attributes: {
    "sentry.op": "http.client", "http.request.method": method, "url.full": url, "http.query": `name=${secret}`, "http.fragment": secret,
    "server.address": "app.gymtrack.test", "next.action": secret, "http.request.header.next_action": secret,
  } });
  const serverAction = http("POST", `${origin}/dashboard/members/new?name=${secret}`);
  const relativeAction = http("POST", `?name=${secret}`);
  const memberFetch = http("GET", `/dashboard/members/${encodeURIComponent(secret)}#${secret}`);
  const foreign = http("GET", `//${secret.split("@")[1]}/${secret}`);
  assert.equal(serverAction.name, "POST /dashboard/members/new");
  assert.equal(relativeAction.name, "POST /dashboard/members/new");
  assert.equal(memberFetch.name, "GET /dashboard/members/[memberId]");
  assert.equal(foreign.name, "GET external_request");
  for (const span of [serverAction, relativeAction, memberFetch, foreign]) {
    assert.deepEqual(span.attributes, { "sentry.op": "http.client", "http.request.method": span.name.split(" ")[0] });
  }
  const navigation = scrubSpan({ ...base, name: `/dashboard/members/${secret}`, is_segment: true, attributes: {
    "sentry.op": "navigation", "url.template": `/dashboard/members/${secret}`, "sentry.segment.name": "/dashboard/members/[memberId]",
    "sentry.transaction": `/dashboard/members/${secret}`, "navigation.type": "router.push",
  } });
  assert.equal(navigation.name, "unknown_route");
  assert.deepEqual(navigation.attributes, {
    "sentry.op": "navigation", "url.template": "unknown_route", "sentry.segment.name": "/dashboard/members/[memberId]",
    "sentry.transaction": "unknown_route", "navigation.type": "router.push",
  });
  const serialized = JSON.stringify([serverAction, relativeAction, memberFetch, foreign, navigation]);
  for (const marker of ["PRIVATE", "fatima", "example.test", "%40", "name="]) assert.equal(serialized.includes(marker), false, marker);
});

test("errors are classified into a fixed enum before the message is withheld", () => {
  for (const code of [418, 419, 422, 423, 425]) {
    assert.equal(classifyError("Error", `Minified React error #${code}; visit https://react.dev/errors/${code}`, true), "hydration");
  }
  assert.equal(classifyError("Error", "Hydration failed because the server rendered HTML didn't match the client.", false), "hydration");
  assert.equal(classifyError("ChunkLoadError", "Loading chunk 123 failed.", false), "chunk_load");
  assert.equal(classifyError("TypeError", "Failed to fetch dynamically imported module: https://x/_next/a.js", false), "chunk_load");
  assert.equal(classifyError("Error", "Loading CSS chunk app-layout failed.", false), "chunk_load");
  assert.equal(classifyError("TypeError", "Failed to fetch", false), "network");
  assert.equal(classifyError("TypeError", "Load failed", false), "network");
  assert.equal(classifyError("TypeError", "NetworkError when attempting to fetch resource.", false), "network");
  assert.equal(classifyError("TypeError", "Failed to fetch member PRIVATE", false), "runtime");
  assert.equal(classifyError("Error", "Minified React error #310", false), "render");
  assert.equal(classifyError("TypeError", "x is undefined", true), "render");
  assert.equal(classifyError("RangeError", "bad", false), "runtime");
  assert.equal(classifyError(undefined, undefined, false), "unknown");
});

test("SDK options use the v11 restrictive data-collection baseline and omit tracing", () => {
  const options = sentryOptions();
  for (const obsolete of ["sendDefaultPii", "enableLogs", "enableMetrics", "tracesSampleRate", "tracesSampler", "beforeSendSpan", "ignoreSpans"]) {
    assert.equal(Object.hasOwn(options, obsolete), false, obsolete);
  }
  assert.deepEqual(options.dataCollection, {
    userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false,
    graphQL: { document: false, variables: false }, genAI: { inputs: false, outputs: false }, mcp: { inputs: false, outputs: false },
    databaseQueryData: false, queues: false, stackFrameVariables: false, frameContextLines: 0,
  });
  assert.deepEqual(options.tracePropagationTargets, []);
  assert.equal(options.enableOpenTelemetrySetup, false);
  assert.equal(options.replaysSessionSampleRate, 0);
  assert.equal(options.replaysOnErrorSampleRate, 0);
  assert.equal(options.beforeSendLog({ level: "info", message: "PRIVATE" }), null);
  assert.equal(options.beforeSendMetric({ name: "x", type: "counter", value: 1 }), null);
  assert.equal(options.beforeBreadcrumb({ message: "PRIVATE" }), null);
});

test("span scrubber keeps timings, vitals and trace links but drops every unapproved attribute", () => {
  const secret = "PRIVATE-fatima@example.test";
  const base = { trace_id: "a".repeat(32), span_id: "b".repeat(16), start_timestamp: 1, end_timestamp: 2, status: "ok" };
  const segment = scrubSpan({ ...base, name: `/dashboard/members/${secret}`, is_segment: true, links: [{ trace_id: "c".repeat(32) }], attributes: {
    "sentry.op": "pageload", "sentry.origin": "auto.pageload.nextjs.app_router_instrumentation", "sentry.sample_rate": 0.2,
    "browser.web_vital.fcp.value": 120, "browser.web_vital.ttfb.value": { value: 40, type: "double" }, "url.full": `https://x/${secret}#token=${secret}`,
    "browser.web_vital.lcp.id": secret, "device.memory.estimated_capacity": 8, "sentry.source": `/members/${secret}`, "sentry.status.message": "Fatima Zahra", "navigation.type": "x".repeat(65),
    "url.template": `/dashboard/members/${secret}`, "user_agent.original": "Chrome", "user.email": secret, "client.address": "10.0.0.1",
    "sentry.segment.name": "/dashboard/members/[memberId]", "browser.web_vital.lcp.element": `div#${secret}`, "custom.flag": true,
  } });
  assert.equal(segment.name, "unknown_route");
  assert.equal(segment.links, undefined);
  assert.deepEqual(segment.attributes, {
    "sentry.op": "pageload", "sentry.origin": "auto.pageload.nextjs.app_router_instrumentation", "sentry.sample_rate": 0.2,
    "browser.web_vital.fcp.value": 120, "browser.web_vital.ttfb.value": 40, "url.template": "unknown_route",
    "sentry.segment.name": "/dashboard/members/[memberId]",
  });
  const child = scrubSpan({ ...base, parent_span_id: "d".repeat(16), name: "GET synthetic.supabase.co", is_segment: false,
    attributes: { "sentry.op": "http.client", "http.request.method": "GET", "http.response.status_code": 200, "server.address": "synthetic.supabase.co",
      "url.full": `https://synthetic.supabase.co/rest/v1/members?email=${secret}`, "http.request.same_origin": false, "device.processor_count": 8 } });
  assert.equal(child.name, "GET external_request");
  assert.equal(child.parent_span_id, "d".repeat(16));
  assert.deepEqual(child.attributes, { "sentry.op": "http.client", "http.request.method": "GET", "http.response.status_code": 200, "http.request.same_origin": false });
  assert.equal(scrubSpan({ ...base, name: "GET x", is_segment: false, attributes: { "sentry.op": "http.client", "http.request.method": "TRACE" } }).name, "unknown_request");
  const vital = scrubSpan({ ...base, name: `button#${secret}`, is_segment: false, attributes: { "sentry.op": "ui.interaction.click", "browser.web_vital.inp.value": 80, "browser.web_vital.inp.target": `button#${secret}` } });
  assert.equal(vital.name, "ui.interaction.click");
  assert.deepEqual(vital.attributes, { "sentry.op": "ui.interaction.click", "browser.web_vital.inp.value": 80 });
  assert.equal(JSON.stringify([segment, child, vital]).includes("PRIVATE"), false);
});

test("route scrubbing without a browser origin resolves paths and drops external URLs", () => {
  assert.equal(routeTemplate("/dashboard/members/PRIVATE?email=PRIVATE"), "/dashboard/members/[memberId]");
  assert.equal(routeTemplate("http://other.example/dashboard/members/PRIVATE"), "external_request");
});

test("span scrubber fails closed on opaque origins and on throwing input", (t) => {
  const secret = "PRIVATE-fatima@example.test";
  const base = { trace_id: "a".repeat(32), span_id: "b".repeat(16), parent_span_id: "c".repeat(16), start_timestamp: 1, end_timestamp: 2, status: "error", is_segment: false };
  const priorLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { value: { origin: "null", href: `null/${secret}` }, configurable: true });
  t.after(() => priorLocation ? Object.defineProperty(globalThis, "location", priorLocation) : delete globalThis.location);
  assert.equal(routeTemplate(`/dashboard/members/${secret}`, "null"), "unknown_route");
  assert.equal(routeTemplate("/login?next=PRIVATE", "not a url"), "unknown_route");
  const opaque = scrubSpan({ ...base, name: `GET /${secret}`, attributes: { "sentry.op": "http.client", "http.request.method": "GET", "url.full": `https://x/${secret}` } });
  assert.equal(opaque.name, "GET unknown_route");
  assert.deepEqual(opaque.attributes, { "sentry.op": "http.client", "http.request.method": "GET" });
  const throwing = scrubSpan({ ...base, name: secret, attributes: { "sentry.op": "http.client", "user.email": { get value() { throw new Error(secret); } } } });
  assert.deepEqual(throwing, { ...base, name: "unknown_span", attributes: {} });
  const hostile = new Proxy({}, { get(_, key) { if (key === "trace_id") return "a".repeat(32); throw new Error(secret); } });
  assert.deepEqual(scrubSpan(hostile), { trace_id: "a".repeat(32), span_id: "0".repeat(16), name: "unknown_span", start_timestamp: 0, end_timestamp: 0, status: "ok", is_segment: false, attributes: {} });
  assert.equal(JSON.stringify([opaque, throwing]).includes("PRIVATE"), false);
});

test("free-form span string attributes accept only fixed SDK values", () => {
  const base = { trace_id: "a".repeat(32), span_id: "b".repeat(16), name: "pageload", start_timestamp: 1, end_timestamp: 2, status: "ok", is_segment: false };
  const keys = ["sentry.status.message", "navigation.type", "sentry.previous_trace"];
  for (const name of ["Fatima", "Fatima_Benali", "a".repeat(32), "router.push-x", "constructor"]) {
    const span = scrubSpan({ ...base, attributes: { "sentry.op": "navigation", ...Object.fromEntries(keys.map((key) => [key, name])), constructor: name } });
    assert.deepEqual(span.attributes, { "sentry.op": "navigation" }, name);
  }
  const previousTrace = `${"c".repeat(32)}-${"d".repeat(16)}-1`;
  const kept = scrubSpan({ ...base, attributes: { "sentry.op": "navigation", "navigation.type": "router.push", "sentry.status.message": "deadline_exceeded", "sentry.previous_trace": previousTrace } });
  assert.deepEqual(kept.attributes, { "sentry.op": "navigation", "navigation.type": "router.push", "sentry.status.message": "deadline_exceeded", "sentry.previous_trace": previousTrace });
});

test("Sentry exports only Debug-ID aliases, never runtime paths", () => {
  const secret = "PRIVATE-path-marker";
  const paths = [
    `https://app.example/_next/static/chunks/${secret}.js?token=${secret}`,
    `https://evil.example/_next/static/chunks/${secret}.js`,
    `/home/${secret}/apps/web/.next/server/chunks/${secret}.js`,
    `/home/ubuntu/gymsas/apps/web/src/members/${secret}.ts`,
    `/node_modules/${secret}/index.js`,
    `webpack-internal:///${secret}.js`,
  ];
  const scrubbed = scrubError(syntheticEvent(
    paths.map((filename) => ({ filename, lineno: 12, colno: 8, in_app: true })),
    [
      { type: "sourcemap", code_file: paths[0], debug_id: debugId },
      { type: "sourcemap", code_file: paths[2], debug_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
      { type: "sourcemap", code_file: paths[3], debug_id: "not-a-debug-id" },
      { type: "sourcemap", code_file: "unused.js", debug_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
    ],
  ));
  const frames = scrubbed.exception.values[0].stacktrace.frames;
  assert.deepEqual(frames.map((frame) => frame.filename), [
    `app:///sentry/${debugId}.js`, undefined,
    "app:///sentry/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.js", undefined, undefined, undefined,
  ]);
  assert.ok(frames.every((frame) => frame.lineno === 12 && frame.colno === 8));
  const images = scrubbed.debug_meta.images;
  assert.equal(images.length, 2);
  assert.ok(images.every((image) => frames.some((frame) => frame.filename === image.code_file)));
  assert.equal(JSON.stringify(scrubbed).includes(secret), false);
});

test("Debug-ID alias retains an offline source-map lookup to the original position", async () => {
  const require = createRequire(import.meta.url);
  const { SourceMapGenerator, SourceMapConsumer } = require("next/dist/compiled/source-map");
  const generated = new SourceMapGenerator({ file: "bundle.js" });
  generated.addMapping({ generated: { line: 12, column: 7 }, original: { line: 42, column: 3 }, source: "src/example.ts" });
  const artifact = { ...generated.toJSON(), debug_id: debugId };
  const rawPath = "/home/PRIVATE-account/.next/server/chunks/PRIVATE-member.js";
  const scrubbed = scrubError(syntheticEvent(
    [{ filename: rawPath, lineno: 12, colno: 8 }],
    [{ type: "sourcemap", code_file: rawPath, debug_id: debugId }],
  ));
  const frame = scrubbed.exception.values[0].stacktrace.frames[0];
  const image = scrubbed.debug_meta.images.find((item) => item.code_file === frame.filename);
  assert.equal(image.debug_id, artifact.debug_id);
  const consumer = await new SourceMapConsumer(artifact);
  try {
    assert.deepEqual(consumer.originalPositionFor({ line: frame.lineno, column: frame.colno - 1 }), {
      source: "src/example.ts", line: 42, column: 3, name: null,
    });
  } finally { consumer.destroy?.(); }
});

test("production-equivalent Node init skips OpenTelemetry and exports a redacted request error", async (t) => {
  const priorOtelFetch = process.env.NEXT_OTEL_FETCH_DISABLED;
  const envelopes = [];
  Sentry.init({
    ...serverSentryOptions(),
    enabled: true,
    dsn: "https://abc@o123.ingest.de.sentry.io/123",
    transport: () => ({
      send: async (envelope) => { envelopes.push(envelope); return { statusCode: 200 }; },
      flush: async () => true,
    }),
  });
  t.after(() => Sentry.close(1000));

  assert.equal(process.env.NEXT_OTEL_FETCH_DISABLED, priorOtelFetch);
  assert.equal(Sentry.getClient()?.traceProvider, undefined);

  const secret = "SCOPE-SECRET-MARKER-4d8e";
  const error = new TypeError(secret);
  error.digest = "server-error-digest";
  error.stack = `TypeError: ${secret}\n    at render (/home/ubuntu/.next/server/chunks/${secret}.js:12:8)`;
  Sentry.withScope((scope) => {
    scope.setUser({ id: secret, email: secret });
    scope.setContext("member", { name: secret });
    scope.setTag("organization", secret);
    scope.addBreadcrumb({ message: secret });
    Sentry.captureRequestError(
      error,
      { path: `/members/${secret}`, method: "GET", headers: { cookie: secret } },
      { routerKind: "App Router", routePath: "/members/[id]", routeType: "render" },
    );
  });

  assert.equal(await Sentry.flush(2000), true);
  assert.equal(envelopes.length, 1);
  assert.equal(JSON.stringify(envelopes).includes(secret), false);
  const [, items] = envelopes[0];
  assert.deepEqual(items.map((item) => item[0].type), ["event"]);
  const payload = items[0][1];
  assert.equal(payload.exception.values[0].value, "Application error (details withheld)");
  assert.equal(payload.user, undefined);
  assert.equal(payload.request, undefined);
  const frames = payload.exception.values[0].stacktrace.frames;
  assert.ok(frames.length > 0);
  assert.ok(frames.every((frame) => frame.filename === undefined));
  const frameFilenames = new Set(frames.map((frame) => frame.filename));
  for (const image of payload.debug_meta?.images ?? []) {
    assert.match(image.code_file, /^app:\/\/\/sentry\/[a-f0-9-]{36}\.js$/);
    assert.ok(frameFilenames.has(image.code_file));
  }
});

test("browser transport drops mirrored server errors but retains client failures", async (t) => {
  const envelopes = [];
  Sentry.init({
    ...sentryOptions(), enabled: true,
    dsn: "https://abc@o123.ingest.de.sentry.io/123",
    defaultIntegrations: false,
    beforeSend: scrubBrowserError,
    transport: () => ({
      send: async (envelope) => { envelopes.push(envelope); return { statusCode: 200 }; },
      flush: async () => true,
    }),
  });
  t.after(() => Sentry.close(1000));
  const mirrored = Object.assign(new Error("serialized server copy"), { digest: "server-error-digest" });
  Sentry.captureException(mirrored);
  Sentry.captureException(Object.assign(new TypeError("client failure"), { digest: "" }));
  Sentry.captureException(new RangeError("another client failure"));
  await Sentry.flush(1000);
  const events = envelopes.flatMap(([, items]) => items.filter(([header]) => header.type === "event").map(([, event]) => event));
  assert.deepEqual(events.map((event) => event.exception.values[0].type), ["TypeError", "RangeError"]);
  assert.equal(JSON.stringify(envelopes).includes("server-error-digest"), false);
});

for (const runtime of ["nodejs", "edge"]) {
  test(`${runtime} serialized envelopes carry only allowlisted tags and no spans even with ambient trace sampling`, async () => {
    const secret = "PRIVATE-Fatima-Zahra";
    const appId = "8c1f9f0e-4b5a-4c1e-9f3e-2d7a1b6c0e55";
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--no-warnings", "--experimental-strip-types", ...runtime === "edge" ? ["--conditions=edge-light"] : [],
      new URL("../../../test-support/sentry-server-envelope.mjs", import.meta.url).pathname, secret, appId,
    ], { env: {
      PATH: process.env.PATH, NEXT_PUBLIC_TELEMETRY_ALLOWED: "true", NEXT_PUBLIC_TELEMETRY_ENVIRONMENT: "preproduction",
      NEXT_PUBLIC_TELEMETRY_RELEASE: "a".repeat(40), NEXT_PUBLIC_SENTRY_ENABLED: "true",
      NEXT_PUBLIC_SENTRY_DSN: "https://abc@o123.ingest.de.sentry.io/123", NEXT_PUBLIC_SENTRY_TRACING_ENABLED: "true",
      SENTRY_TRACES_SAMPLE_RATE: "1",
    } });
    const { envelopes, traceProvider, tracing } = JSON.parse(stdout);
    const serialized = JSON.stringify(envelopes);
    for (const planted of [secret, appId, "+212612345678", "PIN-4321", "203.0.113.7", "eyJ.", "sb-auth", "q=", "#token"]) {
      assert.equal(serialized.includes(planted), false, planted);
    }
    assert.equal(traceProvider, false);
    assert.deepEqual(tracing, []);
    assert.deepEqual(envelopes.flatMap(([, items]) => items.map(([header]) => header.type)), ["event"]);
    const event = envelopes[0][1][0][1];
    assert.deepEqual(event.tags, { error_class: "render", route_template: "/dashboard/members/[memberId]", error_boundary: "unhandled" });
    assert.equal(event.user, undefined);
    assert.equal(event.request, undefined);
    assert.equal(event.breadcrumbs, undefined);
    assert.deepEqual(Object.keys(event.contexts ?? {}).filter((key) => key !== "trace"), []);
  });
}

test("dashboard section records serialize only allowlisted fields and a validated request id", async () => {
  const { subscribeWebTimings } = await import("./web-timings.ts");
  subscribeWebTimings();
  const sections = channel("gymtrack.web.dashboard");
  const requestId = "8c1f9f0e-4b5a-4c1e-9f3e-2d7a1b6c0e55";
  const lines = [];
  const write = process.stdout.write;
  process.stdout.write = (chunk) => {
    lines.push(String(chunk));
    return true;
  };
  try {
    sections.publish({
      requestId, section: "summary", outcome: "ok", durationMs: 12.5,
      organizationId: "00000000-0000-4000-8000-000000000001", email: "owner@example.test",
      netAmountMinor: "30000", url: "/dashboard?member=00000000-0000-4000-8000-000000000042",
    });
    sections.publish({ requestId: "owner@example.test", section: "upcoming", outcome: "missing", durationMs: 3 });
    sections.publish({ requestId, section: "members", outcome: "ok", durationMs: 1 });
    sections.publish({ requestId, section: "expired", outcome: "refused", durationMs: 1 });
    sections.publish({ requestId, section: "expired", outcome: "ok", durationMs: Number.POSITIVE_INFINITY });
  } finally {
    process.stdout.write = write;
  }
  assert.deepEqual(lines.map((line) => JSON.parse(line)), [
    { event: "gymtrack.web.dashboard.section", requestId, section: "summary", outcome: "ok", durationMs: 12.5 },
    { event: "gymtrack.web.dashboard.section", section: "upcoming", outcome: "missing", durationMs: 3 },
  ]);
});

test("signing-key fetch records serialize only the issuer origin and counters", async () => {
  const { subscribeWebTimings } = await import("./web-timings.ts");
  subscribeWebTimings();
  const auth = channel("gymtrack.web.auth");
  const lines = [];
  const write = process.stdout.write;
  process.stdout.write = (chunk) => {
    lines.push(String(chunk));
    return true;
  };
  try {
    auth.publish({ issuer: "https://project.supabase.co", shared: false, outcome: "ok", durationMs: 8, pid: 41, token: "eyJ.secret", sub: "user-1" });
    auth.publish({ issuer: "https://project.supabase.co/auth/v1?apikey=secret", shared: true, outcome: "ok", durationMs: 1, pid: 41 });
    auth.publish({ issuer: "https://user:secret@project.supabase.co", shared: true, outcome: "ok", durationMs: 1, pid: 41 });
    auth.publish({ issuer: "https://project.supabase.co", shared: "yes", outcome: "ok", durationMs: 1, pid: 41 });
    auth.publish({ issuer: "https://project.supabase.co", shared: true, outcome: "denied", durationMs: 1, pid: 41 });
  } finally {
    process.stdout.write = write;
  }
  assert.deepEqual(lines.map((line) => JSON.parse(line)), [
    { event: "gymtrack.web.auth.jwks", issuer: "https://project.supabase.co", shared: false, outcome: "ok", durationMs: 8, pid: 41 },
  ]);
});
