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
function normalizePath(path) {
  return path.replaceAll("\\", "/");
}

function relativePath(from, to) {
  return normalizePath(relative(from, to));
}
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
  assert.match(layout, /getWorkspaceBootstrap\(\)/, "the layout must read the shared workspace bootstrap");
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
      `${relativePath(ADMIN_DIR, path)} must not decide access; the layout owns it`,
    );
  }
});

test("the layout uses the shared access mapping and only redirects early for workspace gates", () => {
  const layout = code(read(LAYOUT));
  assert.match(layout, /redirect\(state\.href\)/);
  const redirects = [...layout.matchAll(/bootstrap\.kind === "([^"]+)"\) redirect\("([^"]+)"\)/g)];
  assert.deepEqual(redirects.map(([, kind, path]) => [kind, path]), [
    ["session_invalidated", "/login?reauth=1"],
    ["credential_required", "/start"],
    ["first_site_required", "/onboarding/first-site"],
  ]);
  assert.equal(layout.match(/redirect\(/g).length, redirects.length + 1);

  const model = code(read(MODEL));
  assert.match(model, /href: "\/login"/);
  assert.match(model, /href: "\/no-access"/);
  // The unavailable branch is the only one with no destination at all.
  assert.match(model, /case "unavailable":\s*return \{ kind: "unavailable" \}/);
});

