/**
 * Native `server-only` boundary regression.
 *
 * The canonical transport (`src/lib/api/server-api.ts`) is marked with the
 * native `server-only` marker, so the installed Next compiler must reject
 * every Client Component that reaches it — directly, relatively, or through a
 * wrapper module — while a Server Component and a Server Action reference
 * stay valid.
 *
 * This regression drives the *installed* Next compiler over owned temporary
 * fixtures instead of asserting on source text: a fixture app is created in a
 * temporary directory inside `apps/web` (so the real modules, the app alias
 * and the installed dependencies resolve exactly as they do in the app), the
 * build is run with a bounded timeout, and only the fixture's own output is
 * removed afterwards.
 *
 * The regression is deliberately expensive: it is NOT part of the default web
 * unit glob (the `*.test.mjs` files under `src`) and must be run explicitly:
 *
 *   node --test apps/web/test-support/server-boundary.test.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TEST_SUPPORT_DIR = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(TEST_SUPPORT_DIR, "..");
const NEXT_BIN = resolve(WEB_DIR, "node_modules/next/dist/bin/next");

/** The diagnostic Next emits when a Client Component reaches a marked module. */
const BOUNDARY_DIAGNOSTIC =
  "cannot be imported from a Client Component module";

/** The marker itself, so the rejection cannot be an unrelated diagnostic. */
const BOUNDARY_MARKER = "server-only";

/** The real protected module; the fixtures must fail because of *this* file. */
const PROTECTED_MODULE = "lib/api/server-api";

/** Bounded compilation: a build that outlives this is a failure, not a pass. */
const BUILD_TIMEOUT_MS = 300_000;

const FIXTURE_PREFIX = ".server-boundary-fixture-";

const LAYOUT = `import type { ReactNode } from "react";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`;

const FIXTURE_PACKAGE_JSON = `${JSON.stringify(
  {
    name: "gymtrack-server-boundary-fixture",
    private: true,
    version: "0.0.0",
  },
  null,
  2,
)}\n`;

/**
 * The fixture is its own Next app. It keeps the app alias (`@/*` -> the real
 * `apps/web/src/*`) so the fixtures reach the shipped modules, and it turns
 * off the type gate: this regression proves a *bundler* boundary, and a type
 * error would be an unrelated build failure.
 */
const FIXTURE_TSCONFIG = `${JSON.stringify(
  {
    compilerOptions: {
      target: "ES2017",
      lib: ["dom", "dom.iterable", "esnext"],
      allowJs: true,
      skipLibCheck: true,
      strict: true,
      noEmit: true,
      esModuleInterop: true,
      module: "esnext",
      moduleResolution: "bundler",
      resolveJsonModule: true,
      allowImportingTsExtensions: true,
      isolatedModules: true,
      jsx: "preserve",
      incremental: true,
      plugins: [{ name: "next" }],
      baseUrl: ".",
      paths: { "@/*": ["../src/*"] },
    },
    include: [
      "next-env.d.ts",
      "**/*.ts",
      "**/*.tsx",
      ".next/types/**/*.ts",
    ],
  },
  null,
  2,
)}\n`;

/**
 * The fixture is its own Next app. It keeps the app alias (`@/*` -> the real
 * `apps/web/src/*`) so the fixtures reach the shipped modules, and it turns
 * off type gates: this regression proves a *bundler* boundary, and a type
 * error would be an unrelated build failure.
 *
 * The transport reaches the request-scoped Supabase helper through a lazy
 * `import("./auth.ts")`, and that helper reads `next/headers`. In a client
 * graph that import is rejected for an unrelated reason, which would hide
 * whether the *boundary* was enforced. The fixture therefore aliases that
 * one helper to a stub, so the only thing the compilation can fail on is the
 * `server-only` boundary of the real transport module.
 */
const FIXTURE_NEXT_CONFIG = `export default {
  typescript: { ignoreBuildErrors: true },
  turbopack: {
    resolveAlias: {
      "@/lib/supabase/server": "./stub-supabase-server.ts",
    },
  },
};
`;

const FIXTURE_STUB = `export interface VerifiedAuth {
  userId: string;
  email?: string;
  accessToken: string;
}

export async function getVerifiedAuth(): Promise<VerifiedAuth | null> {
  return null;
}
`;

