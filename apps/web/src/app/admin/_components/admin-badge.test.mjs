import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  ADMIN_BADGE_CLASS,
  badgeToneClassName,
  lifecycleBadge,
  lifecycleStatusTone,
  readinessBadge,
} from "./admin-badge-tone.ts";
import { formatAdminLifecycleStatus } from "../../../lib/api/admin.ts";

/**
 * The one Admin badge vocabulary (GYM-32, G2).
 *
 * The badge used to exist twice — a bordered, glyph-carrying pill on the
 * organizations list and a bare tone-coloured span on the organization page —
 * so the same lifecycle status read differently depending on where the Admin
 * happened to be. These tests hold the single vocabulary in place: one source of
 * truth, one shape, and a lifecycle status that is legible with the colour
 * removed and identical on both surfaces.
 *
 * No network, no React renderer: the decisions are pure, and the markup is
 * guarded as a source fact.
 */

const COMPONENTS_DIR = fileURLToPath(new URL("./", import.meta.url));

function readSource(relativePath) {
  return readFileSync(new URL(relativePath, `file://${COMPONENTS_DIR}`), "utf8");
}

/** Strip comments so a module may document the rules it is held to. */
function code(relativePath) {
  return readSource(relativePath).replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

const STATUSES = ["provisioning", "active", "suspended"];

// ---------------------------------------------------------------------------
// The vocabulary is total and complete
// ---------------------------------------------------------------------------

test("every lifecycle status has a badge with a word, a glyph and a meaning", () => {
  for (const status of STATUSES) {
    const badge = lifecycleBadge(status);
    assert.ok(badge.label.length > 0, `${status} must be spelled out`);
    assert.ok(badge.glyph.length > 0, `${badge.label} needs a non-colour glyph`);
    assert.ok(badge.description.length > 0, `${badge.label} needs a plain-language meaning`);
  }
});

test("the badge word is the canonical status word, so it cannot drift from the API", () => {
  for (const status of STATUSES) {
    assert.equal(
      lifecycleBadge(status).label,
      formatAdminLifecycleStatus(status),
      `${status} must use the canonical lifecycle word`,
    );
  }
});

test("the three statuses stay distinguishable with the colour removed", () => {
  const badges = STATUSES.map(lifecycleBadge);
  assert.equal(new Set(badges.map((badge) => badge.label)).size, 3);
  assert.equal(new Set(badges.map((badge) => badge.glyph)).size, 3);
  assert.equal(new Set(badges.map((badge) => badge.tone)).size, 3);
});

test("the tones are the lifecycle rules the Admin surface documents", () => {
  assert.deepEqual(
    Object.fromEntries(STATUSES.map((status) => [status, lifecycleStatusTone(status)])),
    { provisioning: "caution", active: "positive", suspended: "critical" },
  );
  // The tone a caller reads is the tone the badge renders.
  for (const status of STATUSES) {
    assert.equal(lifecycleStatusTone(status), lifecycleBadge(status).tone);
  }
});

// ---------------------------------------------------------------------------
// One shape, one visual language
// ---------------------------------------------------------------------------

test("each tone is a complete border/background/text triple", () => {
  const tones = STATUSES.map((status) => lifecycleBadge(status).tone);
  const classes = new Set(tones.map(badgeToneClassName));

  assert.equal(classes.size, 3, "each lifecycle tone needs its own visual");
  for (const className of classes) {
    assert.match(className, /^border-\S+ bg-\S+ text-\S+$/);
  }
  // Dark surfaces only, with the segment's existing accents.
  for (const className of classes) {
    assert.match(
      className,
      /(emerald|amber|rose|slate)-/,
      "badges stay on the dark palette with the existing accents",
    );
  }
});

test("the badge shape is shared, so the outline never shifts between surfaces", () => {
  assert.match(ADMIN_BADGE_CLASS, /rounded-full/);
  assert.match(ADMIN_BADGE_CLASS, /\bborder\b/, "the shared shape owns the border");
  assert.match(ADMIN_BADGE_CLASS, /gap-/, "the glyph sits beside the word");
});

test("an Admin badge and a staff status pill are the same component, not two", () => {
  // The Admin and staff halves were built separately and had drifted: different
  // padding, different letter case, and a border/text shade apart on every tone.
  // One word for one state has to look like one word wherever it is rendered, so
  // both halves are held to the same shape and the same palette from here on.
  const staffPill = readFileSync(
    fileURLToPath(new URL("../../../components/status.tsx", import.meta.url)),
    "utf8",
  );

  const shape = staffPill.match(
    /className=\{`inline-flex[^`]*\$\{TONE_PILL_CLASS\[tone\]\}`\}/,
  );
  assert.ok(shape, "the staff StatusPill draws one shared shape");

  // Compare the shape tokens that decide how a pill looks, not the whole string:
  // the Admin shape additionally carries a gap for the lifecycle glyph.
  const tokens = (value) =>
    value
      .replace(/`[^`]*`|\$\{[^}]*\}|TONE_PILL_CLASS\[tone\]|tone\]/g, " ")
      .split(/\s+/)
      .filter(Boolean)
      .sort();

  assert.deepEqual(
    tokens(ADMIN_BADGE_CLASS).filter((token) => !token.startsWith("gap-")),
    tokens(shape[0].slice(shape[0].indexOf("inline-flex"), -2)).filter(
      (token) => !token.startsWith("gap-"),
    ),
    "both halves must draw the same pill shape",
  );

  // And every tone a status can take must resolve to the same triple on both sides.
  const staffTones = new Map(
    [...staffPill.matchAll(/(\w+):\s*"(border-\S+ bg-\S+ text-\S+)"/g)].map((m) => [
      m[1],
      m[2],
    ]),
  );
  assert.ok(staffTones.has("neutral") && staffTones.has("positive"));
  assert.equal(badgeToneClassName("neutral"), staffTones.get("neutral"));
  assert.equal(badgeToneClassName("positive"), staffTones.get("positive"));
  assert.equal(badgeToneClassName("caution"), staffTones.get("caution"));
  assert.equal(badgeToneClassName("critical"), staffTones.get("critical"));
});

