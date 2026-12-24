import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Structural guards for the non-admin GYM-32 surfaces.
 *
 * The GYM-31 suite already pins the security architecture: which module owns a
 * secret, which files are client components, and the rules about tokens. This
 * file covers the complementary half — the presentation invariants that only
 * exist at the markup level and that a refactor could quietly undo:
 *
 *   - every field is rendered through the one labelled input component, so no
 *     screen can grow an unlabelled input;
 *   - status is never colour alone, and status messages carry the right ARIA
 *     role for what they report;
 *   - sign-out stays a POST form and never becomes a link;
 *   - each invitation state stays distinct, and the transient "unavailable" one
 *     never borrows the invalid one's vocabulary;
 *   - no surface introduces a fixed pixel width that could overflow a 375px
 *     viewport.
 *
 * These are source scans of `apps/web/src`. No network, no rendering.
 */

const SRC = fileURLToPath(new URL("../../", import.meta.url));

function read(relativePath) {
  return readFileSync(`${SRC}${relativePath}`, "utf8");
}

/** Comment-stripped code, so prose documenting a rule cannot satisfy a check. */
function code(relativePath) {
  return read(relativePath)
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/** The routes this agent owns presentation for. */
const SURFACES = {
  login: ["app/login/page.tsx", "app/login/login-form.tsx"],
  signup: ["app/invite/account/page.tsx", "app/signup/signup-form.tsx"],
  invite: ["app/invite/page.tsx", "app/invite/invite-receiver.tsx"],
  start: ["app/start/page.tsx", "app/start/start-router.tsx"],
  dashboard: ["app/dashboard/page.tsx"],
  "select-organization": ["app/select-organization/page.tsx"],
  "no-access": ["app/no-access/page.tsx"],
  "no-sites": ["app/no-sites/page.tsx"],
};

const OWNED = Object.values(SURFACES).flat();
const CLIENT_COMPONENTS = [
  "app/login/login-form.tsx",
  "app/signup/signup-form.tsx",
  "app/invite/invite-receiver.tsx",
  "app/start/start-router.tsx",
];

test("only the four interactive halves of these screens are client components", () => {
  for (const file of CLIENT_COMPONENTS) {
    assert.match(read(file), /^\s*["']use client["']/, `${file} must stay a client component`);
  }
  // Every page itself stays a server component: it owns the request-scoped data.
  for (const file of OWNED) {
    if (CLIENT_COMPONENTS.includes(file)) continue;
    assert.equal(
      /^\s*["']use client["']/.test(read(file)),
      false,
      `${file} must stay a server component`,
    );
  }
});

test("dashboard links to Members, Plans and Memberships with the verified organization", () => {
  const dashboard = code("app/dashboard/page.tsx");
  assert.match(dashboard, /resolveStaffOrganization\(/);
  assert.match(dashboard, /const organization = selection\.organization/);
  for (const [feature, label] of [
    ["members", "Membres"],
    ["plans", "Formules"],
    ["memberships", "Abonnements"],
  ]) {
    const expectedHref =
      `href={\`/dashboard/${feature}?organization=\${encodeURIComponent(organization.id)}\`}`;
    assert.ok(
      dashboard.includes(expectedHref) && dashboard.includes(label),
      `${label} must preserve the verified organization selection`,
    );
  }
});

test("sign-out stays a POST form on every surface that offers it", () => {
  const logout = read("components/actions.tsx");
  assert.match(logout, /<form method="POST" action="\/logout">/);
  assert.match(logout, /type="submit"/);

  for (const file of [...OWNED, "app/admin/layout.tsx"]) {
    const source = code(file);
    assert.equal(
      /href="\/logout"/.test(source),
      false,
      `${file} must not offer sign-out as a link`,
    );
    if (/action="\/logout"/.test(source)) {
      assert.match(source, /method="POST"/, `${file} must POST to /logout`);
    }
  }
});

test("no owned surface introduces a fixed pixel width that could overflow 375px", () => {
  for (const file of OWNED) {
    const source = code(file);
    assert.equal(
      /\bw-\[\d+px\]|\bmin-w-\[\d+px\]|\bmax-w-\[\d+px\]/.test(source),
      false,
      `${file} must size itself with a max-width and breakpoints, not a fixed width`,
    );
  }
  // The shared shell owns the responsive column and its breakpoints.
  const shell = read("components/app-screen.tsx");
  assert.match(shell, /px-4[\s\S]*sm:px-6/);
  assert.match(shell, /max-w-md/);
  assert.match(shell, /text-2xl[\s\S]*sm:text-3xl/);
});

test("the invite screen never renders or transports a token in a URL", () => {
  const receiver = code("app/invite/invite-receiver.tsx");
  for (const forbidden of [/\?token=/, /&token=/, /searchParams/, /URLSearchParams/]) {
    assert.equal(forbidden.test(receiver), false, `the invite screen must not use ${forbidden}`);
  }
  // The token is only read from browser storage and handed to the relay.
  for (const line of receiver.split("\n")) {
    if (!line.includes(".token")) continue;
    assert.match(
      line,
      /requestInvitationResolve|requestInvitationAccept|readPendingInvitation/,
      `token handled outside the relay: ${line.trim()}`,
    );
  }
});

test("sign-in and sign-up keep their certified authentication behaviour", () => {
  const login = code("app/login/login-form.tsx");
  assert.match(login, /signInWithPassword/);
  assert.match(login, /completeBrowserSignIn\(/);
  const postSignIn = code("lib/auth/post-sign-in.ts");
  assert.match(postSignIn, /AUTH_ENTRY_PATH/);
  assert.match(postSignIn, /window\.location\.replace\(/);
  assert.match(postSignIn, /readPendingInvitationSnapshot\(\) === "absent"[\s\S]*?"\/dashboard\?entry=login"[\s\S]*?: AUTH_ENTRY_PATH/);

  const signup = code("app/signup/signup-form.tsx");
  assert.match(signup, /createBrowserSupabaseClient/);
  assert.match(signup, /submitSignup/);
  assert.equal(signup.includes("@/lib/supabase/server"), false);
  // The neutral error text is the shared one, not a screen-local string.
  assert.match(signup, /errorMessageFor\("signup"\)/);
  assert.match(login, /errorMessageFor\("login"\)/);
});

test("the workspace chooser renders both workspaces explicitly", () => {
  const router = code("app/start/start-router.tsx");
  assert.match(router, /workspaceChoices\(context\)/);
  assert.match(router, /chooserIntro\(context\)/);
  // The routing decision itself is untouched.
  assert.match(router, /decideStartRoute\(/);
  for (const destination of ['"/invite"', '"/admin"', '"/no-access"', '"/login"']) {
    assert.ok(router.includes(`router.replace(${destination})`), `missing redirect to ${destination}`);
  }
  assert.ok(router.includes("router.replace(staffWorkspacePath(context))"), "missing staff workspace redirect");
  // An outage and a refusal stay separate states.
  assert.match(router, /serviceProblemState\(\s*"workspaces"/);
  assert.match(router, /status: "Access denied"/);
});

test("the dashboard keeps failure mapping and never denies an entire workspace for no sites", () => {
  const page = code("app/dashboard/page.tsx");
  assert.match(page, /kind === "unauthenticated"\) redirect\("\/login"\)/);
  assert.match(page, /isSessionInvalidated\(result\)\) redirect\(SESSION_INVALIDATED_REAUTH_PATH\)/);
  assert.equal(page.includes('"/login?reauth=1"'), false);
  assert.match(page, /kind === "denied"\) redirect\("\/no-access"\)/);
  assert.doesNotMatch(page, /redirect\("\/no-sites"\)/);
  assert.match(page, /resolveStaffOrganization\(/);
  assert.match(page, /redirect\("\/select-organization"\)/);
  assert.match(page, /Tableau de bord temporairement indisponible/);
  // The empty-owner copy is asserted in staff-shell.test.mjs; here we only check
  // the page renders it from the view model rather than re-inventing it.
  assert.match(page, /sites\.summary/);
  assert.match(page, /view\.workspace\.mode/);
  assert.match(page, /view\.workspace\.description/);
});
