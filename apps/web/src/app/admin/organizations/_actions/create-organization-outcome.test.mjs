import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  CREATE_ORGANIZATION_CONFLICT_MESSAGE,
  describeCreateOrganizationFailure,
} from "./create-organization-outcome.ts";

/**
 * Create-organization failure classification.
 *
 * The shared Admin mapping (`adminApiErrorMessage`) already turns a failed call
 * into a safe sentence, so the only decision left here is *which kind of failure
 * it is* — and the single case where the create screen needs its own copy.
 *
 * The assertions that matter most are the negative ones: backend prose must
 * never survive into an Admin-facing message, and a 409 must be actionable.
 */

/** Backend sentences that must never reach the browser. */
const BACKEND_PROSE = [
  "Organization slug already exists",
  "relation \"organizations_slug_key\" already exists",
  "duplicate key value violates unique constraint",
  "Invalid slug",
];

const SAFE_MESSAGES = {
  invalid: "The request could not be completed. Try again.",
  session: "Your session has expired. Sign in again to continue.",
  forbidden: "Your Platform Admin access is no longer active.",
  unavailable: "Gymtrack is temporarily unavailable. Try again shortly.",
};

test("a duplicate slug is a conflict with an actionable, safe message", () => {
  const outcome = describeCreateOrganizationFailure({
    status: 409,
    safeMessage: "That change conflicts with the organization's current setup.",
  });

  assert.equal(outcome.kind, "conflict");
  assert.equal(outcome.message, CREATE_ORGANIZATION_CONFLICT_MESSAGE);
  assert.match(outcome.message, /already uses this slug/);
  assert.match(outcome.message, /Choose a different slug/);
});

test("a conflict message never leaks the backend's own wording", () => {
  for (const prose of BACKEND_PROSE) {
    const outcome = describeCreateOrganizationFailure({
      status: 409,
      safeMessage: prose,
    });
    assert.equal(outcome.message.includes(prose), false, prose);
    assert.equal(/unique|constraint|duplicate|23505/i.test(outcome.message), false, prose);
    assert.equal(outcome.message, CREATE_ORGANIZATION_CONFLICT_MESSAGE);
  }
});

test("the shared lifecycle-conflict copy is not reused on the create screen", () => {
  // `adminApiErrorMessage` maps 409 to activation-precondition copy, which would
  // be misleading when the real problem is a taken slug.
  const sharedLifecycleCopy =
    "That change conflicts with the organization's current setup. Review the readiness requirements and try again.";
  const outcome = describeCreateOrganizationFailure({
    status: 409,
    safeMessage: sharedLifecycleCopy,
  });

  assert.equal(outcome.message.includes("readiness"), false);
  assert.equal(outcome.message, CREATE_ORGANIZATION_CONFLICT_MESSAGE);
});

test("a rejected value keeps the shared safe message and is marked recoverable", () => {
  const outcome = describeCreateOrganizationFailure({
    status: 400,
    safeMessage: SAFE_MESSAGES.invalid,
  });

  assert.equal(outcome.kind, "invalid");
  assert.equal(outcome.message, SAFE_MESSAGES.invalid);
});

test("an expired session is distinguished from a rejected value", () => {
  const outcome = describeCreateOrganizationFailure({
    status: 401,
    safeMessage: SAFE_MESSAGES.session,
  });

  assert.equal(outcome.kind, "unauthenticated");
  assert.equal(outcome.message, SAFE_MESSAGES.session);
});

test("a server error and a missing response are both an outage, not an input problem", () => {
  for (const status of [500, 502, 503]) {
    const outcome = describeCreateOrganizationFailure({
      status,
      safeMessage: SAFE_MESSAGES.unavailable,
    });
    assert.equal(outcome.kind, "unavailable", `status ${status}`);
    assert.equal(outcome.message, SAFE_MESSAGES.unavailable);
  }

  // `0` is the shared transport's "no HTTP response at all" marker.
  const noResponse = describeCreateOrganizationFailure({
    status: 0,
    safeMessage: SAFE_MESSAGES.unavailable,
  });
  assert.equal(noResponse.kind, "unavailable");
  assert.notEqual(noResponse.kind, "invalid");
});

