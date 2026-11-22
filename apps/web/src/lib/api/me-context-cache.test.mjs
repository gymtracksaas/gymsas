/**
 * Request-scoped memoization of `getMeContext()`.
 *
 * React's `cache()` only memoizes in the `react-server` build, so this test
 * maps `react` to that build and installs the per-request async dispatcher that
 * a Server Component render uses. Outside a render the function must stay a
 * direct call: Route Handlers have no dispatcher and must never share state.
 */

import module, { createRequire } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);

function resolveReactServerBuild() {
  const packageDir = path.dirname(require.resolve("react/package.json"));
  for (const file of [
    "react.react-server.development.js",
    "react.react-server.production.js",
  ]) {
    const candidate = path.join(packageDir, "cjs", file);
    if (existsSync(candidate)) return pathToFileURL(candidate).href;
  }
  throw new Error("Could not locate the React react-server build.");
}

const REACT_SERVER_BUILD = resolveReactServerBuild();

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "react") {
      return { url: REACT_SERVER_BUILD, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const reactServer = await import(REACT_SERVER_BUILD);
const internals =
  reactServer.__SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
assert.ok(internals, "React react-server internals are required by this test.");

const { getMeContext } = await import("./me-context.ts");

const API_URL = "https://api.example.test";
const USER = { id: "00000000-0000-4000-8000-000000000010", email: "owner@example.test" };
const ORG = "00000000-0000-4000-8000-000000000001";

function beginRender() {
  const stores = new Map();
  internals.A = {
    getCacheForType(factory) {
      if (!stores.has(factory)) stores.set(factory, new Map());
      return stores.get(factory);
    },
    cacheSignal() {
      return null;
    },
  };
  return () => {
    internals.A = null;
  };
}

async function withApiEnv(fn) {
  const previous = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = API_URL;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = previous;
  }
}

function payload(status = "active") {
  return {
    user: USER,
    organizations: [
      {
        id: ORG,
        name: "Gym",
        role: "owner",
        status,
        sites: [],
      },
    ],
    platformAdmin: false,
  };
}

function countingDeps() {
  const calls = { contexts: 0 };
  const deps = {
    resolveAuth: async () => ({ user: USER, accessToken: "token" }),
    fetcher: async () => {
      calls.contexts += 1;
      return Response.json(payload());
    },
  };
  return { calls, deps };
}

afterEach(() => {
  internals.A = null;
});

test("one render resolves the context once for every caller", async () => {
  await withApiEnv(async () => {
    const { calls, deps } = countingDeps();
    const endRender = beginRender();

    const first = await getMeContext(deps);
    const [second, third] = await Promise.all([
      getMeContext(deps),
      getMeContext(deps),
    ]);
    endRender();

    assert.equal(calls.contexts, 1);
    assert.equal(first, second);
    assert.equal(second, third);
    assert.equal(first.ok, true);
  });
});

test("without a render the context is resolved on every call", async () => {
  await withApiEnv(async () => {
    const { calls, deps } = countingDeps();

    await getMeContext(deps);
    await getMeContext(deps);

    assert.equal(calls.contexts, 2);
  });
});

test("separate renders never share a context result", async () => {
  await withApiEnv(async () => {
    const { calls, deps } = countingDeps();
    const activeRender = beginRender();
    const active = await getMeContext(deps);
    activeRender();

    const suspendedDeps = {
      ...deps,
      fetcher: async () => {
        calls.contexts += 1;
        return Response.json(payload("suspended"));
      },
    };
    const suspendedRender = beginRender();
    const suspended = await getMeContext(suspendedDeps);
    suspendedRender();

    assert.equal(calls.contexts, 2);
    assert.equal(active.ok, true);
    assert.equal(suspended.ok, true);
    if (active.ok && suspended.ok) {
      assert.equal(active.context.organizations[0].status, "active");
      assert.equal(suspended.context.organizations[0].status, "suspended");
    }
  });
});
