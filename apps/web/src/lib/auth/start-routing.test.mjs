import test from "node:test";
import assert from "node:assert/strict";

import { decideStartRoute, directLoginCanonicalHref, directLoginRedirect, staffWorkspacePath, toStartRoutingContext } from "./start-routing.ts";

const ready = (platformAdmin, organizationCount) => ({
  status: "ready",
  platformAdmin,
  organizationCount,
});

test("a pending invitation outranks every workspace decision", () => {
  const contexts = [
    ready(false, 0),
    ready(false, 3),
    ready(true, 0),
    ready(true, 2),
    { status: "unauthenticated" },
    { status: "forbidden" },
    { status: "unavailable" },
  ];
  for (const context of contexts) {
    assert.equal(
      decideStartRoute({ context, hasPendingInvitation: true }),
      "invite",
      JSON.stringify(context),
    );
  }
});

test("Platform Admin with no organizations routes to /admin", () => {
  assert.equal(decideStartRoute({ context: ready(true, 0), hasPendingInvitation: false }), "admin");
});

test("a staff-only account with organizations routes to /dashboard", () => {
  assert.equal(decideStartRoute({ context: ready(false, 1), hasPendingInvitation: false }), "dashboard");
  assert.equal(decideStartRoute({ context: ready(false, 7), hasPendingInvitation: false }), "dashboard");
});

test("a Platform Admin who is also staff gets an explicit workspace chooser", () => {
  assert.equal(decideStartRoute({ context: ready(true, 1), hasPendingInvitation: false }), "chooser");
  assert.equal(decideStartRoute({ context: ready(true, 5), hasPendingInvitation: false }), "chooser");
});

test("an account with neither capability routes to /no-access", () => {
  assert.equal(decideStartRoute({ context: ready(false, 0), hasPendingInvitation: false }), "no-access");
});

test("unauthenticated routes to /login", () => {
  assert.equal(
    decideStartRoute({ context: { status: "unauthenticated" }, hasPendingInvitation: false }),
    "login",
  );
});

test("an unavailable API renders an unavailable state and is never converted into no-access", () => {
  const decision = decideStartRoute({ context: { status: "unavailable" }, hasPendingInvitation: false });
  assert.equal(decision, "unavailable");
  assert.notEqual(decision, "no-access");
  assert.notEqual(decision, "dashboard");
  assert.notEqual(decision, "login");
});

test("a forbidden API renders a forbidden state and is never converted into no-access", () => {
  const decision = decideStartRoute({ context: { status: "forbidden" }, hasPendingInvitation: false });
  assert.equal(decision, "forbidden");
  assert.notEqual(decision, "no-access");
  assert.notEqual(decision, "unavailable");
});

test("every MeContext outcome maps to a routing status without leaking context data", () => {
  assert.deepEqual(toStartRoutingContext({ ok: false, reason: "unauthenticated" }), {
    status: "unauthenticated",
  });
  assert.deepEqual(toStartRoutingContext({ ok: false, reason: "forbidden" }), { status: "forbidden" });
  assert.deepEqual(toStartRoutingContext({ ok: false, reason: "unavailable" }), { status: "unavailable" });

  const context = {
    user: { id: "user-1", email: "owner@example.com" },
    organizations: [
      { id: "org-1", name: "Atlas Gym", role: "owner", status: "active", sites: [] },
      { id: "org-2", name: "Rif Gym", role: "manager", status: "provisioning", sites: [] },
    ],
    platformAdmin: true,
  };
  assert.deepEqual(toStartRoutingContext({ ok: true, context }), {
    status: "ready",
    platformAdmin: true,
    organizationCount: 2,
  });
});

test("a coded denial keeps the start projection free of API details", () => {
  const context = toStartRoutingContext({
    ok: false,
    reason: "forbidden",
    code: "ORGANIZATION_SETUP_REQUIRED",
  });
  assert.deepEqual(context, { status: "forbidden" });
  assert.equal(decideStartRoute({ context, hasPendingInvitation: false }), "forbidden");
  assert.equal(decideStartRoute({ context, hasPendingInvitation: true }), "invite");
});

test("the client-side projection carries only a boolean and a count", () => {
  const context = {
    user: { id: "user-1", email: "owner@example.com" },
    organizations: [
      { id: "org-1", name: "Secret Gym Name", role: "owner", status: "active", sites: [] },
    ],
    platformAdmin: false,
  };
  const projected = toStartRoutingContext({ ok: true, context });
  const serialized = JSON.stringify(projected);
  assert.equal(serialized.includes("Secret Gym Name"), false, "organization names must not reach client props");
  assert.equal(serialized.includes("org-1"), false, "organization ids must not reach client props");
  assert.equal(serialized.includes("owner@example.com"), false, "emails must not reach client props");
  assert.equal(serialized.includes("owner"), false);
  assert.deepEqual(Object.keys(projected).sort(), ["organizationCount", "platformAdmin", "status"]);
});

test("a zero-organization valid context is the only thing that produces no-access", () => {
  const zeroOrgs = {
    user: { id: "user-1", email: "owner@example.com" },
    organizations: [],
    platformAdmin: false,
  };
  assert.equal(
    decideStartRoute({
      context: toStartRoutingContext({ ok: true, context: zeroOrgs }),
      hasPendingInvitation: false,
    }),
    "no-access",
  );
});

test("direct login goes straight to its workspace without a dashboard bounce", () => {
  assert.equal(directLoginRedirect(ready(false, 1)), null, "one organization renders the dashboard in place");
  assert.equal(directLoginRedirect(ready(false, 3)), "/select-organization", "several organizations open the chooser directly");
  assert.equal(directLoginRedirect(ready(false, 0)), "/no-access");
  assert.equal(directLoginRedirect(ready(true, 0)), "/admin");
  assert.equal(directLoginRedirect(ready(true, 2)), "/start", "an admin with staff access still chooses a workspace");
  for (const status of ["unauthenticated", "forbidden", "unavailable"]) {
    assert.equal(directLoginRedirect({ status }), "/start", `${status} keeps the canonical decision route`);
  }
});

test("the start router skips the dashboard when a staff choice is already required", () => {
  assert.equal(staffWorkspacePath(ready(false, 1)), "/dashboard");
  assert.equal(staffWorkspacePath(ready(false, 2)), "/select-organization");
  assert.equal(staffWorkspacePath({ status: "unavailable" }), "/dashboard");
});

test("direct login canonicalizes only its own entry address to the verified organization", () => {
  const organization = "11111111-1111-4111-8111-111111111111";
  const at = (href) => new URL(href, "https://gymtrack.test");
  assert.equal(directLoginCanonicalHref(at("/dashboard?entry=login"), organization), `/dashboard?organization=${organization}`);
  assert.equal(directLoginCanonicalHref(at("/dashboard?entry=login&view=all#top"), organization), `/dashboard?view=all&organization=${organization}#top`);
  assert.equal(directLoginCanonicalHref(at("/dashboard"), organization), null, "an address already moved on is left alone");
  assert.equal(directLoginCanonicalHref(at("/dashboard/members?entry=login"), organization), null);
  assert.equal(directLoginCanonicalHref(at("/dashboard?entry=login&entry=login"), organization), null);
  assert.equal(directLoginCanonicalHref(at(`/dashboard?entry=login&organization=${organization}`), organization), null, "an explicit selection is never rewritten");
});
