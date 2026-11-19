import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

// A build variable is ready only when its supplied value is a bare origin, so a
// credential, query, fragment or path is reported as INVALID rather than ready.
function validOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) &&
      !url.username && !url.password && !url.search && !url.hash && url.pathname === "/";
  } catch {
    return false;
  }
}

// Absolute-only resolution: a relative PATH entry would probe a working-directory
// executable instead of the installed toolchain.
function findExecutable(name: string): string | undefined {
  const names = process.platform === "win32" ? [`${name}.cmd`, `${name}.exe`, name] : [name];
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    for (const candidate of names) {
      const path = join(directory, candidate);
      try {
        accessSync(path, constants.X_OK);
        return path;
      } catch {
        // Try the next candidate.
      }
    }
  }
  return undefined;
}

// Preparation only: no server, browser, provider request or fixture mutation.
const accounts = process.argv.slice(2);
if (accounts.some((arg) => arg !== "--accounts") || accounts.length > 1) {
  console.error("Usage: pnpm qa:preflight [--accounts]");
  process.exitCode = 2;
} else {
  const failures: string[] = [];
  const check = (name: string, ready: boolean) => {
    console.log(`${ready ? "READY" : "MISSING"}: ${name}`);
    if (!ready) failures.push(name);
  };
  const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  check("Node (package.json engines)", process.version.startsWith(`v${manifest.engines.node.replace(".x", ".")}`));
  const pnpmPath = findExecutable("pnpm");
  const pnpm = pnpmPath ? spawnSync(pnpmPath, ["--version"], { encoding: "utf8", timeout: 10000 }) : null;
  check("pnpm (package.json packageManager)", pnpm?.status === 0 && pnpm.stdout?.trim() === manifest.packageManager.split("@")[1]);
  for (const file of [
    "node_modules/@playwright/test/package.json",
    "apps/api/node_modules/oxlint/bin/oxlint",
    "apps/web/node_modules/next/dist/bin/next",
    "apps/api/dist/main.js",
    "apps/web/.next/BUILD_ID",
  ]) check(file, existsSync(file));
  try {
    const { chromium } = await import("@playwright/test");
    check("Playwright Chromium executable", existsSync(chromium.executablePath()));
  } catch { check("Playwright Chromium executable", false); }
  for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_API_URL"]) {
    const value = process.env[name];
    if (!value) { check(name, false); continue; }
    if (name.endsWith("_URL") && !validOrigin(value)) {
      failures.push(name);
      console.log(`INVALID: ${name}`);
      continue;
    }
    check(name, true);
  }
  try {
    const config = await import("./environment.ts");
    config.assertSafeTarget();
    if (process.env.E2E_START_SERVERS !== "1") {
      failures.push("E2E_START_SERVERS");
      console.log("INVALID: E2E_START_SERVERS (owned managed startup requires 1)");
    }
    config.assertManagedOrigins();
    if (accounts.length) {
      const missing = config.missingAccountConfiguration();
      for (const name of missing) check(name, false);
      if (!missing.length) config.assertAccountSafety();
    } else console.log("NOT CHECKED: dedicated-account fixtures (use --accounts)");
  } catch (error) {
    // environment.ts emits only fixed messages and configuration names.
    failures.push("QA configuration");
    console.log(`INVALID: ${error instanceof Error ? error.message : "QA configuration"}`);
  }
  console.log("Build presence does not prove freshness or build-time NEXT_PUBLIC_* values; rebuild the candidate as documented.");
  console.log("PREPARATION ONLY: no QA acceptance performed; fixture state and service reachability remain unverified.");
  process.exitCode = failures.length ? 1 : 0;
}
