import test from "node:test";
import assert from "node:assert/strict";
import * as Sentry from "@sentry/nextjs";
import { createRequire } from "node:module";
import { scrubError, scrubBrowserError, sentryOptions } from "./sentry-options.ts";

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
    ...sentryOptions(),
    enabled: true,
    dsn: "https://abc@o123.ingest.de.sentry.io/123",
    defaultIntegrations: false,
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
