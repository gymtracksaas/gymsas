import module, { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");
const hooks = module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/supabase/server") return { url: "test-stub:callback-auth", shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/")) return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test-stub:callback-auth") return {
      format: "module", shortCircuit: true,
      source: `export async function createServerSupabaseClient(cookies) {
        return { auth: { async exchangeCodeForSession(code) {
          if (code === "synthetic-failure") return { error: new Error("synthetic failure") };
          cookies.setAll([{ name: "sb-synthetic-auth-token", value: "synthetic-new-session", options: { path: "/", httpOnly: true } }]);
          return { error: null };
        } } };
      }`,
    };
    return nextLoad(url, context);
  },
});
let route;
try { route = await import("../src/app/auth/callback/route.ts"); }
finally { hooks.deregister(); }

export function callbackResponse(url) {
  return route.GET(new NextRequest(url));
}
