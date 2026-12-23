import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const STUBS = {
  "test-stub:next-headers": "export async function cookies() { return { get: () => undefined }; }",
  "test-stub:customer-api": "export function createCustomerApiRequester() { throw new Error('not used'); }",
  "test-stub:session-revision": "export const SESSION_REVISION_COOKIE = 'revision';",
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/headers") return { url: "test-stub:next-headers", shortCircuit: true };
    if (specifier === "@/lib/api/customer-api") return { url: "test-stub:customer-api", shortCircuit: true };
    if (specifier === "@/lib/auth/session-revision") return { url: "test-stub:session-revision", shortCircuit: true };
    if (specifier === "@/lib/format") return nextResolve("../../../lib/format.ts", context);
    if (specifier === "./contracts") return nextResolve("./contracts.ts", context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url in STUBS) return { format: "module", source: STUBS[url], shortCircuit: true };
    return nextLoad(url, context);
  },
});

const { previewExpiration } = await import("./actions.ts");

test("an announcement expiring at 18:00 in Morocco is stored for 18:00, in winter and in summer", async () => {
  assert.equal((await previewExpiration("2099-01-15T18:00"))?.iso, "2099-01-15T18:00:00.000Z");
  assert.equal((await previewExpiration("2099-07-15T18:00"))?.iso, "2099-07-15T18:00:00.000Z");
});

test("an expiry that is not a future Morocco time is refused", async () => {
  assert.equal(await previewExpiration("2026-07-15T18:00"), null);
  assert.equal(await previewExpiration("2099-07-15"), null);
});
