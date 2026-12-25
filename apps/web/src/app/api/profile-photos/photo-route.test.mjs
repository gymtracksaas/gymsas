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
