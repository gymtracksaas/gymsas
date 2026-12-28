import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const validator = join(root, "scripts/ci/validate-customer-openapi.py");
const specs = [
  "docs/customer-domain-api-contract.yaml",
  "docs/payment-periods-api.yaml",
  "docs/demo-requests-api.yaml",
  "docs/admin-organizations-api.yaml",
  "docs/password-recovery-api.yaml",
  "docs/profile-photos-api.yaml",
  "docs/member-imports-api.yaml",
];

function run(files) {
  return spawnSync("python3", [validator, ...files], {
    cwd: root,
    encoding: "utf8",
  });
}

test("check:contract base validation covers all tracked specs", () => {
  const result = run(specs);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  for (const spec of specs) assert.match(result.stdout, new RegExp(spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(result.stdout, /OpenAPI validation PASSED/);
});

test("a tracked spec name cannot redirect the validator through a symbolic link", {
  skip: process.platform === "win32",
}, () => {
  const directory = mkdtempSync(join(tmpdir(), "gymtrack-openapi-"));
  try {
    const file = join(directory, "payment-periods-api.yaml");
    symlinkSync(join(root, specs[1]), file);
    const result = run([file]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /could not read OpenAPI document/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("base validation rejects an unresolved unquoted $ref in a non-customer spec", () => {
  const directory = mkdtempSync(join(tmpdir(), "gymtrack-openapi-"));
  try {
    const original = readFileSync(join(root, specs[1]), "utf8");
    const broken = original.replace(
      "        state: {$ref: '#/components/schemas/State'}",
      "        state:\n          $ref: ./payment-periods-api.yaml#/components/schemas/NoSuchState",
    );
    assert.notEqual(broken, original, "fixture must change a real ref");
    const file = join(directory, "payment-periods-api.yaml");
    writeFileSync(file, broken);
    const result = run([file]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /unresolved \$ref: \.\/payment-periods-api\.yaml#\/components\/schemas\/NoSuchState/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("frozen customer-domain assertions still run after the base checks", () => {
  const directory = mkdtempSync(join(tmpdir(), "gymtrack-openapi-"));
  try {
    const original = readFileSync(join(root, specs[0]), "utf8");
    const changed = original.replace(
      "SearchTerm:\n      type: string\n      maxLength: 100",
      "SearchTerm:\n      type: string\n      maxLength: 50",
    );
    assert.notEqual(changed, original, "fixture must change a real assertion target");
    const file = join(directory, "customer-domain-api-contract.yaml");
    writeFileSync(file, changed);
    const result = run([file]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /search term maxLength must be 100/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
