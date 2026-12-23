import test from "node:test";
import assert from "node:assert/strict";
import { submitPasswordChange, normalizeStatus } from "./credential-onboarding.ts";
import { GymtrackApiError } from "./server-api.ts";

test("owned password updates offer reconciliation instead of another password write", () => {
  assert.deepEqual(normalizeStatus({ credentialState: "change_required", canChangePassword: false, nextStep: "reconcile_password_change", expiresAt: null }), {
    credentialState: "change_required", canChangePassword: false, nextStep: "reconcile_password_change", expiresAt: null,
  });
});
test("resume sends an empty body and only accepts confirmed completion", async () => {
  let request;
  assert.deepEqual(await submitPasswordChange("resume", undefined, async (path, options) => {
    request = { path, ...options }; return { changed: true };
  }), { kind: "changed" });
  assert.deepEqual(request, { path: "/v1/me/password-change/resume", method: "POST", body: {} });
  assert.equal((await submitPasswordChange("resume", undefined, async () => ({}))).kind, "unavailable");
});
test("normal change sends the password once and local policy failures never dispatch", async () => {
  let calls = 0;
  const send = async (path, options) => {
    calls++;
    assert.equal(path, "/v1/me/password-change");
    assert.deepEqual(options, { method: "POST", body: { newPassword: "Synthetic-Pass-48!" } });
    return { changed: true };
  };
  assert.deepEqual(await submitPasswordChange("change", "Synthetic-Pass-48!", send), { kind: "changed" });
  assert.deepEqual(await submitPasswordChange("change", "short", send), { kind: "rejected", code: "PASSWORD_POLICY_REJECTED", status: 400 });
  assert.equal(calls, 1);
});
test("preserves only allowlisted diagnostics and never upstream messages", async () => {
  const result = await submitPasswordChange("change", "Synthetic-Pass-48!", async () => {
    throw new GymtrackApiError("unavailable", "provider-secret-body", { status: 503, code: "CREDENTIAL_RECONCILIATION_REQUIRED" });
  });
  assert.deepEqual(result, { kind: "reconciliation_required", code: "CREDENTIAL_RECONCILIATION_REQUIRED", status: 503 });
  const other = await submitPasswordChange("resume", undefined, async () => {
    throw new GymtrackApiError("unavailable", "provider-secret-body", { status: 500, code: "ARBITRARY_SECRET" });
  });
  assert.deepEqual(other, { kind: "unavailable", code: null, status: 500 });
  assert.ok(!JSON.stringify([result, other]).includes("secret"));
});
for (const [status, code, kind] of [
  [409, "PASSWORD_CHANGE_EXPIRED", "expired"],
  [400, "PASSWORD_CHANGE_REJECTED", "rejected"],
  [401, "SESSION_INVALIDATED", "sign_in"],
  [409, "CREDENTIAL_SUPERSEDED", "blocked"],
]) test(`${code} has an actionable outcome`, async () => {
  assert.deepEqual(await submitPasswordChange("resume", undefined, async () => {
    throw new GymtrackApiError("unavailable", "upstream", { status, code });
  }), { kind, status, code });
});

test("propagates a valid sessionValidAfter cutoff and omits missing or malformed values", async () => {
  assert.deepEqual(
    await submitPasswordChange("change", "Synthetic-Pass-48!", async () => ({
      changed: true,
      sessionValidAfter: 1798000000,
    })),
    { kind: "changed", sessionValidAfter: 1798000000 },
  );
  assert.deepEqual(
    await submitPasswordChange("change", "Synthetic-Pass-48!", async () => ({ changed: true })),
    { kind: "changed" },
  );
  for (const invalid of [null, "1798000000", 0, -5, 1798000000.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(
      await submitPasswordChange("change", "Synthetic-Pass-48!", async () => ({
        changed: true,
        sessionValidAfter: invalid,
      })),
      { kind: "changed" },
    );
  }
});
