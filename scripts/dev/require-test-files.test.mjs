import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const sourceHelper = fileURLToPath(
  new URL("./require-test-files.mjs", import.meta.url),
);
const TIMEOUT_MS = 15_000;
const MAX_BUFFER = 1_000_000;
const WEB_PATTERNS = ["src/**/*.test.mjs"];
const DELIVERY_PATTERNS = [
  "scripts/tests/*.test.mjs",
  "scripts/db/*.test.mjs",
  "scripts/delivery/*.test.mjs",
  "scripts/ci/*.test.mjs",
  "scripts/dev/*.test.mjs",
];

function fixture(prefix = "gym-require-test-files-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const helper = join(root, "scripts", "dev", "require-test-files.mjs");
  mkdirSync(dirname(helper), { recursive: true });
  copyFileSync(sourceHelper, helper);
  return {
    root,
    helper,
    webRoot: join(root, "apps", "web"),
    write(path, text = "") {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
      return file;
    },
    mkdir(path) {
      const dir = join(root, path);
      mkdirSync(dir, { recursive: true });
      return dir;
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function runNode(args, cwd) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: TIMEOUT_MS,
    maxBuffer: MAX_BUFFER,
    windowsHide: true,
  });
  assert.equal(
    result.error,
    undefined,
    `subprocess failed before completion: ${result.error?.message}`,
  );
  assert.equal(
    typeof result.status,
    "number",
    `subprocess did not return a status (signal=${result.signal})`,
  );
  return result;
}

function runHelper(f, patterns = WEB_PATTERNS) {
  return runNode([f.helper, ...patterns], f.root);
}

function runWebChain(f) {
  const cwd = f.webRoot;
  const preflight = runNode(
    ["../../scripts/dev/require-test-files.mjs", ...WEB_PATTERNS],
    cwd,
  );
  if (preflight.status !== 0) {
    return preflight;
  }
  return runNode(["--experimental-strip-types", "--test", ...WEB_PATTERNS], cwd);
}

function runDeliveryChain(f) {
  const preflight = runNode(
    ["scripts/dev/require-test-files.mjs", ...DELIVERY_PATTERNS],
    f.root,
  );
  if (preflight.status !== 0) {
    return preflight;
  }
  return runNode(["--test", ...DELIVERY_PATTERNS], f.root);
}

function prepareWeb(f) {
  f.mkdir("apps/web/src");
}

function prepareDelivery(f) {
  for (const dir of [
    "scripts/tests",
    "scripts/db",
    "scripts/delivery",
    "scripts/ci",
    "scripts/dev",
  ]) {
    f.mkdir(dir);
  }
}

test("requires at least one pattern", () => {
  const f = fixture();
  try {
    const result = runHelper(f, []);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /supply at least one/);
  } finally {
    f.cleanup();
  }
});

test("web command chain rejects an empty selection", () => {
  const f = fixture();
  try {
    prepareWeb(f);
    const result = runWebChain(f);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no test files matched/);
  } finally {
    f.cleanup();
  }
});

test("delivery command chain rejects an empty selection", () => {
  const f = fixture();
  try {
    prepareDelivery(f);
    const result = runDeliveryChain(f);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no test files matched/);
  } finally {
    f.cleanup();
  }
});

test("web command chain passes with a matching regular file", () => {
  const f = fixture();
  try {
    prepareWeb(f);
    f.write("apps/web/src/example.test.mjs", "export {};\n");
    const result = runWebChain(f);
    assert.equal(result.status, 0);
  } finally {
    f.cleanup();
  }
});

test("matching files with no test definitions can still pass Node", () => {
  const f = fixture();
  try {
    prepareWeb(f);
    f.write("apps/web/src/no-tests.test.mjs", "export {};\n");
    const result = runWebChain(f);
    assert.equal(result.status, 0);
  } finally {
    f.cleanup();
  }
});

test("a directory with a test-like name does not count as a file", () => {
  const f = fixture();
  try {
    prepareWeb(f);
    f.mkdir("apps/web/src/directory.test.mjs");
    const result = runWebChain(f);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no test files matched/);
  } finally {
    f.cleanup();
  }
});

test("overlapping patterns are deduplicated", () => {
  const f = fixture();
  try {
    f.write("src/example.test.mjs", "export {};\n");
    const result = runHelper(f, [
      "src/**/*.test.mjs",
      "src/example.test.mjs",
    ]);
    assert.equal(result.status, 0);
    assert.match(result.stderr, /1 test file\(s\) matched/);
  } finally {
    f.cleanup();
  }
});

test("one empty pattern does not invalidate another matching pattern", () => {
  const f = fixture();
  try {
    f.write("src/example.test.mjs", "export {};\n");
    const result = runHelper(f, [
      "missing/**/*.test.mjs",
      "src/**/*.test.mjs",
    ]);
    assert.equal(result.status, 0);
    assert.match(result.stderr, /1 test file\(s\) matched/);
  } finally {
    f.cleanup();
  }
});

test("working directory and filename spaces are supported", () => {
  const f = fixture("gym require test files-");
  try {
    prepareWeb(f);
    f.write("apps/web/src/file with space.test.mjs", "export {};\n");
    const result = runWebChain(f);
    assert.equal(result.status, 0);
  } finally {
    f.cleanup();
  }
});

test("intentional skips remain successful", () => {
  const f = fixture();
  try {
    prepareWeb(f);
    f.write(
      "apps/web/src/skipped.test.mjs",
      'import test from "node:test";\ntest.skip("intentional", () => {});\n',
    );
    const result = runWebChain(f);
    assert.equal(result.status, 0);
  } finally {
    f.cleanup();
  }
});

test("a genuine failing test remains nonzero through the chain", () => {
  const f = fixture();
  try {
    prepareWeb(f);
    f.write(
      "apps/web/src/failing.test.mjs",
      'import test from "node:test";\ntest("fails", () => { throw new Error("boom"); });\n',
    );
    const result = runWebChain(f);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /fail|boom/i);
  } finally {
    f.cleanup();
  }
});

test("delivery chain passes when only one directory matches", () => {
  const f = fixture();
  try {
    prepareDelivery(f);
    f.write(
      "scripts/tests/example.test.mjs",
      'import test from "node:test";\ntest("passes", () => {});\n',
    );
    const result = runDeliveryChain(f);
    assert.equal(result.status, 0);
  } finally {
    f.cleanup();
  }
});

test("a matched path that disappears during preflight fails", (t) => {
  if (process.platform === "win32") {
    return t.skip("symlink creation is not portable on native Windows");
  }
  const f = fixture();
  try {
    f.mkdir("src");
    try {
      symlinkSync(
        "missing-target.test.mjs",
        join(f.root, "src", "broken.test.mjs"),
      );
    } catch {
      return t.skip("symlinks are unavailable in this environment");
    }
    const result = runHelper(f);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /disappeared|cannot inspect/);
  } finally {
    f.cleanup();
  }
});

test("unexpected filesystem errors fail instead of being ignored", (t) => {
  if (process.platform === "win32") {
    return t.skip("symlink creation is not portable on native Windows");
  }
  const f = fixture();
  try {
    f.mkdir("src");
    try {
      symlinkSync(
        "loop.test.mjs",
        join(f.root, "src", "loop.test.mjs"),
      );
    } catch {
      return t.skip("symlinks are unavailable in this environment");
    }
    const result = runHelper(f);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ELOOP|cannot inspect/);
  } finally {
    f.cleanup();
  }
});
