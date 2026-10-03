import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Structural invariants of the Admin Lite shell (GYM-32).
 *
 * The shell's behaviour is unit-tested in `admin-shell.test.mjs`. What is left is
 * only visible at the module level: that the Server Component boundary stays where
 * it is, that the shell draws one decision, and that the markup keeps the
 * properties the behaviour depends on — a programmatically determinable active
 * state, one landmark per region, and an unavailable state that grants nothing.
 *
 * Prose in a doc comment must not satisfy a structural guard, so content
 * assertions run against comment-stripped source. No network, no request context.
 */

const COMPONENTS_DIR = dirname(fileURLToPath(import.meta.url));
const ADMIN_DIR = resolve(COMPONENTS_DIR, "..");

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function read(path) {
  return readFileSync(path, "utf8");
}

/** Strip comments so a module may document the rules it is held to. */
function code(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

const SHELL = join(COMPONENTS_DIR, "admin-shell.tsx");
const NAVIGATION = join(COMPONENTS_DIR, "admin-navigation.tsx");
const BREADCRUMBS = join(COMPONENTS_DIR, "admin-breadcrumbs.tsx");
const MODEL = join(COMPONENTS_DIR, "admin-shell-model.ts");
const LAYOUT = join(ADMIN_DIR, "layout.tsx");
const INDEX_PAGE = join(ADMIN_DIR, "page.tsx");

const ADMIN_FILES = walk(ADMIN_DIR).filter((path) => /\.(ts|tsx)$/.test(path));
const COMPONENT_FILES = walk(COMPONENTS_DIR).filter((path) => /\.(ts|tsx)$/.test(path));

/**
 * The authorized and the unverified halves of the shell, split at the export.
 *
 * Splitting on the export is what makes "unavailable is not denied" checkable at
 * the markup level: the retry state is its own component, so the assertions below
 * cannot be satisfied by workspace chrome that it must not contain.
 */
const SHELL_SOURCE = read(SHELL);
const SPLIT_AT = SHELL_SOURCE.indexOf("export function AdminUnavailableState");
const WORKSPACE_BRANCH = SPLIT_AT > 0 ? SHELL_SOURCE.slice(0, SPLIT_AT) : "";
const UNAVAILABLE_BRANCH = SPLIT_AT > 0 ? SHELL_SOURCE.slice(SPLIT_AT) : "";

// ---------------------------------------------------------------------------
// The authorization boundary
// ---------------------------------------------------------------------------

test("the Admin layout is the only Platform Admin authorization boundary", () => {
  const layout = code(read(LAYOUT));
  assert.match(layout, /getMeContext\(\)/, "the layout must read the canonical context");
  assert.match(layout, /decideAdminAccess\(/, "the layout must use the shared decision");
  assert.match(layout, /adminShellState\(/, "the layout must use the shared render mapping");
  // No capability parsing, no second context read, no transport of its own.
  assert.equal(/platformAdmin/.test(layout), false);
  assert.equal(/v1\/me\/context/.test(layout), false);
  assert.equal(/\bfetch\b/.test(layout), false);
  assert.equal(/headers\(|cookies\(|searchParams/.test(layout), false);
  assert.equal(/Authorization/.test(layout), false);
});

test("no file under /admin other than the layout decides access", () => {
  for (const path of ADMIN_FILES) {
    if (path === LAYOUT) continue;
    const source = code(read(path));
    assert.equal(
      /getMeContext|decideAdminAccess/.test(source),
      false,
      `${relative(ADMIN_DIR, path)} must not decide access; the layout owns it`,
    );
  }
});

test("the layout redirects only through the shared mapping, never from a literal", () => {
  const layout = code(read(LAYOUT));
  // One redirect, and its target is whatever the shared model decided. The
  // literals `/login` and `/no-access` live in the model, so no page can invent a
  // destination for an authorization outcome.
  assert.deepEqual(layout.match(/redirect\(/g), ["redirect("]);
  assert.match(layout, /redirect\(state\.href\)/);
  assert.equal(/redirect\(["'`]/.test(layout), false);

  const model = code(read(MODEL));
  assert.match(model, /href: "\/login"/);
  assert.match(model, /href: "\/no-access"/);
  // The unavailable branch is the only one with no destination at all.
  assert.match(model, /case "unavailable":\s*return \{ kind: "unavailable" \}/);
});

test("the /admin index is a redirect to a page outside /admin", () => {
  const page = code(read(INDEX_PAGE));
  assert.match(page, /redirect\(ADMIN_LANDING_PATH\)/);
  assert.equal(/</.test(page), false, "/admin must not render a second screen");
});

// ---------------------------------------------------------------------------
// Landmarks, navigation and the active state
// ---------------------------------------------------------------------------

test("the workspace shell renders one main landmark, a banner and a labelled nav", () => {
  assert.deepEqual(WORKSPACE_BRANCH.match(/<main/g), ["<main"], "exactly one main landmark");
  assert.match(WORKSPACE_BRANCH, /<header/, "a banner landmark wraps the workspace header");
  assert.match(
    WORKSPACE_BRANCH,
    /<main id="admin-content"/,
    "the skip link must target the main region",
  );
  assert.match(
    WORKSPACE_BRANCH,
    /href="#admin-content"/,
    "a skip link keeps keyboard users past the nav",
  );
  assert.match(read(NAVIGATION), /<nav\s+aria-label="Platform Admin"/);
  assert.match(read(BREADCRUMBS), /<nav aria-label=\{label\}/);
});

test("the section navigation is one landmark that reflows, not two stacked copies", () => {
  const navigation = read(NAVIGATION);
  assert.deepEqual(
    navigation.match(/<nav/g),
    ["<nav"],
    "one nav landmark in the component",
  );
  // Desktop: a sidebar column. Small screens: one compact, scrollable row.
  assert.match(WORKSPACE_BRANCH, /lg:grid-cols-\[/, "the shell reserves a sidebar column");
  assert.match(navigation, /lg:flex-col/, "the sidebar stacks on large screens");
  assert.match(navigation, /overflow-x-auto/, "the compact mobile nav stays usable");
});

test("the active destination is exposed programmatically, not by colour alone", () => {
  const navigation = read(NAVIGATION);
  assert.match(
    navigation,
    /aria-current=\{isCurrent \? active\.ariaCurrent : undefined\}/,
    "aria-current must come from the single resolved winner",
  );
  assert.match(navigation, /\(current page\)/, "the active item also says so in text");
  // A visible cue that survives a monochrome display: a rule, a fill and a weight.
  assert.match(navigation, /border-emerald-400/);
  assert.match(navigation, /border-transparent/, "the inactive rule must not shift the label");
  assert.match(navigation, /font-semibold/);
});

test("the workspace names itself, and says it is not a gym workspace", () => {
  assert.ok(SPLIT_AT > 0, "the two shell states must be separate components");
  assert.match(WORKSPACE_BRANCH, /label: "Platform Admin"/);
  assert.match(WORKSPACE_BRANCH, /This is not a gym\s+workspace/);
  assert.match(WORKSPACE_BRANCH, /<AdminNavigation/);
});

test("every shell control keeps a visible focus ring", () => {
  for (const path of [SHELL, NAVIGATION, BREADCRUMBS]) {
    assert.match(
      read(path),
      /focus-visible:outline-/,
      `${relative(COMPONENTS_DIR, path)} must keep a focus-visible style`,
    );
  }
});

// ---------------------------------------------------------------------------
// Signing out
// ---------------------------------------------------------------------------

test("logout stays a POST form and is reachable from both shell states", () => {
  const shell = read(SHELL);
  assert.equal(shell.match(/method="POST"/g).length, 1, "one logout form, not two copies");
  assert.match(shell, /action=\{LOGOUT_PATH\}/);
  assert.match(shell, /type="submit"/);
  // The form is a component used by the workspace header and by the retry state,
  // so a visitor can always sign out — including when data could not be loaded.
  assert.equal(shell.match(/<AdminLogoutForm/g).length, 2);
});

// ---------------------------------------------------------------------------
// Unavailable is not denied
// ---------------------------------------------------------------------------

test("the unavailable state grants no Platform Admin identity and no navigation", () => {
  const unavailable = UNAVAILABLE_BRANCH;
  // The whole point: an access check that could not complete asserts nothing. No
  // section navigation, and the breadcrumb stops at the product name.
  assert.equal(/<AdminNavigation/.test(unavailable), false);
  assert.equal(/label: "Platform Admin"/.test(unavailable), false);
  assert.deepEqual(
    [...unavailable.matchAll(/label: "([^"]+)"/g)].map((match) => match[1]),
    ["Gymtrack"],
  );
});

test("the unavailable state is an alert with a retry, and says it is a service problem", () => {
  const unavailable = code(UNAVAILABLE_BRANCH);
  assert.match(unavailable, /role="alert"/);
  assert.match(unavailable, /aria-labelledby="admin-unavailable-heading"/);
  assert.match(unavailable, /not a change to your access/);
  assert.match(unavailable, /href=\{ADMIN_LANDING_PATH\}/, "a retry re-enters the segment, re-running the check");
  assert.match(unavailable, /Admin access check is unavailable/);
  // It never claims the workspace is empty or denied.
  assert.equal(/no access|not a platform admin|forbidden/i.test(unavailable), false);
});

// ---------------------------------------------------------------------------
// Segment-wide boundaries
// ---------------------------------------------------------------------------

test("the admin segment reads no secret, builds no header and calls no API", () => {
  for (const path of ADMIN_FILES) {
    const source = read(path);
    const rel = relative(ADMIN_DIR, path);
    for (const forbidden of [
      "GYMTRACK_API_PROTECTION_BYPASS_SECRET",
      "x-vercel-protection-bypass",
      "NEXT_PUBLIC_API_URL",
      "process.env",
    ]) {
      assert.equal(source.includes(forbidden), false, `${rel} must not reference ${forbidden}`);
    }
    // A header is only ever built by the shared transport, so the segment cannot
    // even name one.
    assert.equal(/Authorization\s*[:=]/.test(source), false, `${rel} must not build a header`);
    assert.equal(/\bfetch\s*\(/.test(code(source)), false, `${rel} must not fetch`);
  }
});

test("the client navigation is presentation only", () => {
  const navigation = read(NAVIGATION);
  assert.match(navigation, /^"use client";/);
  assert.match(navigation, /usePathname/, "the current page is read for highlighting only");
  for (const forbidden of [
    "getMeContext",
    "decideAdminAccess",
    "localStorage",
    "sessionStorage",
    "document.cookie",
    "searchParams",
    "@/lib/api/",
    "headers(",
  ]) {
    assert.equal(
      navigation.includes(forbidden),
      false,
      `the client nav must not use ${forbidden} to decide anything`,
    );
  }
});

test("the shell components are private to the admin segment, not routes", () => {
  assert.match(COMPONENTS_DIR.split("/").pop(), /^_/, "a private folder keeps these off the router");
  assert.ok(COMPONENT_FILES.length > 0);
  for (const path of COMPONENT_FILES) {
    assert.equal(
      /(page|route|loading|error|not-found)\.tsx?$/.test(relative(COMPONENTS_DIR, path)),
      false,
      `${relative(COMPONENTS_DIR, path)} must not become a route`,
    );
  }
});