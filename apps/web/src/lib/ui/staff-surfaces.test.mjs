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

test("every owned route declares exactly one page heading", () => {
  for (const [surface, files] of Object.entries(SURFACES)) {
    const source = files.map((file) => code(file)).join("\n");
    // Either the shared screen or a shared state card owns the page frame…
    assert.match(source, /AppScreen|<h1|StateCardView/, `${surface} has no shared heading shell`);
    // …and no route hand-rolls a second page heading.
    assert.ok(
      (source.match(/<h1/g) ?? []).length <= 1,
      `${surface} must declare at most one h1`,
    );
  }
  // The centred screens take their `h1` from AppScreen, and the dashboard's own
  // app shell owns exactly one.
  assert.equal(/<h1/.test(code("app/login/page.tsx")), false);
  assert.equal(code("app/dashboard/page.tsx").match(/<h1/g).length, 1);
  // A state that is the whole page is that page's `h1`.
  for (const surface of ["dashboard", "no-access", "no-sites", "select-organization"]) {
    assert.match(code(`${SURFACES[surface][0]}`), /headingLevel=\{1\}/, surface);
  }
});

test("dashboard links to Members, Plans and Memberships with the verified organization", () => {
  const dashboard = code("app/dashboard/page.tsx");
  assert.match(dashboard, /resolveStaffOrganization\(/);
  assert.match(dashboard, /const organization = selection\.organization/);
  for (const [feature, label] of [
    ["members", "Members"],
    ["plans", "Plans"],
    ["memberships", "Memberships"],
  ]) {
    const expectedHref =
      `href={\`/dashboard/${feature}?organization=\${encodeURIComponent(organization.id)}\`}`;
    assert.ok(
      dashboard.includes(expectedHref) && dashboard.includes(label),
      `${label} must preserve the verified organization selection`,
    );
  }
});

test("every input on an owned surface goes through the one labelled field component", () => {
  for (const file of OWNED) {
    const source = code(file);
    assert.equal(
      /<input[\s>]/.test(source),
      false,
      `${file} must render inputs through TextField so each one keeps a label`,
    );
  }
  const field = read("components/text-field.tsx");
  assert.match(field, /htmlFor=\{id\}/, "the field must bind its label to its input");
  assert.match(field, /id=\{id\}/);
  assert.match(field, /aria-describedby/);
  assert.match(field, /focus-visible:ring-2/, "the field must show a visible focus ring");
});

test("every label on an owned surface is explicitly associated", () => {
  for (const file of OWNED) {
    for (const match of code(file).matchAll(/<label\b([^>]*)>/g)) {
      assert.match(
        match[1],
        /htmlFor=/,
        `${file} has a label without htmlFor: ${match[0]}`,
      );
    }
  }
});

test("error and status messages are announced with the right role", () => {
  const status = read("components/status.tsx");
  // A problem the visitor must act on is an alert; an outcome they are waiting
  // for is a polite status.
  assert.match(status, /const ALERT_TONES: readonly StatusTone\[\] = \["critical", "caution"\]/);
  assert.match(status, /role = ALERT_TONES\.includes\(tone\) \? "alert" : "status"/);
  // The label is rendered before the text, so the kind of message is readable
  // without the palette.
  assert.match(status, /<span className="font-semibold">\{label\}: <\/span>/);

  // A pending submit is announced politely rather than only greyed out.
  for (const file of ["app/login/login-form.tsx", "app/signup/signup-form.tsx"]) {
    assert.match(read(file), /<p aria-live="polite" className="sr-only" role="status">/, file);
  }
  // A state a client component swaps in is a polite live region.
  assert.match(read("components/state-card.tsx"), /aria-live="polite" role="status"/);
  assert.match(read("app/start/start-router.tsx"), /live\b/);
  assert.match(read("app/invite/invite-receiver.tsx"), /live=\{view\.kind !== "loading"\}/);
});

test("every status chip renders its label, so status is never colour alone", () => {
  const status = read("components/status.tsx");
  assert.match(status, /export function StatusPill/);
  // The tone only picks a palette class; the text is rendered unconditionally.
  assert.match(status, /\{label\}\s*<\/span>/);
  for (const tone of ["neutral", "info", "positive", "caution", "critical"]) {
    assert.match(status, new RegExp(`${tone}: "border-`), `missing palette for ${tone}`);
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

test("the shared actions and fields carry a visible focus ring", () => {
  const actions = read("components/actions.tsx");
  assert.match(actions, /focus-visible:ring-2 focus-visible:ring-ring\b/);
  assert.match(read("components/text-field.tsx"), /focus-visible:ring-2 focus-visible:ring-ring\b/);
  // Buttons say what they do, and a submit in flight is announced as busy.
  assert.match(read("app/login/login-form.tsx"), /aria-busy=\{pending\}/);
  assert.match(read("app/signup/signup-form.tsx"), /aria-busy=\{pending\}/);
  assert.match(read("app/invite/invite-receiver.tsx"), /aria-busy=\{accepting\}/);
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

test("the invite screen renders one state, and keeps them visibly distinct", () => {
  const receiver = code("app/invite/invite-receiver.tsx");
  // The state machine still decides; the receiver only renders what it reports.
  assert.match(receiver, /inviteScreenStateFor/);
  assert.match(receiver, /inviteScreenStateForAccept/);
  assert.match(receiver, /invitationSummaryLines\(invitation\)/);
  // Exactly one card renders all states, so a new state cannot skip the shared
  // status label / tone treatment.
  assert.equal(receiver.match(/<StateCardView/g).length, 1, "exactly one card render site");
  assert.match(receiver, /headingId="invite-state"/);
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
  assert.match(login, /AUTH_ENTRY_PATH/);
  assert.equal(login.includes('"/dashboard"'), false, "login must not pick its own destination");
  assert.equal(login.includes("PendingInvitation"), false, "login must not duplicate /start routing");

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
  for (const destination of ['"/invite"', '"/admin"', '"/dashboard"', '"/no-access"', '"/login"']) {
    assert.ok(router.includes(`router.replace(${destination})`), `missing redirect to ${destination}`);
  }
  // An outage and a refusal stay separate states.
  assert.match(router, /serviceProblemState\(\s*"workspaces"/);
  assert.match(router, /status: "Access denied"/);
});

test("the dashboard keeps failure mapping and never denies an entire workspace for no sites", () => {
  const page = code("app/dashboard/page.tsx");
  assert.match(page, /reason === "unauthenticated"\) redirect\("\/login"\)/);
  assert.match(page, /reason === "forbidden"\) redirect\("\/no-access"\)/);
  assert.equal(page.includes('reason === "unavailable"'), false);
  assert.doesNotMatch(page, /redirect\("\/no-sites"\)/);
  assert.match(page, /resolveStaffOrganization\(/);
  assert.match(page, /redirect\("\/select-organization"\)/);
  assert.match(page, /Dashboard is temporarily unavailable/);
  // The empty-owner copy is asserted in staff-shell.test.mjs; here we only check
  // the page renders it from the view model rather than re-inventing it.
  assert.match(page, /sites\.summary/);
  assert.match(page, /view\.workspace\.mode/);
  assert.match(page, /view\.workspace\.description/);
});

test("the recovery screens keep their certified outage wording and stay apart", () => {
  const noAccess = code("app/no-access/page.tsx");
  assert.match(noAccess, /reason === "unavailable"\) \{/);
  assert.match(noAccess, /Access check is temporarily unavailable/);
  assert.match(noAccess, /noAccessState\(\)/);

  const noSites = code("app/no-sites/page.tsx");
  assert.match(noSites, /Site check is temporarily unavailable/);
  assert.match(noSites, /noSitesState\(\)/);
  assert.match(noSites, /resolveStaffOrganization\(/);
  assert.match(noSites, /isGenuinelyUnassignedActiveManager\(/);
  assert.match(noSites, /redirect\(organizationHref\(organization\.id\)\)/);

  const picker = code("app/select-organization/page.tsx");
  assert.match(picker, /Organizations are temporarily unavailable/);
  assert.match(picker, /organizationOptions\(/);
});

test("multi-organization navigation stays discoverable from the dashboard", () => {
  const page = code("app/dashboard/page.tsx");
  assert.match(page, /view\.organizationCount > 1/);
  assert.match(page, /href="\/select-organization"/);
  for (const feature of ["members", "plans", "memberships"]) {
    assert.match(
      page,
      new RegExp(`href=\\{\x60/dashboard/${feature}\\?organization=\\$\\{encodeURIComponent\\(organization\\.id\\)\\}\\x60\\}`),
    );
  }
  // Platform administration is offered only when the canonical context says the
  // account has it; the Admin layout re-authorizes independently.
  assert.match(page, /view\.platformAdmin \?/);
  assert.match(page, /href="\/admin"/);
});
