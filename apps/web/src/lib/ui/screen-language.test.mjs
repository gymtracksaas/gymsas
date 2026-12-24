import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const WEB_SRC = fileURLToPath(new URL("../../", import.meta.url));
const FRENCH = ["app/dashboard/", "components/", "lib/ui/"];
const ENGLISH = [
  "app/dashboard/staff/",
  "app/dashboard/roles/",
  "app/dashboard/sites/",
  "app/dashboard/@formDialog/(.)roles/",
  "app/dashboard/payments/pin-actions.ts",
  "app/dashboard/payments/pin-controls.tsx",
  "app/dashboard/payments/data.ts",
  "components/time-zone-combobox.tsx",
  "components/theme-switch.tsx",
  "components/workspace-error.tsx",
  "lib/ui/auth.ts",
  "lib/ui/invite.ts",
  "lib/ui/workspace.ts",
  "lib/ui/staff-shell.ts",
];
const FORBIDDEN = /(?<![\p{L}\d])(?:the|your|this|you|with|for|from|and|are|is|not|cannot|unavailable|members?|memberships?|staff|owner|roles|search|save|saving|saved|add|create|edit|view|open|close|cancel|clear|back|loading|showing|phone|name|expired|expiring|overdue|upcoming|suspended|cancelled|today|week|months?|cash|receipt|register|dashboard|log out|sign in|switch|account|retry|try again|workspace|choose|enter|check|price|amount|payment|renewal|discard|keep|next|previous|quick|confirm|reload|breadcrumb|sidebar)(?![\p{L}\d])/iu;
const KEYBOARD_KEYS = new Set(["Enter", "Escape", "Tab"]);

function isShown(text) {
  const value = text.trim();
  if (KEYBOARD_KEYS.has(value) || /^[/?&]/.test(value)) return false;
  return /\s/.test(value)
    ? !/^[a-z0-9:[\]\-/. _%()&>*=,!']+$/.test(value)
    : /^\p{Lu}[\p{Ll}’]+[.…:?!]?$/u.test(value);
}

function englishTexts(source, file) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = [];
  const report = (node, text) => {
    if (FORBIDDEN.test(text)) found.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1} ${text.replace(/\s+/g, " ").trim()}`);
  };
  (function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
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
});

test("daily gym screens contain no English text", () => {
  const files = readdirSync(WEB_SRC, { recursive: true }).filter((file) =>
    /\.tsx?$/.test(file) && FRENCH.some((path) => file.startsWith(path)) && !ENGLISH.some((path) => file.startsWith(path)));
  for (const path of [...FRENCH, ...ENGLISH]) assert.ok(existsSync(`${WEB_SRC}${path}`), `${path} is missing`);
  assert.ok(files.includes("app/dashboard/members/page.tsx") && files.includes("app/dashboard/plans/page.tsx"));
  assert.deepEqual(files.flatMap((file) => englishTexts(readFileSync(`${WEB_SRC}${file}`, "utf8"), file)), []);
});
