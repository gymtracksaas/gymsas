import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import "./environment.ts";
import { isSensitiveEnvName } from "./sensitive-env-name.ts";

const root = resolve(process.env.E2E_ARTIFACT_ROOT || ".");
const sources = ["playwright-report", "test-results"];
const sensitiveValues = Object.entries(process.env)
  .filter(
    ([name, value]) => value && isSensitiveEnvName(name),
  )
  .map(([, value]) => value!);
let checked = 0;
const result = JSON.parse(
  readFileSync(join(root, "test-results/results.json"), "utf8"),
) as {
  stats: { unexpected: number };
  errors: unknown[];
};
// Failure contexts may be compressed inside HTML. Plaintext scanning cannot
// certify those; keep all failed-run artifacts local for separate human review.
if (result.stats.unexpected > 0 || result.errors.length > 0) {
  throw new Error(
    "Failed-run artifacts require manual privacy review before publication",
  );
}

function inspect(directory: string): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink())
      throw new Error("Artifact privacy check rejects symlinks");
    if (entry.isDirectory()) {
      inspect(path);
      continue;
    }
    if (/\.(?:zip|png|jpe?g|webm|har)$/i.test(entry.name)) {
      throw new Error(
        "Unreviewed trace, image, video or network archive blocks artifact publication",
      );
    }
    const text = readFileSync(path, "utf8");
    if (
      sensitiveValues.some(
        (value) =>
          text.includes(value) ||
          text.includes(JSON.stringify(value).slice(1, -1)),
      ) ||
      /eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}|sb_secret_[A-Za-z0-9_-]+/.test(
        text,
      )
    ) {
      throw new Error(
        "Possible credential or fixture PII blocks artifact publication (content withheld)",
      );
    }
    if (entry.name.endsWith(".html")) {
      try {
        execFileSync(
          process.platform === "win32" ? "python" : "python3",
          ["tests/e2e/check-html-report.py", path],
          {
            input: JSON.stringify(sensitiveValues),
            stdio: ["pipe", "pipe", "pipe"],
            timeout: 15000,
          },
        );
      } catch {
        throw new Error(
          "Embedded HTML privacy verification failed or Python unavailable; publication blocked",
        );
      }
    }
    checked += 1;
  }
}

for (const name of sources) {
  const directory = join(root, name);
  if (!existsSync(directory))
    throw new Error("Expected QA report unavailable; publication blocked");
  inspect(directory);
}
if (process.argv.includes("--publish")) {
  const destination = resolve("qa-publish");
  if (existsSync(destination))
    throw new Error(
      "Publication destination already exists; refuse stale/overwritten evidence",
    );
  mkdirSync(destination);
  for (const name of sources)
    cpSync(join(root, name), join(destination, name), { recursive: true });
}
console.log(
  `Artifact privacy check passed for ${checked} files; no unreviewed media archived.`,
);
