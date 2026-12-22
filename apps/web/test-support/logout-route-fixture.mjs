import { AsyncLocalStorage } from "node:async_hooks";
import module, { createRequire } from "node:module";

globalThis.AsyncLocalStorage = AsyncLocalStorage;
const require = createRequire(import.meta.url);
const { workUnitAsyncStorage } = require("next/dist/server/app-render/work-unit-async-storage.external.js");
const { workAsyncStorage } = require("next/dist/server/app-render/work-async-storage.external.js");
const { ResponseCookies } = require("next/dist/compiled/@edge-runtime/cookies");
const { NextRequest } = require("next/server");
const hooks = module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@supabase/ssr") return { url: "test-stub:logout-auth", shortCircuit: true };
    if (specifier === "next/server" || specifier === "next/headers") return nextResolve(`${specifier}.js`, context);
    if (specifier.startsWith("@/")) return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test-stub:logout-auth") return {
      format: "module", shortCircuit: true,
      source: `export function createServerClient(url, key, { cookies }) {
        return { auth: { async signOut(options) {
          return globalThis.logoutSignOut ? globalThis.logoutSignOut(cookies, options) : { error: null };
        } } };
      }`,
    };
    return nextLoad(url, context);
  },
});
let route;
try { route = await import("../src/app/logout/route.ts"); }
finally { hooks.deregister(); }

export async function logoutResponse(url, method, requestHeaders) {
  return (await logoutRequest(url, method, requestHeaders)).response;
}

export async function logoutRequest(url, method = "POST", requestHeaders) {
  const scheduled = [];
  const headers = new Headers();
  const cookies = new ResponseCookies(headers);
  const priorUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const priorKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://synthetic.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "synthetic-key";
  let response;
  try {
    response = await workAsyncStorage.run({ route: "/logout", isStaticGeneration: false, afterContext: { after: (task) => scheduled.push(task) } }, () =>
      workUnitAsyncStorage.run({ type: "request", phase: "action", userspaceMutableCookies: cookies },
        () => route[method](new NextRequest(url, { method, headers: requestHeaders }))));
  } finally {
    if (priorUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = priorUrl;
    if (priorKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = priorKey;
  }
  for (const cookie of cookies.getAll()) response.cookies.set(cookie);
  return { response, scheduled };
}
