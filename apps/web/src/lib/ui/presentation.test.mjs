import test from "node:test";
import assert from "node:assert/strict";
import {
  SERVICE_PROBLEM_STATUS,
  formatCount,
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
  assert.equal(staffRoleLabel("custom"), "Rôle personnalisé");
  assert.notEqual(staffRoleLabel("custom"), "Manager");
  assert.match(staffRoleScope("custom"), /droits que le propriétaire a donnés/i);
  assert.equal(staffRoleScope("custom").includes("Manager"), false);
  const status = staffRoleStatus("custom", "Front desk");
  assert.equal(status.label, "Front desk");
  assert.equal(status.tone, "neutral");
});

test("an outage is retryable, caution-toned, and never reads as an access decision", () => {
  const state = serviceProblemState("dashboard", "Tableau de bord temporairement indisponible");

  assert.equal(state.status, SERVICE_PROBLEM_STATUS);
  assert.equal(state.tone, "caution");
  assert.equal(state.title, "Tableau de bord temporairement indisponible");
  assert.match(state.description, /réessayez/i);
  // The headline is owned by the page: the shared state never rewrites it.
  assert.equal(state.actions[0].label, "Réessayer");
  assert.equal(state.actions[0].emphasis, "primary");

  const serialized = JSON.stringify(state);
  for (const forbidden of ["pas accès", "aucun accès", "non autorisé", "refusé"]) {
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
  assert.deepEqual(linkAction("/login", "Se connecter"), {
    href: "/login",
    label: "Se connecter",
    emphasis: "secondary",
  });
});

test("a count is singular for 0 and 1, as French writes it", () => {
  assert.deepEqual([0, 1, 2].map((count) => formatCount(count, "site")), ["0 site", "1 site", "2 sites"]);
});
