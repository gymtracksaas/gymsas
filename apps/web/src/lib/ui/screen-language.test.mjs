import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "../../../../../scripts/dev/ts-api.mjs";

const WEB_SRC = fileURLToPath(new URL("../../", import.meta.url));
const FRENCH = ["app/", "components/", "lib/ui/", "lib/auth/", "lib/invitations/"];
const ENGLISH = [
  "app/admin/",
  "app/dashboard/_components/member-message/english.ts",
  "components/time-zone-combobox.tsx",
  "components/theme-switch.tsx",
  "components/workspace-error.tsx",
];
const RESERVED_ROLE_NAMES = /« (?:Owner|platform_admin) »/g;
const FORBIDDEN = /(?<![\p{L}\d])(?:the|your|this|you|with|for|from|and|are|is|not|cannot|unavailable|members?|memberships?|staff|owner|roles|search|save|saving|saved|add|create|edit|view|open|close|cancel|clear|back|loading|showing|phone|name|expired|expiring|overdue|upcoming|suspended|cancelled|today|week|months?|cash|receipt|register|dashboard|log out|sign in|switch|account|retry|try again|workspace|choose|enter|check|price|amount|payment|renewal|discard|keep|next|previous|quick|confirm|reload|breadcrumb|sidebar|organizations?|passwords?|email|access|time zones?|please|again|allow|disable|available|required|created|updated)(?![\p{L}\d])/iu;
const KEYBOARD_KEYS = new Set(["Enter", "Escape", "Tab"]);

function isShown(text) {
  const value = text.trim();
  if (KEYBOARD_KEYS.has(value) || /^[/?&[]/.test(value)) return false;
  return /\s/.test(value)
    ? !/^[a-z0-9:[\]\-/. _%()&>*=,!']+$/.test(value)
    : /^\p{Lu}[\p{Ll}’]+[.…:?!]?$/u.test(value);
}

function englishTexts(source, file) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = [];
  const report = (node, raw) => {
    const text = raw.replace(/<[^>]*>/g, " ");
    if (FORBIDDEN.test(text.replace(RESERVED_ROLE_NAMES, ""))) found.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1} ${text.replace(/\s+/g, " ").trim()}`);
  };
  (function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isPropertyAssignment(node)) return visit(node.initializer);
    if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && /Error$/.test(node.expression.getText(tree))) return;
    if (ts.isJsxText(node)) report(node, node.text);
    else if (ts.isStringLiteralLike(node) && isShown(node.text)) report(node, node.text);
    else if (ts.isTemplateExpression(node)) {
      const text = [node.head, ...node.templateSpans.map((span) => span.literal)].map((part) => part.text).join(" ");
      if (isShown(text)) report(node, text);
    }
    ts.forEachChild(node, visit);
  })(tree);
  return found;
}

test("the scan reports English text in markup, attributes, constants and templates", () => {
  const source = `const label = "Members"; const hint = \`Showing \${count} of \${total}\`;
    export const Screen = () => <a href="/dashboard/members?view=expired" aria-label="Clear search">Back to list</a>;`;
  assert.deepEqual(englishTexts(source, "sample.tsx"), [
    "sample.tsx:1 Members",
    "sample.tsx:1 Showing of",
    "sample.tsx:2 Clear search",
    "sample.tsx:2 Back to list",
  ]);
  assert.deepEqual(englishTexts(`export const Screen = () => <p title="Téléphone">Paiement confirmé</p>;`, "sample.tsx"), []);
  assert.deepEqual(englishTexts(`const groups = { "Membership plans": "Formules" }; const hint = "« Owner » est réservé.";`, "sample.ts"), []);
  assert.deepEqual(englishTexts(`const copy = { title: "Forgot password?" };`, "sample.ts"), ["sample.ts:1 Forgot password?"]);
});

function gymScreenFiles() {
  return readdirSync(WEB_SRC, { recursive: true }).filter((file) =>
    /\.tsx?$/.test(file) && FRENCH.some((path) => file.startsWith(path)) && !ENGLISH.some((path) => file.startsWith(path)));
}

test("every screen outside the administration contains no English text", () => {
  const files = gymScreenFiles();
  for (const path of [...FRENCH, ...ENGLISH]) assert.ok(existsSync(`${WEB_SRC}${path}`), `${path} is missing`);
  for (const file of ["app/dashboard/members/page.tsx", "app/dashboard/roles/page.tsx", "app/login/page.tsx", "app/global-error.tsx", "lib/auth/callback-flow.ts"]) {
    assert.ok(files.includes(file), `${file} is not checked`);
  }
  assert.deepEqual(files.flatMap((file) => englishTexts(readFileSync(`${WEB_SRC}${file}`, "utf8"), file)), []);
});

test("a message about the open gym says salle, not organisation", () => {
  const wrongWord = /(?:votre|cette|de l’|dans l’) ?organisation(?![\p{L}])/iu;
  assert.match("Seul le propriétaire de l’organisation peut consulter la caisse.", wrongWord);
  assert.doesNotMatch("Choisissez une organisation. Changer d’organisation. Organisation et accès", wrongWord);
  assert.deepEqual(gymScreenFiles().filter((file) => wrongWord.test(readFileSync(`${WEB_SRC}${file}`, "utf8"))), []);
});
