import test from "node:test";
import assert from "node:assert/strict";

import {
  APP_EYEBROW,
  SERVICE_PROBLEM_STATUS,
  formatCount,
  linkAction,
  organizationLifecycle,
  serviceProblemState,
  staffRoleLabel,
  staffRoleScope,
  staffRoleStatus,
} from "./presentation.ts";

/**
 * The shared presentation vocabulary every non-admin screen renders from. These
 * checks are the product-language contract: the same status must be called the
 * same thing everywhere, and a service problem must never borrow the vocabulary
 * of an access decision.
 */

test("every screen shares one product eyebrow", () => {
  assert.equal(APP_EYEBROW, "Gymtrack Space");
});

test("staff roles are named the same way everywhere, and never widened", () => {
  assert.equal(staffRoleLabel("owner"), "Owner");
  assert.equal(staffRoleLabel("manager"), "Manager");

  // The scope sentences must state the observed split: an owner acts across the
  // organization, a manager only in assigned sites.
  assert.match(staffRoleScope("owner"), /every site/i);
  assert.match(staffRoleScope("manager"), /only in the sites assigned to you/i);
  assert.equal(staffRoleScope("owner").includes("every permission"), false);
  assert.equal(staffRoleScope("manager").includes("every site"), false);
});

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

test("a role status is carried by its label, with the tone only choosing a palette", () => {
  assert.deepEqual(staffRoleStatus("owner"), {
    tone: "info",
    label: "Owner",
    description: staffRoleScope("owner"),
  });
  assert.deepEqual(staffRoleStatus("manager"), {
    tone: "neutral",
    label: "Manager",
    description: staffRoleScope("manager"),
  });
  // No role status may be rendered in the palette reserved for problems.
  for (const role of ["owner", "manager"]) {
    assert.notEqual(staffRoleStatus(role).tone, "critical");
    assert.notEqual(staffRoleStatus(role).tone, "caution");
  }
});

test("an organization lifecycle reads identically wherever it appears", () => {
  const labels = ["provisioning", "active", "suspended"].map((status) =>
    organizationLifecycle(status),
  );
  assert.deepEqual(
    labels.map((entry) => entry.label),
    ["Provisioning", "Active", "Suspended"],
  );
  // Distinct labels, distinct palettes: status is never colour alone.
  assert.equal(new Set(labels.map((entry) => entry.tone)).size, 3);
  for (const entry of labels) {
    assert.ok(entry.description.length > 0, `${entry.label} needs an explanation`);
  }
  assert.match(organizationLifecycle("provisioning").description, /site and exactly one active Owner/i);
});

test("counts are pluralised once, in one place", () => {
  assert.equal(formatCount(0, "site"), "0 sites");
  assert.equal(formatCount(1, "site"), "1 site");
  assert.equal(formatCount(2, "site"), "2 sites");
  assert.equal(formatCount(1, "active site"), "1 active site");
  assert.equal(formatCount(3, "active site"), "3 active sites");
  assert.equal(formatCount(2, "person", "people"), "2 people");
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