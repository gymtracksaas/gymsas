import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "../../../../../scripts/dev/ts-api.mjs";
import * as admin from "./admin.ts";
import * as createFields from "../../app/admin/organizations/_components/create-organization-fields.ts";

import {
  WORKSPACE_SECTIONS,
  WORKSPACE_SECTION_LIST,
  workspaceSectionHref,
} from "../../app/admin/organizations/[organizationId]/_components/workspace-sections.ts";
import {
  adminLifecycleCommands,
  canRequestAdminActivation,
} from "./admin.ts";

/**
 * Zero-real-network guarantees for the organization detail page (GYM-32).
 *
 * The runner has no JSX transform and no React renderer, so the two pure
 * modules the page's structure is built on are unit tested directly, and the
 * markup-producing files are guarded as source-level facts. Nothing here touches
 * the network, the filesystem beyond reading source, or the real transport.
 *
 * The invariants guarded are the ones that protect an Admin from an
 * irreversible mistake: a destructive command must be deliberate and must say so
 * in words, and the one-time invitation token must never leave the client.
 */

const DETAIL_DIR = new URL(
  "../../app/admin/organizations/[organizationId]/",
  import.meta.url,
);

function readSource(relativePath) {
  return readFileSync(new URL(relativePath, DETAIL_DIR), "utf8");
}