test("the /admin index redirects to the distinct child route, not to itself", () => {
  const page = code(read(INDEX_PAGE));
  assert.match(page, /redirect\(ADMIN_LANDING_PATH\)/);
  assert.equal(/</.test(page), false, "/admin must not render a second screen");
  // The invariant is that the destination is a *different route within the Admin
  // segment*, so re-entering the index is impossible. It is NOT that the target
  // sits outside `/admin`: `/admin/organizations` is inside the segment.
  // Read the constant from source - this file is a source-scanning guard and
  // deliberately imports no product module.
  const landing = /export const ADMIN_LANDING_PATH = "([^"]+)"/.exec(code(read(MODEL)))?.[1];
  assert.equal(landing, "/admin/organizations");
  assert.notEqual(landing, "/admin", "the index must not redirect to itself");
  assert.ok(
    landing.startsWith("/admin/"),
    "the landing path is a child route of the Admin segment, not an exit from it",
  );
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
  assert.match(navigation, /isCurrent \? "border-primary bg-card font-semibold/);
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
      `${relativePath(COMPONENTS_DIR, path)} must keep a focus-visible style`,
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

/**
 * The Admin segment's client files must stay off the server transport.
 *
 * `lib/api/admin.ts` reaches `server-api.ts`, whose dynamic `import("./auth.ts")`
 * pulls `next/headers` into any bundle that contains it. A *type-only* import is
 * erased and costs nothing, so the rule is specifically about value imports.
 * `admin-forms.tsx` is the one file that legitimately imports a value module
 * (`admin-invitation-link.ts`), and that module is dependency-free by design.
 */
test("no Admin client component value-imports a server-only module", () => {
  const serverOnly = [
    "@/lib/api/admin",
    "@/lib/api/server-api",
    "@/lib/api/auth",
    "@/lib/api/me-context",
    "@/lib/supabase/server",
  ];
  // Safe to import by value from the browser: it holds no secret, no env read
  // and no server code.
  const browserSafe = new Set(["@/lib/api/admin-invitation-link"]);

  const clientFiles = ADMIN_FILES.filter((path) => /^\s*["']use client["']/.test(read(path)));
  assert.ok(clientFiles.length >= 3, `expected the Admin client components, found ${clientFiles.length}`);

  for (const path of clientFiles) {
    const source = read(path);
    const rel = relative(ADMIN_DIR, path);
    for (const specifier of source.matchAll(/^import\s+(?!type\s)(.*?)\s+from\s+"([^"]+)";/gm)) {
      const target = specifier[2];
      if (!target.startsWith("@/lib/")) continue;
      assert.equal(
        browserSafe.has(target) || !serverOnly.includes(target),
        true,
        `${rel} must not value-import ${target}; use a type-only import or a browser-safe module`,
      );
    }
    // Whatever the import style, a client file may not name the transport's own
    // building blocks.
    for (const forbidden of ["NEXT_PUBLIC_API_URL", "GYMTRACK_API_PROTECTION_BYPASS_SECRET"]) {
      assert.equal(source.includes(forbidden), false, `${rel} must not reference ${forbidden}`);
    }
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

// ---------------------------------------------------------------------------
// Shell ownership and error safety
// ---------------------------------------------------------------------------

test("only the shell owns the main landmark and the page container", () => {
  // One `<main>` per rendered state (workspace, unavailable), both in the shell.
  // A page that added its own would nest two main landmarks and give a screen
  // reader two skip targets for one region.
  const pages = ADMIN_FILES.filter((path) =>
  /(?:^|\/)page\.tsx$/.test(normalizePath(path)),
);
  assert.ok(pages.length >= 4, `expected the Admin routes, found ${pages.length}`);
  for (const path of pages) {
    const source = read(path);
    const rel = relative(ADMIN_DIR, path);
    assert.equal(/<main[\s>]/.test(source), false, `${rel} must not add a second main landmark`);
    // The horizontal container and its gutter belong to the shell; a page that
    // re-declares `max-w-7xl` alongside it doubles the gutter on one screen.
    assert.equal(
      /max-w-7xl/.test(source),
      false,
      `${rel} must not redeclare the shell's page container`,
    );
    assert.equal(
      /px-4 py-\d/.test(source) && /<main|<body/.test(source),
      false,
      `${rel} must not add a competing page gutter`,
    );
  }
});

test("the shell owns both page containers exactly once", () => {
  const shell = read(SHELL);
  const split = shell.indexOf("export function AdminUnavailableState");
  const workspace = split > 0 ? shell.slice(0, split) : "";
  const unavailable = split > 0 ? shell.slice(split) : "";

  assert.equal(
    (workspace.match(/max-w-7xl/g) ?? []).length,
    2,
    "the workspace branch aligns its header and its content grid once",
  );
  assert.equal(
    (unavailable.match(/max-w-7xl/g) ?? []).length,
    1,
    "the retry state aligns its own single column",
  );
});

/**
 * A raw backend message must never reach an Admin screen.
 *
 * The shared transport discards arbitrary upstream text and every Admin message
 * is a fixed string chosen in `lib/api/admin.ts`, so the only way prose could
 * appear is if some module in the segment started rendering an error's own
 * `message`. This holds the two shapes that would do it.
 */
/**
 * What is actually forbidden is *a caught value's own text*, not the word
 * `.message`: the create form renders `CreateOrganizationFieldError.message`,
 * which is copy authored in `create-organization-fields.ts` and never came from
 * the backend. So the binding name is read from each `catch` clause and only
 * that binding is checked.
 */
test("the Admin segment renders no caught-exception text", () => {
  for (const path of ADMIN_FILES) {
    const source = code(read(path));
    const rel = relative(ADMIN_DIR, path);

    for (const binding of [...source.matchAll(/catch\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/g)].map(
      (match) => match[1],
    )) {
      for (const pattern of [
        new RegExp(`\\b${binding}\\.message\\b`),
        new RegExp(`\\$\\{${binding}\\}`),
        new RegExp(`String\\(\\s*${binding}\\s*\\)`),
        new RegExp(`${binding}\\.toString\\(\\)`),
        new RegExp(`\\b${binding}\\b[^\\n]*\\.message\\b`),
      ]) {
        assert.equal(
          pattern.test(source),
          false,
          `${rel} must not render the caught \`${binding}\`; classify on status/code instead`,
        );
      }
    }
  }
});

/**
 * The raw invitation token has exactly one permitted home: the one-time result
 * panel, built in the browser from `window.location.origin`.
 */
/**
 * The token's permitted path is exactly: the Server Action that issues it puts
 * it in the action state, and the one-time panel in `admin-forms.tsx` builds the
 * link from it. Those two are the sanctioned holders; everything else — every
 * page above all — must never name it, so it can never be server-rendered into
 * HTML, a URL, storage or a log.
 */
const TOKEN_HOLDERS = new Set([
  join(ADMIN_DIR, "admin-forms.tsx"),
  join(ADMIN_DIR, "actions.ts"),
]);

test("the raw invitation token reaches only the issuer and the one-time panel", () => {
  const forms = code(read(join(ADMIN_DIR, "admin-forms.tsx")));

  // Built by the one canonical builder, from the browser origin, fragment only.
  assert.match(forms, /from "@\/lib\/api\/admin-invitation-link"/);
  assert.match(forms, /buildOwnerInvitationLink\(\s*\n?\s*window\.location\.origin,/);
  // Never persisted, never logged, never in a query — in either holder.
  for (const path of TOKEN_HOLDERS) {
    const source = code(read(path));
    const rel = relative(ADMIN_DIR, path);
    for (const forbidden of [
      /localStorage/,
      /sessionStorage/,
      /document\.cookie/,
      /console\./,
      /[?&]token=/,
      /href=\{[^}]*token/,
    ]) {
      assert.equal(forbidden.test(source), false, `${rel} must not contain ${forbidden}`);
    }
  }

  // Every other Admin file, and every Admin page, never names the token.
  for (const path of ADMIN_FILES) {
    if (TOKEN_HOLDERS.has(path)) continue;
    const source = code(read(path));
    const rel = relative(ADMIN_DIR, path);
    assert.equal(
      /\.token\b/.test(source),
      false,
      `${rel} must not reach the raw invitation token; it can only be server-rendered if it is named`,
    );
    assert.equal(/buildOwnerInvitationLink/.test(source), false, `${rel} must not build the link`);
  }

  // The issuing action hands the token over through the action state and nothing
  // else: it must not redirect, cache or revalidate it away from that state.
  const actions = code(read(join(ADMIN_DIR, "actions.ts")));
  assert.match(actions, /issuedInvitation:\s*\{[\s\S]*?token: invitation\.token/);
  assert.equal(
    /redirect\([^)]*token/.test(actions),
    false,
    "the token must never be placed in a redirect target",
  );
});

// ---------------------------------------------------------------------------
// Titles
// ---------------------------------------------------------------------------

test("every Admin page title is relative, so the layout template always applies", () => {
  const layout = read(LAYOUT);
  assert.match(layout, /template: "%s · Platform Admin"/);
  assert.match(layout, /default: "Platform Admin · Gymtrack"/);

  const pageFiles = ADMIN_FILES.filter((path) =>
  /(?:^|\/)page\.tsx$/.test(normalizePath(path)),
);
  assert.ok(pageFiles.length >= 4, `expected the Admin routes, found ${pageFiles.length}`);
  for (const path of pageFiles) {
    const rel = relative(ADMIN_DIR, path);
    const source = read(path);
    if (!source.includes("export const metadata")) continue;
    const title = source.match(/title:\s*"([^"]+)"/);
    assert.ok(title, `${rel} sets a metadata title`);
    // An absolute title replaces the template instead of composing with it, so
    // this page would be the only one on the segment with a different suffix.
    assert.equal(
      title[1].includes("Platform Admin") || title[1].includes("·"),
      false,
      `${rel} must use a relative title, not "${title[1]}"`,
    );
    assert.equal(
      /title:\s*(?:"[^"]*\bAdmin\b|`)/.test(source),
      false,
      `${rel} must not spell its own product suffix`,
    );
  }
});

// ---------------------------------------------------------------------------
// No superseded surface left behind
// ---------------------------------------------------------------------------

test("the superseded app-level create form and action are gone", () => {
  const forms = read(join(ADMIN_DIR, "admin-forms.tsx"));
  const actions = read(join(ADMIN_DIR, "actions.ts"));
  const routeAction = read(
    join(ADMIN_DIR, "organizations/_actions/create-organization.ts"),
  );

  // The create flow is owned by the create route. A second copy here would be a
  // second Server Action for the same endpoint, reachable by anyone who can
  // post to this one.
  assert.equal(
    /export function CreateOrganizationForm/.test(forms),
    false,
    "the create form belongs to the create route, not to the shared forms module",
  );
  assert.equal(
    /export async function createOrganizationAction/.test(actions),
    false,
    "the shared actions module must not keep a second create action",
  );
  assert.equal(
    /createOrganizationAction/.test(actions),
    false,
    "nothing in the shared actions module may reach the create action",
  );
  // ...and the route's own pair is still the live one.
  assert.match(routeAction, /export async function createOrganizationAction/);
  assert.equal(
    /createOrganizationAction/.test(forms),
    false,
    "the workspace forms do not create organizations",
  );
});

test("the badge is a segment primitive, not two per-route copies", () => {
  // One vocabulary and one component, both at the segment level, used by both
  // surfaces that show a lifecycle status.
  assert.match(
    read(join(COMPONENTS_DIR, "admin-badge.tsx")),
    /from "\.\/admin-badge-tone"/,
    "the badge component must render the shared vocabulary",
  );
  for (const stale of [
    "organizations/_components/lifecycle-badge.tsx",
    "organizations/[organizationId]/_components/badge-tone.ts",
    "organizations/[organizationId]/_components/admin-badge.tsx",
  ]) {
    assert.equal(
      statSync(join(ADMIN_DIR, stale), { throwIfNoEntry: false }) !== undefined,
      false,
      `${stale} was a second badge implementation and must stay deleted`,
    );
  }
});

test("the shell components are private to the admin segment, not routes", () => {
  const componentFolderName =
    normalizePath(COMPONENTS_DIR).split("/").pop();

  assert.match(
    componentFolderName,
    /^_/,
    "a private folder keeps these off the router",
  );

  assert.ok(COMPONENT_FILES.length > 0);

  for (const path of COMPONENT_FILES) {
    const rel = relativePath(
      COMPONENTS_DIR,
      path,
    );

    assert.equal(
      /(page|route|loading|error|not-found)\.tsx?$/.test(rel),
      false,
      `${rel} must not become a route`,
    );
  }
});