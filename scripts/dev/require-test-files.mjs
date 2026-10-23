#!/usr/bin/env node
import { globSync, statSync } from "node:fs";
import { resolve } from "node:path";

const patterns = process.argv.slice(2);
if (patterns.length === 0) {
  console.error("require-test-files: supply at least one test-file glob");
  process.exit(2);
}

const matches = new Set();
for (const pattern of patterns) {
  for (const file of globSync(pattern, { cwd: process.cwd() })) {
    try {
      if (statSync(resolve(file)).isFile()) {
        matches.add(resolve(file));
      }
    } catch {
      // A matched path can disappear during a concurrent edit; let the runner
      // report it rather than treating the whole selection as empty.
    }
  }
}

if (matches.size === 0) {
  console.error(
    `require-test-files: no test files matched: ${patterns.join(" ")}`,
  );
  process.exit(1);
}

console.error(`require-test-files: ${matches.size} test file(s) matched`);
