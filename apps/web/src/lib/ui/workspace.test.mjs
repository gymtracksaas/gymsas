import test from "node:test";
import assert from "node:assert/strict";

import { decideStartRoute, toStartRoutingContext } from "../auth/start-routing.ts";
import {
  PLATFORM_ADMIN_CHOICE_TITLE,
  STAFF_CHOICE_TITLE,
  chooserIntro,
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

test("the two workspaces explain what is actually different about them", () => {
  const [admin, staff] = workspaceChoices(ready(true, 3));
  assert.match(admin.description, /organizations/i);
  assert.match(admin.description, /invitation/i);
  assert.match(staff.description, /organization/i);
  assert.match(staff.description, /owner or a manager/i);
  assert.match(staff.description, /3 organizations/);

  // Distinct descriptions: one paragraph could not describe both.
  assert.notEqual(admin.description, staff.description);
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

test("the chooser intro explains why there is a choice, and nothing more", () => {
  const both = chooserIntro(ready(true, 2));
  assert.match(both, /platform administration access and staff access/i);
  assert.match(both, /separate workspaces/i);

  const adminOnly = chooserIntro(ready(true, 0));
  assert.match(adminOnly, /not staff in any organization/i);
  assert.match(chooserIntro(ready(false, 3)), /opening your workspace/i);
});

test("the chooser confers nothing: it offers two links and two links only", () => {
  const choices = workspaceChoices(ready(true, 5));
  const allowed = new Set(["/admin", "/dashboard"]);
  for (const choice of choices) {
    assert.ok(allowed.has(choice.href), `${choice.href} is not a workspace destination`);
    // A descriptive label, not "here" or "click".
    assert.ok(choice.title.length > 5);
    assert.notEqual(choice.title.toLowerCase(), "click here");
  }
});