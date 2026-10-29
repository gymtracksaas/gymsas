import test from "node:test";
import assert from "node:assert/strict";
import { getFirstSite, normalizeFirstSite, submitFirstSite } from "./first-site.ts";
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

for (const code of ["FIRST_SITE_NOT_ELIGIBLE", "UNKNOWN_CODE", undefined]) {
  test(`eligibility denial ${code} offers no credential redirect loop`, async () => {
    const result = await getFirstSite(async () => ({
      ok: false,
      error: new GymtrackApiError("unavailable", "Request failed", { status: 403, code }),
    }));
    assert.deepEqual(result, { kind: "denied", credentialReview: false });
  });
}
for (const code of ["PASSWORD_CHANGE_REQUIRED", "PASSWORD_CHANGE_EXPIRED", "CREDENTIAL_REVOKED"]) {
  test(`${code} permits review of credential onboarding`, async () => {
    const result = await getFirstSite(async () => ({
      ok: false,
      error: new GymtrackApiError("unavailable", "Request failed", { status: 403, code }),
    }));
    assert.deepEqual(result, { kind: "denied", credentialReview: true });
  });
}
test("first-site status keeps authentication and outages distinct", async () => {
  for (const [status, kind] of [[401, "unauthenticated"], [503, "unavailable"]]) {
    assert.deepEqual(await getFirstSite(async () => ({
      ok: false,
      error: new GymtrackApiError("unavailable", "Request failed", { status }),
    })), { kind });
  }
});