/**
 * Strip comments. A structural guard must read executable code: these files
 * legitimately document the rules they are held to, and a guard that matched its
 * own prose would fail on correct code.
 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

function code(relativePath) {
  return stripComments(readSource(relativePath));
}

const FORMS = ["form-controls", "organization-forms", "site-forms", "revoke-owner-invitation-form"]
  .map((name) => code(`_components/${name}.tsx`))
  .join("\n");

// ---------------------------------------------------------------------------
// G2 — lifecycle status badge
//
// The badge itself is the segment-wide one and is guarded where it lives, in
// `app/admin/_components/admin-badge.test.mjs`: its vocabulary, its tones and its
// accessibility properties. What is asserted here is that this page consumes it
// rather than keeping a private copy — which is exactly how the list and the
// page came to render the same status differently.
// ---------------------------------------------------------------------------

test("the page renders the lifecycle status through the shared badge, not bare text", () => {
  const page = code("page.tsx");

  assert.match(page, /<LifecycleStatusBadge status=\{status\} \/>/);
  assert.match(page, /<ReadinessBadge ready=\{setupState\.ready\} \/>/);
  // The bare-text lifecycle rendering is gone from the page.
  assert.equal(
    /formatAdminLifecycleStatus/.test(page),
    false,
    "the page must delegate the status wording to the badge, not print it inline",
  );
});

test("the page keeps no private badge copy, and imports the segment's one", () => {
  const page = readSource("page.tsx");

  assert.match(
    page,
    /from "\.\.\/\.\.\/_components\/admin-badge"/,
    "the detail route must draw the badge the Admin segment shares",
  );
  for (const forbidden of [
    "ADMIN_BADGE_CLASS",
    "badgeToneClassName",
    "lifecycleStatusTone",
    "readinessBadge",
    "rounded-full",
    "bg-emerald-950",
    "bg-amber-950",
    "bg-rose-950",
  ]) {
    assert.equal(
      page.includes(forbidden),
      false,
      `the detail route must not carry its own badge vocabulary (${forbidden})`,
    );
  }
});

test("the page names the organization in the title, from one shared load", () => {
  const page = code("page.tsx");

  // Without a title of its own this page inherited "Organizations" from the list,
  // so two open Admin tabs were named identically and neither said which gym was
  // open. The name is data, so it comes from the API and stays relative — the
  // layout template still appends "· Platform Admin".
  assert.match(page, /export async function generateMetadata\(/);
  assert.match(page, /return \{ title: state\.workspace\.organization\.name \};/);
  // A page that cannot load still needs a title, and it must not claim to be a
  // specific organization it never received.
  assert.match(page, /if \(state\.kind !== "loaded"\) return \{ title: "Organization" \};/);
  assert.equal(
    /title:\s*`[^`]*·\s*Platform Admin`/.test(page),
    false,
    "the product suffix belongs to the layout template, not to this page",
  );
  assert.match(page, /const loadWorkspace = cache\(loadAdminOrganizationWorkspace\)/);
  assert.equal(
    (page.match(/\bloadAdminOrganizationWorkspace\b/g) ?? []).length,
    2,
    "the loader is imported once and wrapped once; every call goes through loadWorkspace",
  );
  assert.equal((page.match(/\bloadWorkspace\(/g) ?? []).length, 2);
});

test("the page passes the API's own status through, without re-widening it", () => {
  const page = code("page.tsx");

  // The status is already `OrganizationStatus` on the API contract, so a cast
  // here would hide a contract change instead of surfacing it.
  assert.match(page, /const status = organization\.status;/);
  assert.equal(
    /organization\.status as/.test(page),
    false,
    "the page must not assert a type the API already guarantees",
  );
});

// ---------------------------------------------------------------------------
// G1 — in-page anchor navigation
// ---------------------------------------------------------------------------

test("the workspace declares five labelled, uniquely identified sections", () => {
  assert.deepEqual(
    WORKSPACE_SECTION_LIST.map((section) => section.id),
    ["overview", "sites", "subscription", "readiness", "owner-invitation"],
  );
  assert.deepEqual(
    WORKSPACE_SECTION_LIST.map((section) => section.label),
    ["Overview", "Sites", "Subscription", "Readiness & lifecycle", "Owner invitation"],
  );

  // The keyed table and the rendered list must not disagree.
  assert.deepEqual(
    WORKSPACE_SECTION_LIST.map((section) => section.id),
    Object.values(WORKSPACE_SECTIONS).map((section) => section.id),
  );

  const ids = WORKSPACE_SECTION_LIST.map((section) => section.id);
  assert.equal(new Set(ids).size, ids.length, "anchor ids must be unique");
  const headingIds = WORKSPACE_SECTION_LIST.map((section) => section.headingId);
  assert.equal(
    new Set(headingIds).size,
    headingIds.length,
    "section headings must be unique so aria-labelledby is unambiguous",
  );
  for (const section of WORKSPACE_SECTION_LIST) {
    assert.equal(workspaceSectionHref(section), `#${section.id}`);
    assert.ok(section.label.length > 0, "an anchor needs visible text");
  }
});

test("the page places every anchor target and labels it by its own heading", () => {
  const page = code("page.tsx");

  for (const section of WORKSPACE_SECTION_LIST) {
    assert.match(
      page,
      new RegExp(`id=\\{${sectionAnchorVariable(section.id)}\\.id\\}`),
      `the #${section.id} anchor needs a matching element id`,
    );
    assert.match(
      page,
      new RegExp(`aria-labelledby=\\{${sectionAnchorVariable(section.id)}\\.headingId\\}`),
      `the #${section.id} section must be labelled by its heading`,
    );
    assert.match(
      page,
      new RegExp(`id=\\{${sectionAnchorVariable(section.id)}\\.headingId\\}`),
      `the #${section.id} heading must carry the id aria-labelledby points at`,
    );
  }
  assert.match(page, /<SectionNav \/>/, "the page must render the section navigation");
});

/** The page's local alias for each section, so the guard tracks the real wiring. */
function sectionAnchorVariable(id) {
  if (id === "overview") return "overview";
  if (id === "sites") return "sitesSection";
  if (id === "subscription") return "subscriptionSection";
  if (id === "owner-invitation") return "ownerSection";
  if (id === "readiness") return "readinessSection";
  throw new Error(`unhandled section: ${id}`);
}

/**
 * The order the sections actually appear in the rendered page.
 *
 * Read straight out of `page.tsx` rather than restated, by taking the page's own
 * destructuring of `WORKSPACE_SECTIONS` and then walking the source for every
 * `id={alias.id}` anchor target in the order it is written. That is the reading
 * order a person sees, flattened across the two columns.
 */
