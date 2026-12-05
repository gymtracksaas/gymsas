import test from "node:test";
import assert from "node:assert/strict";
import {
  SERVICE_PROBLEM_STATUS,
  linkAction,
  serviceProblemState,
  staffRoleLabel,
  staffRoleScope,
  staffRoleStatus,
} from "./presentation.ts";

test("a custom role shows its own label and is never called Manager", () => {
  // With the Owner-defined name.
  assert.equal(staffRoleLabel("custom", "Front desk"), "Front desk");
  // Without it, a truthful generic label — never "Manager".
  assert.equal(staffRoleLabel("custom"), "Custom role");
  assert.notEqual(staffRoleLabel("custom"), "Manager");
  assert.match(staffRoleScope("custom"), /permissions an Owner granted/i);
  assert.equal(staffRoleScope("custom").includes("Manager"), false);
  const status = staffRoleStatus("custom", "Front desk");
  assert.equal(status.label, "Front desk");
  assert.equal(status.tone, "neutral");
});

test("an outage is retryable, caution-toned, and never reads as an access decision", () => {
  const state = serviceProblemState("dashboard", "Dashboard is temporarily unavailable");

  assert.equal(state.status, SERVICE_PROBLEM_STATUS);
  assert.equal(state.tone, "caution");
  assert.equal(state.title, "Dashboard is temporarily unavailable");
  assert.match(state.description, /try again/i);
  // The headline is owned by the page: the shared state never rewrites it.
  assert.equal(state.actions[0].label, "Try again");
  assert.equal(state.actions[0].emphasis, "primary");

  const serialized = JSON.stringify(state);
  for (const forbidden of ["no access", "no workspace", "not authorized", "forbidden"]) {
    assert.equal(
      serialized.toLowerCase().includes(forbidden),
      false,
      `an outage must not say "${forbidden}"`,
    );
  }
});

test("each service-problem subject retries the screen it is shown on", () => {
  const expected = {
    dashboard: "/dashboard",
    organizations: "/select-organization",
    sites: "/start",
    access: "/start",
    workspaces: "/start",
  };
  for (const [subject, href] of Object.entries(expected)) {
    const state = serviceProblemState(subject, "Temporarily unavailable");
    assert.equal(state.actions[0].href, href, subject);
    assert.equal(state.actions[1].href, "/", subject);
  }
});

test("sign-out is never expressed as a link, only as a POST-only control", () => {
  // `/logout` changes state, so it is offered through the card's `logout` slot
  // and never as an `href` action.
  for (const subject of ["dashboard", "organizations", "sites", "access", "workspaces"]) {
    const state = serviceProblemState(subject, "Temporarily unavailable");
    assert.equal(
      state.actions.some((action) => action.href === "/logout"),
      false,
      `${subject} must not offer sign-out as a link`,
    );
  }
  assert.deepEqual(linkAction("/login", "Sign in"), {
    href: "/login",
    label: "Sign in",
    emphasis: "secondary",
  });
});