/** A synthetic API base URL: the fixtures never reach a real service. */
const FIXTURE_ENV = {
  NEXT_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_API_URL: "http://127.0.0.1:3001",
};

async function writeFixtureFiles(fixtureDir, files) {
  for (const [relativePath, contents] of Object.entries(files)) {
    const target = join(fixtureDir, relativePath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
}

/**
 * Run the installed Next compiler over a fixture app.
 *
 * The child owns its own process group so a timeout stops the compiler and
 * every process it started, instead of leaving orphans behind.
 */
function runNextBuild(fixtureDir) {
  return new Promise((resolveBuild) => {
    const child = spawn(
      process.execPath,
      [NEXT_BIN, "build", fixtureDir],
      {
        cwd: fixtureDir,
        env: { ...process.env, ...FIXTURE_ENV },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      },
    );

    let output = "";
    let timedOut = false;

    const collect = (chunk) => {
      output += chunk;
    };

    child.stdout.on("data", collect);
    child.stderr.on("data", collect);

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, BUILD_TIMEOUT_MS);

    child.on("close", (code) => {
      clearTimeout(timer);
      resolveBuild({ code, output, timedOut });
    });
  });
}

/**
 * Create an owned fixture app, compile it and remove the fixture again.
 * Only the fixture's own directory is ever deleted.
 */
async function buildFixture(files) {
  const fixtureDir = await mkdtemp(join(WEB_DIR, FIXTURE_PREFIX));

  try {
    await writeFixtureFiles(fixtureDir, {
      "package.json": FIXTURE_PACKAGE_JSON,
      "tsconfig.json": FIXTURE_TSCONFIG,
      "next.config.mjs": FIXTURE_NEXT_CONFIG,
      "stub-supabase-server.ts": FIXTURE_STUB,
      "app/layout.tsx": LAYOUT,
      ...files,
    });

    return await runNextBuild(fixtureDir);
  } finally {
    await rm(fixtureDir, { recursive: true, force: true });
  }
}

function assertRejectedByServerOnly(build, label) {
  assert.equal(
    build.timedOut,
    false,
    `${label}: the Next build exceeded ${BUILD_TIMEOUT_MS}ms`,
  );
  assert.notEqual(
    build.code,
    0,
    `${label}: the Next build must fail for the server-only boundary`,
  );
  assert.ok(
    build.output.includes(BOUNDARY_DIAGNOSTIC),
    `${label}: expected the server-only diagnostic, got:\n${build.output}`,
  );
  assert.ok(
    build.output.includes(BOUNDARY_MARKER),
    `${label}: the rejection must name the server-only marker, got:\n${build.output}`,
  );
  assert.ok(
    build.output.includes(PROTECTED_MODULE),
    `${label}: the rejection must come from the real ${PROTECTED_MODULE} module, got:\n${build.output}`,
  );
}

function assertAccepted(build, label) {
  assert.equal(
    build.timedOut,
    false,
    `${label}: the Next build exceeded ${BUILD_TIMEOUT_MS}ms`,
  );
  assert.equal(
    build.code,
    0,
    `${label}: the Next build must succeed, got:\n${build.output}`,
  );
  assert.equal(
    build.output.includes(BOUNDARY_DIAGNOSTIC),
    false,
    `${label}: a legitimate server import must not report the server-only boundary`,
  );
}

const SERVER_PAGE = `import { requestGymtrackApi } from "@/lib/api/server-api";

export default function Page() {
  const loadContext = () => requestGymtrackApi("/v1/me/context");
  return <p>{typeof loadContext}</p>;
}
`;

const ACTION_MODULE = `"use server";

import { requestGymtrackApi } from "@/lib/api/server-api";

export async function loadGymtrackContextAction(): Promise<unknown> {
  return requestGymtrackApi("/v1/me/context");
}
`;

const WRAPPER_MODULE = `import { requestGymtrackApi } from "@/lib/api/server-api";

export async function loadGymtrackContext(): Promise<unknown> {
  return requestGymtrackApi("/v1/me/context");
}
`;

// quarantine: #109 existing slow test timeout override
test(
  "a Client Component cannot reach the transport through the app alias",
  { timeout: BUILD_TIMEOUT_MS + 60_000 },
  async () => {
    const build = await buildFixture({
      "app/page.tsx": `import { ReachTransport } from "./client";

export default function Page() {
  return <ReachTransport />;
}
`,
      "app/client.tsx": `"use client";

import { requestGymtrackApi } from "@/lib/api/server-api";

export function ReachTransport() {
  return (
    <button type="button" onClick={() => void requestGymtrackApi("/v1/me/context")}>
      load context
    </button>
  );
}
`,
    });

    assertRejectedByServerOnly(build, "direct alias import");
  },
);

// quarantine: #109 existing slow test timeout override
test(
  "a Client Component cannot reach the transport through a relative import",
  { timeout: BUILD_TIMEOUT_MS + 60_000 },
  async () => {
    const build = await buildFixture({
      "app/page.tsx": `import { ReachTransport } from "./client";

export default function Page() {
  return <ReachTransport />;
}
`,
      "app/client.tsx": `"use client";

import { requestGymtrackApi } from "../../src/lib/api/server-api";

export function ReachTransport() {
  return (
    <button type="button" onClick={() => void requestGymtrackApi("/v1/me/context")}>
      load context
    </button>
  );
}
`,
    });

    assertRejectedByServerOnly(build, "relative import");
  },
);

// quarantine: #109 existing slow test timeout override
test(
  "a Client Component cannot reach the transport through a wrapper module",
  { timeout: BUILD_TIMEOUT_MS + 60_000 },
  async () => {
    const build = await buildFixture({
      "app/page.tsx": `import { ReachTransport } from "./client";

export default function Page() {
  return <ReachTransport />;
}
`,
      "app/wrapper.ts": WRAPPER_MODULE,
      "app/client.tsx": `"use client";

import { loadGymtrackContext } from "./wrapper";

export function ReachTransport() {
  return (
    <button type="button" onClick={() => void loadGymtrackContext()}>
      load context
    </button>
  );
}
`,
    });

    assertRejectedByServerOnly(build, "wrapper import");
  },
);

// quarantine: #109 existing slow test timeout override
test(
  "a Server Component may import the transport",
  { timeout: BUILD_TIMEOUT_MS + 60_000 },
  async () => {
    const build = await buildFixture({
      "app/page.tsx": SERVER_PAGE,
    });

    assertAccepted(build, "server import");
  },
);

// quarantine: #109 existing slow test timeout override
test(
  "a Client Component may reference a Server Action that uses the transport",
  { timeout: BUILD_TIMEOUT_MS + 60_000 },
  async () => {
    const build = await buildFixture({
      "app/page.tsx": `import { ReachAction } from "./client";

export default function Page() {
  return <ReachAction />;
}
`,
      "app/action.ts": ACTION_MODULE,
      "app/client.tsx": `"use client";

import { loadGymtrackContextAction } from "./action";

export function ReachAction() {
  return (
    <button type="button" onClick={() => void loadGymtrackContextAction()}>
      load context
    </button>
  );
}
`,
    });

    assertAccepted(build, "server action reference");
  },
);

// quarantine: #109 existing slow test timeout override
test(
  "the test-only hook answers the exact server-only specifier and nothing else",
  { timeout: 60_000 },
  async () => {
    const hook = join(TEST_SUPPORT_DIR, "server-only-hook.mjs");

    const resolved = await new Promise((resolveProbe) => {
      const probe = spawn(
        process.execPath,
        [
          "--import",
          hook,
          "--input-type=module",
          "-e",
          "import 'server-only'; await import('server-only/extra').then(() => process.exit(3), () => process.exit(0));",
        ],
        { cwd: WEB_DIR, stdio: ["ignore", "pipe", "pipe"] },
      );

      let output = "";
      probe.stdout.on("data", (chunk) => {
        output += chunk;
      });
      probe.stderr.on("data", (chunk) => {
        output += chunk;
      });
      probe.on("close", (code) => resolveProbe({ code, output }));
    });

    assert.equal(
      resolved.code,
      0,
      `the hook must resolve "server-only" and nothing else, got:\n${resolved.output}`,
    );
  },
);