function pageSectionOrder() {
  const page = code("page.tsx");

  const declaration = page.match(
    /const\s*\{([^}]*)\}\s*=\s*WORKSPACE_SECTIONS\s*;/,
  );
  assert.ok(declaration, "the page destructures WORKSPACE_SECTIONS");

  /** Section key -> the local variable the page uses for it. */
  const aliasBySectionId = new Map();
  for (const entry of declaration[1].split(",")) {
    const [key, localName] = entry.split(":").map((part) => part.trim());
    if (!key) continue;
    aliasBySectionId.set(WORKSPACE_SECTIONS[key].id, localName ?? key);
  }

  const sectionIdByAlias = new Map(
    [...aliasBySectionId].map(([sectionId, alias]) => [alias, sectionId]),
  );

  const renderedOrder = [];
  for (const match of page.matchAll(/\bid=\{(\w+)\.id\}/g)) {
    const sectionId = sectionIdByAlias.get(match[1]);
    if (sectionId !== undefined) renderedOrder.push(sectionId);
  }
  return renderedOrder;
}

test("the section navigation lists the sections in the page's own reading order", () => {
  // The nav is read left to right and then the page is scrolled top to bottom, so
  // an anchor list that runs the other way makes every click feel like it jumped
  // backwards. This reads both orders out of the source and compares them.
  assert.deepEqual(
    pageSectionOrder(),
    ["overview", "sites", "subscription", "readiness", "owner-invitation"],
    "the page renders details, sites, readiness, then the Owner invitation",
  );
  assert.deepEqual(
    WORKSPACE_SECTION_LIST.map((section) => section.id),
    pageSectionOrder(),
    "the anchors must be offered in the order the sections are read",
  );
});

test("every rendered section appears exactly once, so no anchor is ambiguous", () => {
  const rendered = pageSectionOrder();
  assert.equal(rendered.length, WORKSPACE_SECTION_LIST.length);
  assert.equal(new Set(rendered).size, rendered.length);
  assert.deepEqual([...rendered].sort(), WORKSPACE_SECTION_LIST.map((s) => s.id).sort());
});

test("in-page navigation is plain anchors with no client JavaScript", () => {
  const nav = code("_components/section-nav.tsx");

  assert.match(nav, /<nav/);
  assert.match(nav, /aria-label="Organization workspace sections"/);
  assert.match(nav, /<a[\s\S]*href=\{workspaceSectionHref\(section\)\}/);
  // Plain anchors only: no router, no click handler, no `"use client"`.
  assert.equal(/useRouter|useState|onClick/.test(nav), false, "the nav must need no JS");
  assert.equal(/"use client"/.test(nav), false, "the nav must not be a Client Component");
  assert.equal(
    /workspaceSectionHref\b/.test(code("_components/workspace-sections.ts")),
    true,
  );
  assert.match(code("_components/workspace-sections.ts"), /`#\$\{section\.id\}`/);
});

test("every anchor target is offset from sticky chrome so its heading stays visible", () => {
  const page = code("page.tsx");
  assert.match(page, /const sectionClass =[\s\S]*?scroll-mt-\d+/);
  // All four sections share that one class, so none can lose the offset.
  assert.equal(
    (page.match(/className=\{sectionClass\}/g) ?? []).length,
    WORKSPACE_SECTION_LIST.length,
    "every section must use the scroll-offset class",
  );
});

// ---------------------------------------------------------------------------
// G3 — pending invitation detail
// ---------------------------------------------------------------------------

test("a pending invitation states its role, status, created time and expiry", () => {
  const page = code("page.tsx");
  const block = page.slice(page.indexOf("Pending invitations"));

  assert.match(block, /\{invitation\.targetEmail\}/);
  assert.match(block, /formatAdminTimestamp\(invitation\.createdAt\)/);
  assert.match(block, /formatAdminTimestamp\(invitation\.expiresAt\)/);
  assert.match(block, /\{invitation\.targetRole\}/);
  assert.match(block, /<dt[^>]*>Role<\/dt>/);
  assert.match(block, /<dt[^>]*>Status<\/dt>/);
  assert.match(block, /<dt[^>]*>Created<\/dt>/);
  assert.match(block, /<dt[^>]*>Expires<\/dt>/);
  // No `targetRole`/`createdAt` claim is invented: the status word describes what
  // the pending-invitations endpoint returned, and the page says so.
  assert.match(block, /pending/);
  // Terminated invitations are not on this list, so the page must not imply they are.
  assert.match(block, /revoked|expired|accepted/);
});

