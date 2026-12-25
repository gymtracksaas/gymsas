import assert from "node:assert/strict";
import test from "node:test";
import module from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const source = new URL("../../../", import.meta.url);

const hooks = module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = fileURLToPath(new URL(specifier.slice(2), source));
      for (const ext of [".ts", ".tsx", ".mjs", ".js"]) {
        if (existsSync(base + ext)) return nextResolve(pathToFileURL(base + ext).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
let handlePhotoRoute;
try {
  ({ handlePhotoRoute } = await import("./photo-route.ts"));
} finally {
  hooks.deregister();
}

test("photo route rejects an invalid member or organization before API dispatch", async () => {
  const response = await handlePhotoRoute(new Request("http://localhost/api/profile-photos/members/bad"), "members", "bad");
  assert.equal(response.status, 400);
});

test("photo route rejects unsupported and oversized uploads", async () => {
  const uuid = "00000000-0000-4000-8000-000000000001";
  const url = `http://localhost/api/profile-photos/members/${uuid}?organization=${uuid}`;
  const unsupported = await handlePhotoRoute(new Request(url, { method: "PUT", body: "bad", headers: { "Content-Type": "image/svg+xml" } }), "members", uuid);
  assert.equal(unsupported.status, 400);
  const oversized = await handlePhotoRoute(new Request(url, { method: "PUT", body: new Uint8Array(1_048_577), headers: { "Content-Type": "image/png" } }), "members", uuid);
  assert.equal(oversized.status, 413);
});

const VERSION = "11111111-1111-4111-8111-111111111111";
const ORGANIZATION = "00000000-0000-4000-8000-000000000001";
const relayHooks = module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier !== "@/lib/api/server-api") return nextResolve(specifier, context);
    return { url: "data:text/javascript,export const tryRequestGymtrackPhoto = (...input) => globalThis.photoRelay(...input);", shortCircuit: true };
  },
});
let relayPhoto;
try {
  ({ handlePhotoRoute: relayPhoto } = await import("./photo-route.ts?relay"));
} finally {
  relayHooks.deregister();
}

async function relay(response, init = {}) {
  let sent;
  globalThis.photoRelay = async (path, options) => {
    sent = { path, ...options };
    return response.ok || response.status === 304
      ? { ok: true, status: response.status, data: response }
      : { ok: false, error: { status: response.status } };
  };
  try {
    const request = new Request(`http://localhost/api/profile-photos/members/${ORGANIZATION}?organization=${ORGANIZATION}&v=${VERSION}`, init);
    return { result: await relayPhoto(request, "members", ORGANIZATION), sent };
  } finally {
    delete globalThis.photoRelay;
  }
}

const image = (headers = {}) => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/webp", etag: `"${VERSION}"`, ...headers } });

test("photo route relays a private photo that must be revalidated", async () => {
  const { result, sent } = await relay(image());
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "private, no-cache");
  assert.equal(result.headers.get("etag"), `"${VERSION}"`);
  assert.equal(result.headers.get("x-content-type-options"), "nosniff");
  assert.equal(sent.ifNoneMatch, undefined);
});

test("photo route lets the API decide every revalidation", async () => {
  const init = { headers: { "If-None-Match": `W/"${VERSION}"` } };
  const unchanged = await relay(new Response(null, { status: 304, headers: { etag: `"${VERSION}"` } }), init);
  assert.equal(unchanged.sent.ifNoneMatch, `"${VERSION}"`);
  assert.equal(unchanged.result.status, 304);
  assert.equal(unchanged.result.headers.get("cache-control"), "private, no-cache");
  const denied = await relay(new Response(null, { status: 403 }), init);
  assert.equal(denied.result.status, 403);
  assert.equal(denied.result.headers.get("cache-control"), "private, no-store");
  const malformed = await relay(image(), { headers: { "If-None-Match": "*" } });
  assert.equal(malformed.sent.ifNoneMatch, undefined);
});

test("photo route refuses an unexpected API photo and returns the saved version", async () => {
  assert.equal((await relay(image({ "content-type": "text/html" }))).result.status, 502);
  assert.equal((await relay(image({ etag: "" }))).result.status, 502);
  const upload = { method: "PUT", body: "photo", headers: { "Content-Type": "image/jpeg" } };
  const saved = await relay(Response.json({ photoVersion: VERSION }), upload);
  assert.deepEqual(await saved.result.json(), { photoVersion: VERSION });
  assert.equal((await relay(Response.json({}), upload)).result.status, 502);
});
