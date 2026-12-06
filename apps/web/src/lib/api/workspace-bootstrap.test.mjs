import assert from "node:assert/strict";
import test from "node:test";

import {
  isSessionInvalidated,
  resolveWorkspaceBootstrap,
  SESSION_INVALIDATED_REAUTH_PATH,
} from "./workspace-bootstrap.ts";

const context = (organizations) => ({ user: { id: "user-1" }, platformAdmin: false, organizations });

test("ready and terminal context outcomes avoid the onboarding request", async () => {
  const active = context([{ role: "owner", status: "active" }]);
  for (const [result, expected] of [
    [{ ok: true, context: active }, { kind: "ready", context: active }],
    [{ ok: false, reason: "forbidden" }, { kind: "denied" }],
    [{ ok: false, reason: "unavailable" }, { kind: "unavailable" }],
    [{ ok: false, reason: "unauthenticated" }, { kind: "unauthenticated" }],
    [{ ok: false, reason: "unauthenticated", reauthenticate: true }, { kind: "session_invalidated" }],
    [{ ok: false, reason: "unauthenticated", code: "SESSION_INVALIDATED" }, { kind: "session_invalidated" }],
  ]) {
    assert.deepEqual(await resolveWorkspaceBootstrap(async () => result, async () => {
      assert.fail("unexpected onboarding request");
    }), expected);
  }
});

test("credential states stay gated and a completed provisioning owner is sent to first-site setup", async () => {
  for (const [credentialState, code] of [
    ["change_required", "PASSWORD_CHANGE_REQUIRED"],
    ["expired", "PASSWORD_CHANGE_EXPIRED"],
    ["revoked", "CREDENTIAL_REVOKED"],
    ["superseded", "PASSWORD_CHANGE_REQUIRED"],
  ]) {
    const status = { credentialState, nextStep: "await_admin_reissue" };
    assert.deepEqual(await resolveWorkspaceBootstrap(
      async () => ({ ok: false, reason: "forbidden", code }),
      async () => ({ kind: "loaded", status }),
    ), { kind: "credential_required", status });
  }

  assert.deepEqual(await resolveWorkspaceBootstrap(
    async () => ({ ok: true, context: context([{ role: "owner", status: "provisioning" }]) }),
    async () => ({ kind: "loaded", status: { credentialState: "completed", nextStep: "create_first_site" } }),
  ), { kind: "first_site_required" });
});

test("an expired session during the onboarding lookup requires a fresh sign-in", async () => {
  assert.deepEqual(await resolveWorkspaceBootstrap(
    async () => ({ ok: false, reason: "forbidden", code: "PASSWORD_CHANGE_REQUIRED" }),
    async () => ({ kind: "unauthenticated" }),
  ), { kind: "session_invalidated" });
});

test("start distinguishes a context outage from an unknown or gated credential", async () => {
  const contextUnavailable = async () => ({ ok: false, reason: "unavailable" });
  const clearStatus = { credentialState: "none", nextStep: "workspace" };
  const gatedStatus = { credentialState: "revoked", nextStep: "await_admin_reissue" };
  for (const [onboarding, expected] of [
    [{ kind: "loaded", status: clearStatus }, { kind: "unavailable", onboardingVerified: true }],
    [{ kind: "loaded", status: gatedStatus }, { kind: "credential_required", status: gatedStatus }],
    [{ kind: "unavailable" }, { kind: "unavailable" }],
  ]) {
    assert.deepEqual(await resolveWorkspaceBootstrap(contextUnavailable, async () => onboarding, true), expected);
  }
});

test("only an invalidated session takes the reauthentication path; a missing session does not", () => {
  assert.equal(isSessionInvalidated({ kind: "session_invalidated" }), true);
  assert.equal(SESSION_INVALIDATED_REAUTH_PATH, "/login?reauth=1");
  assert.equal(isSessionInvalidated({ kind: "unauthenticated" }), false);
});