test("a passing readiness badge and a passing status badge look the same", () => {
  assert.deepEqual(readinessBadge(true), { tone: "positive", label: "Ready" });
  assert.deepEqual(readinessBadge(false), { tone: "caution", label: "Needs setup" });
  assert.equal(
    badgeToneClassName(readinessBadge(true).tone),
    badgeToneClassName(lifecycleStatusTone("active")),
  );
});

// ---------------------------------------------------------------------------
// The markup keeps its accessibility properties
// ---------------------------------------------------------------------------

test("one span shape renders every badge", () => {
  const badge = code("admin-badge.tsx");

  assert.match(badge, /<span className=\{`\$\{ADMIN_BADGE_CLASS\}/);
  assert.equal(
    (badge.match(/<span className=\{?`?\$\{ADMIN_BADGE_CLASS\}/g) ?? []).length,
    1,
    "the pill is drawn once; the wrappers add no pill of their own",
  );
  assert.equal(
    (badge.match(/<AdminBadge[\s>]/g) ?? []).length,
    2,
    "both badges must go through the one shared shape",
  );
  assert.equal(
    (badge.match(/badgeToneClassName\(/g) ?? []).length,
    1,
    "the tone is applied in exactly one place",
  );
});

test("the word is rendered, and colour is never the only signal", () => {
  const badge = code("admin-badge.tsx");
  const wrapper = badge.slice(badge.indexOf("export function LifecycleStatusBadge"));

  // The word is the badge's content, not a CSS class or a background.
  assert.match(wrapper, /<AdminBadge[^>]*>[\s\S]*?\{badge\.label\}/);
  assert.equal(/text-(emerald|amber|rose|slate)-\d+">\{badge\.label\}/.test(wrapper), false);
  // A second, non-colour cue: a glyph, plus the plain meaning for a screen reader.
  assert.match(badge, /aria-hidden="true"/, "the glyph is a visual cue, not a third spoken word");
  assert.match(badge, /className="sr-only"/, "the meaning is spoken, not only hovered");
  assert.match(badge, /glyph=\{badge\.glyph\} description=\{badge\.description\}/);
});

test("the badge carries one description, not a tooltip and a screen-reader copy", () => {
  const badge = code("admin-badge.tsx");

  // It used to render the same sentence twice: as a `title` tooltip for a mouse
  // user and as `sr-only` text for a screen reader. That duplicated the sentence
  // and still left a keyboard user — who never hovers — with only the status word.
  assert.equal(
    /title=\{description\}/.test(badge),
    false,
    "the description must not be repeated as a hover tooltip",
  );
  assert.equal(
    /<span className=\{`\$\{ADMIN_BADGE_CLASS\}[^`]*`\}[^>]*\btitle=/.test(badge),
    false,
    "the badge element itself must carry no title",
  );
  // Exactly one description per badge, rendered once.
  assert.equal((badge.match(/<span className="sr-only">/g) ?? []).length, 1);
});

test("the badge module never reaches the server transport", () => {
  for (const file of ["admin-badge-tone.ts", "admin-badge.tsx"]) {
    const source = readSource(file);
    assert.equal(
      /^import (?!type ).*from "@\/lib\/api\/admin";$/m.test(source),
      false,
      `${file} must import the Admin API types only, never its values`,
    );
    assert.equal(
      /from "@\/lib\/api\/(server-api|auth|admin-invitation-link)"/.test(source),
      false,
      `${file} must not pull a server-only module into the browser`,
    );
  }
  // Both Admin surfaces draw this same badge: the list and the detail page.
  const table = readFileSync(
    fileURLToPath(new URL("../organizations/_components/organization-directory-table.tsx", import.meta.url)),
    "utf8",
  );
  const page = readFileSync(
    fileURLToPath(new URL("../organizations/[organizationId]/page.tsx", import.meta.url)),
    "utf8",
  );
  for (const [name, source] of Object.entries({ table, page })) {
    assert.match(
      source,
      /from "\.\.\/\.\.\/_components\/admin-badge"/,
      `${name} must render the shared Admin badge`,
    );
    assert.match(source, /<LifecycleStatusBadge status=\{/, `${name} must show the lifecycle badge`);
  }
  // The list's own badge module is gone: one vocabulary, not two.
  assert.equal(
    existsSync(
      fileURLToPath(new URL("../organizations/_components/lifecycle-badge.tsx", import.meta.url)),
    ),
    false,
    "a second badge implementation must not come back",
  );
  assert.equal(
    existsSync(
      fileURLToPath(
        new URL("../organizations/[organizationId]/_components/badge-tone.ts", import.meta.url),
      ),
    ),
    false,
    "the detail route must not keep a private copy of the badge vocabulary",
  );
});