import test from "node:test";
import assert from "node:assert/strict";
import { normalizeFirstSite, submitFirstSite } from "./first-site.ts";
import { GymtrackApiError } from "./server-api.ts";

test("first-site mutation sends only approved fields and accepts a completed result", async () => {
  let sent;
  const outcome = await submitFirstSite("Atlas", "", async (path, init) => {
    sent = { path, ...init };
    return {
      state: "completed",
      siteId: "00000000-0000-4000-8000-000000000080",
    };
  });
  assert.equal(outcome, "completed");
  assert.deepEqual(sent, {
    path: "/owner/onboarding/first-site",
    method: "POST",
    body: { name: "Atlas" },
  });
});
test("validation and unknown write results preserve truthful retry states", async () => {
  assert.equal(await submitFirstSite("", "Africa/Casablanca"), "invalid");
  assert.equal(
    await submitFirstSite("Atlas", "Europe/Paris", async () => {
      throw new Error("network");
    }),
    "uncertain",
  );
  assert.equal(
    await submitFirstSite("Atlas", "Europe/Paris", async () => undefined),
    "uncertain",
  );
});
for (const [status, expected] of [
  [400, "invalid"],
  [401, "denied"],
  [403, "denied"],
  [409, "blocked"],
]) {
  test(`first-site HTTP ${status} becomes ${expected}`, async () => {
    assert.equal(
      await submitFirstSite("Atlas", "Africa/Casablanca", async () => {
        throw new GymtrackApiError("unavailable", "Request failed", { status });
      }),
      expected,
    );
  });
}
test("status parser exposes remaining checks and rejects malformed success", () => {
  assert.deepEqual(
    normalizeFirstSite({ state: "ready", timezone: "Africa/Casablanca" }),
    { state: "ready", timezone: "Africa/Casablanca" },
  );
  assert.deepEqual(normalizeFirstSite({ state: "blocked", reason: "hold" }), {
    state: "blocked",
    reason: "hold",
  });
  assert.equal(normalizeFirstSite({ state: "completed" }), null);
});