test("the pending invitation block stays a definition list, so role and status are associated", () => {
  const page = code("page.tsx");
  const block = page.slice(page.indexOf("Pending invitations"));
  assert.match(block, /<dl/);
  assert.match(block, /<dd/);
});

// ---------------------------------------------------------------------------
// G4 — destructive confirmation
// ---------------------------------------------------------------------------

test("revoke requires a second, explicit confirmation step", () => {
  const revoke = sectionOf(FORMS, "export function RevokeOwnerInvitationForm");

  // Step 1 is inert: a plain button, not the submit.
  assert.match(revoke, /<Button[\s\S]*?type="button"/);
  assert.match(revoke, /onClick=\{confirmation\.request\}/);
  assert.match(revoke, />\s*Revoke invitation\s*\n?\s*<\/Button>/);

  // The submit only exists after the reveal, behind an explicit confirm. The
  // submit itself lives in the shared prompt, so this form hands it the focus
  // ref and the wording.
  assert.match(revoke, /confirming \? \(/);
  assert.match(revoke, /confirmLabel="Confirm revoke"/);
  assert.match(revoke, /title="Confirm revoke invitation"/);
  assert.match(revoke, /confirmRef=\{confirmRef\}/);
  assert.match(revoke, /stops working immediately/);
  // And there is no `type="submit"` outside the revealed prompt.
  assert.equal(/type="submit"/.test(revoke), false, "revoke must not be one keystroke away");
});

test("suspending an organization requires a second, explicit confirmation step", () => {
  const lifecycle = sectionOf(FORMS, "export function LifecycleCommandForm");

  // Activation is not destructive, so it keeps a single step.
  assert.match(lifecycle, /!isSuspend \? \(/);
  assert.match(lifecycle, /"Activate organization"/);

  // Suspension reveals a confirmation before the submit exists.
  assert.match(lifecycle, /: confirming \? \(/);
  assert.match(lifecycle, /confirmLabel="Confirm suspend"/);
  assert.match(lifecycle, /title="Confirm suspend organization"/);
  // GYM-29 contract wording: suspension restricts *operational* access. Owners
  // keep limited read context, so "closes access for every member" would
  // contradict the backend.
  assert.match(lifecycle, /consequence="Suspending restricts operational access/);
  assert.match(lifecycle, /Owners retain limited read access/);
  assert.match(lifecycle, /Managers cannot use operational sites/);
  assert.equal(
    /closes access for every member/.test(lifecycle),
    false,
    "suspension must not be described as closing access for every member",
  );
  assert.match(lifecycle, /<Button[\s\S]*?onClick=\{confirmation\.request\}[\s\S]*?type="button"/);
  // Suspend has exactly one submit in its own body — the activate branch — so a
  // suspension can never be committed from the first click.
  assert.equal(
    (lifecycle.match(/type="submit"/g) ?? []).length,
    1,
    "the suspend form must expose no submit before the reveal",
  );
});

test("the confirmation prompt is keyboard operable and never colour-only", () => {
  const prompt = sectionOf(FORMS, "function ConfirmationPrompt");

  // Real buttons only: Enter and Space work natively, and the cancel path is
  // reachable without a pointer.
  assert.match(prompt, /type="submit"/);
  assert.match(prompt, /type="button"/);
  assert.match(prompt, /onClick=\{onCancel\}/);
  assert.match(prompt, /Cancel/);
  // Announced as a group with a name, so the region is not silent.
  assert.match(prompt, /role="group"/);
  assert.match(prompt, /aria-label=\{title\}/);
  // Intent is a sentence, so it survives a monochrome rendering.
  assert.match(prompt, /<p className="text-sm font-semibold text-danger-foreground">\{title\}<\/p>/);
  assert.match(prompt, /\{consequence\}/);
});

test("opening a confirmation moves focus to it and cancelling gives focus back", () => {
  const hook = sectionOf(FORMS, "function useDestructiveConfirmation");

  assert.match(hook, /if \(confirming\) \{\s*\n\s*confirmRef\.current\?\.focus\(\);/);

  // Both focus moves happen in the effect, never in the click handler. The trigger
  // is unmounted while the prompt is open, so focusing it from inside `cancel`
  // targets a node that is being removed and left focus on `<body>` — measured in
  // a real browser, not assumed. `cancel` records the intent; the effect runs
  // after the commit in which the trigger exists again.
  assert.match(hook, /restoreFocusRef = useRef\(false\)/);
  assert.match(
    hook,
    /restoreFocusRef\.current = true;\s*\n\s*setConfirming\(false\);/,
    "cancel must record the intent and let the effect do the focusing",
  );
  assert.match(
    hook,
    /if \(!restoreFocusRef\.current\) return;\s*\n\s*restoreFocusRef\.current = false;\s*\n\s*triggerRef\.current\?\.focus\(\);/,
    "the trigger is refocused only on the commit that remounts it",
  );
  assert.equal(
    /cancel:\s*\(\)\s*=>\s*\{[^}]*triggerRef\.current\?\.focus\(\)/.test(hook),
    false,
    "focus must never be moved from inside the cancel handler",
  );
});

test("the confirm control is described by its consequence sentence", () => {
  const prompt = sectionOf(FORMS, "function ConfirmationPrompt");

  // The consequence must be read *with* the button, before it is activated — not
  // merely printed somewhere above it in the same coloured box.
  assert.match(
    prompt,
    /id=\{consequenceId\}[\s\S]*?\{consequence\}/,
    "the sentence of consequence needs an id to be pointed at",
  );
  assert.match(
    prompt,
    /<Button[\s\S]*?aria-describedby=\{consequenceId\}[\s\S]*?type="submit"/,
    "the confirm button must describe itself with the consequence",
  );
  assert.match(prompt, /const consequenceId = useId\(\)/);
});

test("a confirmation prompt needs no dialog library, portal or focus trap", () => {
  const adminForms = FORMS;
  assert.equal(/createPortal|showModal|<dialog|role="alertdialog"/.test(adminForms), false);
  // Protect this inline prompt without freezing dependencies used by other UI.
  const prompt = sectionOf(adminForms, "function ConfirmationPrompt");
  assert.match(prompt, /<div\s+role="group"/);
  assert.equal(
    /<(?!Button\b)[A-Z]/.test(prompt.slice(prompt.indexOf("return ("))),
    false,
    "the inline prompt must use native elements and shared buttons",
  );
});

// ---------------------------------------------------------------------------
// G5 — retired issuance preserves legacy invitation management
// ---------------------------------------------------------------------------

test("the retired invitation page preserves pending details and revoke without offering issuance", async () => {
  const require = createRequire(new URL("../../../package.json", import.meta.url));
  const React = require("react");
  const { renderToReadableStream } = require("react-dom/server");
  const invitation = {
    id: "legacy-invitation", targetEmail: "legacy@example.test", targetRole: "owner",
    createdAt: "2026-10-20T10:00:00Z", expiresAt: "2026-10-27T10:00:00Z",
  };
  const workspace = {
    organization: { id: "organization", name: "Legacy gym", slug: "legacy-gym", status: "provisioning", timezone: "Africa/Casablanca" },
    sites: [], readiness: { siteCount: 0, activeOwnerCount: 0, ready: false, missing: ["site_required", "active_owner_required"] },
    invitations: [invitation], subscription: null,
  };
  const forms = new Proxy({}, {
    get: (_, name) => name === "RevokeOwnerInvitationForm"
      ? ({ organizationId, invitationId }) => React.createElement("button", { "data-organization": organizationId, "data-invitation": invitationId }, "Revoke invitation")
      : name === "OwnerInvitationForm"
        ? () => React.createElement("button", null, "Issue Owner invitation")
        : () => null,
  });
  const source = ts.transpileModule(readSource("page.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  new Function("require", "exports", source)((name) => {
    if (name === "react") return { ...React, cache: (fn) => fn };
    if (name === "react/jsx-runtime") return require(name);
    if (name === "next/link") return { __esModule: true, default: ({ children, ...props }) => React.createElement("a", props, children) };
    if (name === "next/navigation") return { notFound: () => { throw new Error("Unexpected not found"); } };
    if (name === "@/lib/api/admin") return { ...admin, loadAdminOrganizationWorkspace: async () => ({ kind: "loaded", workspace }) };
    if (name === "@/components/ui/link-styles") return { outlinedLinkClass: "" };
    if (name === "@/lib/api/workspace-bootstrap") return { SESSION_INVALIDATED_REAUTH_PATH: "/login?reauth=1" };
    if (name === "./_components/first-owner-data") {
      return { getFirstOwner: async () => ({ status: "not_started", failureCode: null, deliveryStatus: null }) };
    }
    if (/^\.\/_components\/.*-forms?$/.test(name)) return forms;
    if (name.endsWith("workspace-sections")) return { WORKSPACE_SECTIONS };
    if (name.endsWith("subscription-section")) return { SubscriptionDetails: () => null };
    if (name.endsWith("admin-badge")) return { LifecycleStatusBadge: () => null, ReadinessBadge: () => null };
    if (name.endsWith("section-nav")) return { SectionNav: () => null };
    throw new Error(`Unexpected page dependency: ${name}`);
  }, exports);
  const render = async () => {
    const page = await exports.default({ params: Promise.resolve({ organizationId: "organization" }) });
    const stream = await renderToReadableStream(page);
    await stream.allReady;
    return new Response(stream).text();
  };
  const html = await render();
  assert.match(html, /Subscription data is unavailable/);
  assert.match(html, /New Owner invitations are retired/);
  assert.match(html, /Outstanding legacy invitations remain valid until their existing expiry/);
  assert.match(html, /legacy@example.test/);
  assert.match(html, /2026-10-20 10:00 UTC/);
  assert.match(html, /2026-10-27 10:00 UTC/);
  assert.match(html, /data-organization="organization" data-invitation="legacy-invitation">Revoke invitation/);
  assert.doesNotMatch(html, /Issue Owner invitation|Replace Owner invitation|Copy invitation link/);
  workspace.invitations = [];
  const empty = await render();
  assert.match(empty, /New Owner invitations are retired/);
  assert.doesNotMatch(empty, /legacy@example.test|Revoke invitation|Pending invitations/);
});

// ---------------------------------------------------------------------------
// Existing behaviour that must not regress
// ---------------------------------------------------------------------------

test("a 404 and an unavailable response stay distinct states", () => {
  const page = code("page.tsx");
  assert.match(page, /if \(state\.kind === "not_found"\) notFound\(\)/);
  assert.match(page, /if \(state\.kind === "unavailable"\) \{/);
  assert.match(page, /<UnavailableState message=\{state\.message\} \/>/);
  // The unavailable state is a service problem, not a 403 / no-access redirect.
  const unavailable = sectionOf(page, "function UnavailableState");
  assert.match(unavailable, /role="alert"/);
  assert.equal(/no-access/.test(page), false, "an outage must never render a denial");
});

test("readiness is never recomputed in the browser", () => {
  const page = code("page.tsx");
  // The page forwards the API's own `ready` and the API's own command list.
  assert.match(page, /describeAdminSetupState\(readiness\)/);
  assert.match(page, /adminLifecycleCommands\(status\)/);
  assert.match(page, /command === "activate" &&\s*\n?\s*!canRequestAdminActivation\(status, readiness\)/);
  // No second lifecycle transition table, and no invented reactivate command.
  assert.equal(/reactivate/i.test(page), false);
  assert.equal(/status === "active" \?/.test(page), false);
});

test("readiness-false disables activate and readiness-true enables it", () => {
  const notReady = {
    siteCount: 0,
    activeOwnerCount: 0,
    ready: false,
    missing: ["site_required", "active_owner_required"],
  };
  const ready = { siteCount: 1, activeOwnerCount: 1, ready: true, missing: [] };

  for (const status of ["provisioning", "suspended"]) {
    assert.equal(canRequestAdminActivation(status, notReady), false);
    assert.equal(canRequestAdminActivation(status, ready), true);
  }
  // An active organization is offered suspension, never activation — the command
  // list is the API's, so there is no browser-side transition to invent.
  assert.deepEqual(adminLifecycleCommands("active"), ["suspend"]);
  assert.deepEqual(adminLifecycleCommands("provisioning"), ["activate"]);
  assert.deepEqual(adminLifecycleCommands("suspended"), ["activate"]);
  for (const status of ["provisioning", "suspended", "active"]) {
    assert.equal(
      canRequestAdminActivation(status, ready),
      status !== "active",
      `${status} activation must follow the API's own rule`,
    );
  }
});

// ---------------------------------------------------------------------------
// G6 — no horizontal overflow at narrow widths
// ---------------------------------------------------------------------------

test("the workspace grid can shrink, so it cannot overflow at 375px or 768px", () => {
  const page = code("page.tsx");

  // Grid children default to `min-width: auto`, which lets a wide descendant
  // push the column past the viewport. Every track and column is pinned to 0.
  assert.match(page, /className="mt-8 grid min-w-0 gap-6 xl:grid-cols-\[minmax\(0,1\.4fr\)_minmax\(300px,0\.8fr\)\]"/);
  assert.match(page, /<div className="min-w-0 space-y-6">/);
  assert.match(page, /<aside className="min-w-0 space-y-6">/);

  // The fixed 300px floor only applies from xl up, where the container is at
  // least 1152px wide, so it can never be the thing that overflows a phone.
  const grid = page.slice(page.indexOf("xl:grid-cols-"));
  assert.match(grid.slice(0, 40), /xl:grid-cols-/);

  // No hard pixel width anywhere on this page.
  assert.equal(/min-w-\[\d+px\]|w-\[\d+px\]/.test(page), false);
});

test("the site forms use shrinkable tracks, so they stay usable on mobile", () => {
  // A bare `1fr` track has an `auto` minimum, which an `<input>`'s intrinsic
  // width can blow past; `minmax(0, 1fr)` is what keeps the form inside the card.
  assert.equal(
    (FORMS.match(/grid-cols-\[1fr_1fr_auto\]/g) ?? []).length,
    0,
    "no Admin site form may use an unshrinkable grid track",
  );
  assert.equal(
    (FORMS.match(/grid-cols-\[minmax\(0,1fr\)_minmax\(0,1fr\)_auto\]/g) ?? []).length,
    2,
    "both site forms need shrinkable tracks",
  );
  // Text that can be long must be allowed to wrap rather than widen the card.
  assert.match(code("page.tsx"), /break-all font-medium/);
});

function loadAdminModule(path, modules) {
  const require = createRequire(new URL("../../../package.json", import.meta.url));
  const source = ts.transpileModule(readFileSync(new URL(path, DETAIL_DIR), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("require", "exports", source)((name) => {
    if (name === "react" || name === "react/jsx-runtime") return require(name);
    if (Object.hasOwn(modules, name)) return modules[name];
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports;
}

test("administrator saves send a zone only when it changed and report a refusal on its field", async () => {
  const sent = [];
  let failure = null;
  const save = async (...args) => {
    sent.push(args.at(-1));
    if (failure) throw failure;
  };
  const actions = loadAdminModule("../../actions.ts", {
    "next/cache": { revalidatePath: () => {} },
    "next/navigation": { redirect: (path) => { throw new Error(`redirect:${path}`); } },
    "@/lib/api/admin": { ...admin, updateAdminOrganization: save, updateAdminSite: save, createAdminSite: save },
    "./organizations/_components/organization-directory.ts": { organizationDetailHref: (id) => `/admin/organizations/${id}` },
    "./organizations/_components/create-organization-fields.ts": createFields,
  });
  const form = (timezone) => {
    const data = new FormData();
    data.set("name", "North");
    data.set("timezone", timezone);
    return data;
  };
  const state = { error: null };
  const onField = { error: null, timezoneError: createFields.TIMEZONE_ERROR_MESSAGE };
  const editSite = (current, next) => actions.updateSiteAction("org", "site", current, state, form(next));
  const editOrganization = (current, next) => actions.updateOrganizationAction("org", current, state, form(next));
  const addSite = (next) => actions.createSiteAction("org", state, form(next));

  await assert.rejects(editSite("+01:00", "+01:00"), /redirect:/);
  await assert.rejects(editOrganization("Africa/casablanca", "Africa/casablanca"), /redirect:/);
  await assert.rejects(editSite("+01:00", "Africa/Casablanca"), /redirect:/);
  await assert.rejects(addSite(""), /redirect:/);
  assert.deepEqual(sent.map((body) => body.timezone), [undefined, undefined, "Africa/Casablanca", undefined]);

  sent.length = 0;
  assert.deepEqual(await editSite("Africa/Casablanca", "+01:00"), onField);
  assert.deepEqual(await editOrganization("Africa/Casablanca", "  "), onField);
  assert.deepEqual(await addSite("+0100"), onField);
  assert.equal(sent.length, 0, "a zone refused by the form never reaches the API");

  failure = new admin.AdminApiError("refused", 400, createFields.TIMEZONE_ERROR_CODE);
  assert.deepEqual(await editSite("Africa/Casablanca", "Africa/casablanca"), onField);
  assert.deepEqual(await editOrganization("Africa/Casablanca", "Africa/casablanca"), onField);
  assert.deepEqual(await addSite(""), onField);

  failure = new admin.AdminApiError("refused", 400);
  assert.deepEqual(await addSite("Europe/Paris"), { error: admin.adminApiErrorMessage(failure) });
});

test("a refused zone is linked to its field and marks it invalid", () => {
  const require = createRequire(new URL("../../../package.json", import.meta.url));
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { AdminTimeZoneField } = loadAdminModule("_components/form-controls.tsx", {
    "@/components/ui/button": { Button: "button" },
    "@/components/time-zone-combobox": {
      TimeZoneCombobox: ({ defaultValue, error, errorKey }) => React.createElement(
        "div",
        { "data-default": defaultValue, "data-error": error ?? "", "data-error-key": errorKey ?? "" },
      ),
    },
  });
  const render = (state) => renderToStaticMarkup(
    React.createElement(AdminTimeZoneField, {
      state,
      defaultValue: "+01:00",
      error: state.timezoneError,
      errorKey: 2,
      required: true,
    }),
  );

  const refused = render({ error: null, timezoneError: createFields.TIMEZONE_ERROR_MESSAGE });
  assert.ok(refused.includes(`data-error="${createFields.TIMEZONE_ERROR_MESSAGE}"`), "the refusal reaches the time zone list");
  assert.match(refused, /data-error-key="2"/);
  assert.match(refused, /data-default="\+01:00"/, "a stored legacy zone stays selected");
  assert.match(render({ error: null }), /data-error=""/);
});

test("the page never rebuilds transport, auth or header logic", () => {
  const page = code("page.tsx");
  for (const forbidden of [
    /(?<![.\w])fetch\s*\(/,
    /Authorization/,
    /GYMTRACK_API_PROTECTION_BYPASS_SECRET/,
    /process\.env/,
    /from "@\/lib\/auth/,
    /createClient/,
  ]) {
    assert.equal(forbidden.test(page), false, `the detail page must not contain ${forbidden}`);
  }
});

/** Everything from `marker` up to the next top-level `export function`/`function`. */
function sectionOf(source, marker) {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `missing section: ${marker}`);
  const rest = source.slice(start + marker.length);
  const end = rest.search(/\n(?:export )?function |\nconst [A-Z]/);
  return end === -1 ? rest : rest.slice(0, end);
}