test("lost access and a missing route are reported without pretending the input was wrong", () => {
  for (const status of [403, 404, 418]) {
    const outcome = describeCreateOrganizationFailure({
      status,
      safeMessage: SAFE_MESSAGES.forbidden,
    });
    assert.equal(outcome.kind, "failed", `status ${status}`);
    assert.notEqual(outcome.kind, "invalid");
  }
});

test("classification is total: every status produces exactly one known kind", () => {
  const kinds = new Set([
    "invalid",
    "conflict",
    "unauthenticated",
    "unavailable",
    "failed",
  ]);

  for (const status of [0, 400, 401, 403, 404, 409, 418, 422, 500, 502, 503, 599]) {
    const outcome = describeCreateOrganizationFailure({ status, safeMessage: "safe" });
    assert.equal(kinds.has(outcome.kind), true, `status ${status}`);
    assert.ok(outcome.message.length > 0, `status ${status} must say something`);
  }
});

test("the classification never inspects anything but the status", () => {
  const source = readFileSync(new URL("./create-organization-outcome.ts", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");

  // No error object, no message parsing, no prose matching.
  assert.equal(/instanceof/.test(source), false);
  assert.equal(/\.message\s*===|\.message\.startsWith|\.message\.includes/.test(source), false);
  assert.equal(/error\b/.test(source), false, "classification must not look at an error object");
});

// ---------------------------------------------------------------------------
// Source scan: the Server Action's boundary
// ---------------------------------------------------------------------------

const ACTIONS_DIR = fileURLToPath(new URL("./", import.meta.url));

function readSource(relativePath) {
  return readFileSync(new URL(relativePath, `file://${ACTIONS_DIR}`), "utf8");
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

test("the action reaches the API only through the canonical Admin helper", () => {
  const action = stripComments(readSource("create-organization.ts"));

  assert.match(action, /^"use server";/);
  assert.match(action, /from "@\/lib\/api\/admin"/);
  assert.match(action, /createAdminOrganization\(/);
  // No second transport, no hand-built authorization, no base URL.
  for (const forbidden of [
    "requestGymtrackApi",
    "tryRequestGymtrackApi",
    "GYMTRACK_API_PROTECTION_BYPASS_SECRET",
    "NEXT_PUBLIC_API_URL",
    "x-vercel-protection-bypass",
  ]) {
    assert.equal(action.includes(forbidden), false, forbidden);
  }
  assert.equal(/Authorization/.test(action), false);
  assert.equal(/(?<![.\w])fetch\s*\(/.test(action), false, "no raw fetch");
});

test("the action classifies on status and never on backend prose", () => {
  const action = stripComments(readSource("create-organization.ts"));

  assert.match(action, /adminApiErrorMessage\(error\)/, "the shared safe mapping is reused");
  assert.match(action, /error instanceof AdminApiError \? error\.status : 0/);
  assert.match(action, /describeCreateOrganizationFailure\(\{/);
  for (const prose of [...BACKEND_PROSE, "slug already exists", "Invalid identifier"]) {
    assert.equal(action.includes(prose), false, prose);
  }
});

test("the action sends an expired session to /login instead of a dead form", () => {
  const action = stripComments(readSource("create-organization.ts"));

  assert.match(action, /isAdminSessionFailure\(error\)\) redirect\("\/login"\)/);
});

test("success refreshes the list and lands on the new organization's detail page", () => {
  const action = stripComments(readSource("create-organization.ts"));

  assert.match(action, /revalidatePath\("\/admin\/organizations"\)/);
  assert.match(action, /redirect\(organizationDetailHref\(organizationId\)\)/);
  // The destination is the shared detail path, not a second hand-built one.
  assert.equal(/\/admin\/organizations\/\$\{/.test(action), false);
  assert.equal(/redirect\("\/admin\/organiza/.test(action), false);
});

test("a recoverable failure returns the typed values and blames a field only when the API names it", () => {
  const action = stripComments(readSource("create-organization.ts"));

  // Both failure returns echo the values, so a rejected submit keeps the input.
  assert.equal((action.match(/values: parsed\.values/g) ?? []).length, 2);
  assert.match(
    action,
    /const refusedTimezone = error instanceof AdminApiError && error\.code === TIMEZONE_ERROR_CODE;/,
  );
  assert.match(
    action,
    /values: parsed\.values,\s*fieldErrors: refusedTimezone \? \[\{ name: "timezone", message: TIMEZONE_ERROR_MESSAGE \}\] : \[\]/,
  );
});