import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("./require-test-files.mjs", import.meta.url));

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "gym-require-test-files-"));
  return {
    root,
    run(patterns) {
      return spawnSync(process.execPath, [helper, ...patterns], {
        cwd: root,
        encoding: "utf8",
      });
    },
    write(path, text = "") {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
      return file;
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("fails when a suite glob selects no files", () => {
  const f = fixture();
  try {
    const result = f.run(["src/**/*.test.mjs"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no test files matched/);
  } finally {
    f.cleanup();
  }
});

test("passes and reports the selected file count", () => {
  const f = fixture();
  try {
    f.write("src/example.test.mjs", "export {};\n");
    const result = f.run(["src/**/*.test.mjs"]);
    assert.equal(result.status, 0);
    assert.match(result.stderr, /1 test file\(s\) matched/);
  } finally {
    f.cleanup();
  }
});

test("deduplicates overlapping patterns", () => {
  const f = fixture();
  try {
    f.write("src/example.test.mjs", "export {};\n");
    const result = f.run(["src/**/*.test.mjs", "src/example.test.mjs"]);
    assert.equal(result.status, 0);
    assert.match(result.stderr, /1 test file\(s\) matched/);
  } finally {
    f.cleanup();
  }
});

test("counts an intentionally skipped test file as selected", () => {
  const f = fixture();
  try {
    f.write(
      "src/skipped.test.mjs",
      'import test from "node:test";\ntest.skip("intentional", () => {});\n',
    );
    const result = f.run(["src/**/*.test.mjs"]);
    assert.equal(result.status, 0);
    assert.match(result.stderr, /1 test file\(s\) matched/);
  } finally {
    f.cleanup();
  }
});

test("requires at least one pattern", () => {
  const f = fixture();
  try {
    const result = f.run([]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /supply at least one/);
  } finally {
    f.cleanup();
  }
});
