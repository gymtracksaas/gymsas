import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Structural guards for the GYM-76 public Book a Demo journey.
 *
 * These prove the file/module-level properties a refactor could silently
 * break: the public page links to the request journey instead of public
 * signup, no client bundle can reach the server-only relay or its secret, and
 * the anonymous relay never constructs an identity header.
 */

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const FILES = walk(SRC).map((path) => ({
  rel: relative(SRC, path).replaceAll("\\", "/"),
  text: readFileSync(path, "utf8"),
}));

const codeFiles = FILES.filter(
  (file) => /\.(ts|tsx)$/.test(file.rel) && !file.rel.endsWith(".d.ts"),
);
const clientFiles = codeFiles.filter((file) => /^\s*["']use client["']/.test(file.text));

function read(rel) {
  const file = FILES.find((candidate) => candidate.rel === rel);
  assert.ok(file, `missing ${rel}`);
  return file.text;
}

test("the public homepage points at the request journey, not public signup", () => {
  const home = read("app/page.tsx");
  assert.match(home, /href="\/book-demo"/);
  assert.equal(home.includes('href="/signup"'), false);
  assert.match(home, /Demander une démo/);
});

test("the demo page and form are reachable, labelled and client-scoped", () => {
  const page = read("app/book-demo/page.tsx");
  assert.match(page, /BookDemoForm/);
  assert.match(page, /<h1/);
  assert.match(page, /DEMO_REQUEST_PAGE_COPY\.title/);

  const form = read("app/book-demo/book-demo-form.tsx");
  assert.match(form, /^\s*"use client"/);
  assert.match(form, /htmlFor=\{spec\.id\}/);
  assert.match(form, /aria-invalid=/);
  assert.match(form, /role="alert"/);
  assert.match(form, /role="status"/);
  assert.match(form, /\/book-demo\/submit/);
});

test("client components never import the server relay or its secret", () => {
  for (const file of clientFiles) {
    for (const forbidden of [
      "server-api",
      "lib/api/demo-request",
      "DEMO_REQUEST_RELAY_SECRET",
      "x-vercel-protection-bypass",
      "GYMTRACK_API_PROTECTION_BYPASS_SECRET",
      "Authorization",
    ]) {
      assert.equal(
        file.text.includes(forbidden),
        false,
        `${file.rel} must not reference ${forbidden}`,
      );
    }
  }
});

test("the relay is server-only, anonymous and bounded", () => {
  const relay = read("lib/api/demo-request.ts");
  assert.equal(/^\s*["']use client["']/.test(relay), false);
  assert.equal(/headers\["Authorization"\]/.test(relay), false);
  assert.equal(/"Authorization"\s*:/.test(relay), false);

  const readers = codeFiles.filter((file) =>
    file.text.includes("DEMO_REQUEST_RELAY_SECRET"),
  );
  assert.deepEqual(
    readers.map((file) => file.rel),
    ["lib/api/demo-request.ts"],
    "the relay secret has exactly one owning module",
  );

  const route = read("app/book-demo/submit/route.ts");
  assert.match(route, /idempotency-key/);
  assert.equal(route.includes("Authorization"), false);
  assert.match(route, /cache-control/);
});
