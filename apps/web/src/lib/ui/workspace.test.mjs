import test from "node:test";
import assert from "node:assert/strict";

import { decideStartRoute, toStartRoutingContext } from "../auth/start-routing.ts";
import {
  PLATFORM_ADMIN_CHOICE_TITLE,
  STAFF_CHOICE_TITLE,
  workspaceChoices,
} from "./workspace.ts";

/**
 * The workspace chooser is the one place where two genuinely different kinds of
 * access sit side by side, so it must be explicit about the difference and must
 * not blur it. These checks pin the destinations (unchanged by this work) and the
 * wording that makes them distinguishable.
 */

const ready = (platformAdmin, organizationCount) => ({
  status: "ready",
  platformAdmin,
  organizationCount,
});

test("an account that is both Platform Admin and staff gets two named workspaces", () => {
  const choices = workspaceChoices(ready(true, 2));
  assert.deepEqual(
    choices.map((choice) => choice.id),
    ["admin", "staff"],
  );
  assert.deepEqual(
    choices.map((choice) => choice.title),
    [PLATFORM_ADMIN_CHOICE_TITLE, STAFF_CHOICE_TITLE],
  );
  assert.deepEqual(
    choices.map((choice) => choice.href),
    ["/admin", "/dashboard"],
  );
  assert.equal(choices[0].emphasis, "primary");
  assert.equal(choices[1].emphasis, "secondary");
});

test("the chooser links to the same destinations the router would have chosen", () => {
  const context = toStartRoutingContext({
    ok: true,
    context: {
      user: { id: "user-1", email: "owner@example.com" },
      organizations: [
        { id: "org-1", name: "Atlas Gym", role: "owner", status: "active", sites: [] },
      ],
      platformAdmin: true,
    },
  });
  const choices = workspaceChoices(context);
  const destinations = new Set(choices.map((choice) => choice.href));

  // `decideStartRoute` still routes to the chooser; the chooser offers exactly the
  // two workspaces that route would otherwise have picked between.
  assert.equal(decideStartRoute({ context, hasPendingInvitation: false }), "chooser");
  assert.equal(destinations.size, 2);
  assert.ok(destinations.has("/admin"));
  assert.ok(destinations.has("/dashboard"));
});

test("a single capability offers a single workspace", () => {
  assert.deepEqual(
    workspaceChoices(ready(false, 4)).map((choice) => choice.id),
    ["staff"],
  );
  assert.equal(workspaceChoices(ready(false, 4))[0].emphasis, "primary");
  assert.deepEqual(
    workspaceChoices(ready(true, 0)).map((choice) => choice.id),
    ["admin"],
  );
});

test("an unresolved context offers no workspace at all", () => {
  for (const context of [
    { status: "unauthenticated" },
    { status: "forbidden" },
    { status: "unavailable" },
  ]) {
    assert.deepEqual(workspaceChoices(context), [], context.status);
  }
  assert.deepEqual(workspaceChoices(ready(false, 0)), []);
});
