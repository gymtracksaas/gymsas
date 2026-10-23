#!/usr/bin/env node
import { globSync, statSync } from "node:fs";
import { resolve } from "node:path";

const patterns = process.argv.slice(2);
if (patterns.length === 0) {
  console.error("require-test-files: supply at least one test-file glob");
  process.exit(2);
}

// This preflight proves only that the combined selection currently contains at
// least one inspectable regular file. It does not prove every glob matched,
// count assertions, or prove coverage. A later runner performs fresh discovery,
// so it may not surface the same path that vanished here.
const matches = new Set();
let failed = false;

function report(path, error) {
  const code = error?.code ? ` (${error.code})` : "";
  console.error(
    `require-test-files: cannot inspect ${path}${code}: ${error?.message ?? error}`,
  );
  failed = true;
}

for (const pattern of patterns) {
  let files;
  try {
    files = globSync(pattern, { cwd: process.cwd() });
  } catch (error) {
    report(pattern, error);
    continue;
  }

  for (const file of files) {
    const absolute = resolve(file);
    let info;
    try {
      info = statSync(absolute);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") {
        console.error(
          `require-test-files: matched path disappeared during preflight (${error.code}): ${absolute}`,
        );
        failed = true;
        continue;
      }
      report(absolute, error);
      continue;
    }
    if (info.isFile()) {
      matches.add(absolute);
    }
  }
}

if (failed) {
  process.exit(1);
}

if (matches.size === 0) {
  console.error(
    `require-test-files: no test files matched: ${patterns.join(" ")}`,
  );
  process.exit(1);
}

console.error(`require-test-files: ${matches.size} test file(s) matched`);
