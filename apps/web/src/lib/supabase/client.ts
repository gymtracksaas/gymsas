import { createBrowserClient, parseCookieHeader, serializeCookieHeader } from "@supabase/ssr";

import { cookiesUnchanged, withSignedTokenExpiry } from "./token-expiry-fetch.ts";

const LOOPBACK_ORIGIN = /^http:\/\/127\.0\.0\.1:\d+$/;
const RUNTIME_SUPABASE_COOKIE = "gymtrack_runtime_supabase_url";

function readLoopbackOverride(): string | undefined {
  if (typeof window === "undefined" || typeof document === "undefined") return undefined;
  if (window.location.hostname !== "127.0.0.1" && window.location.hostname !== "localhost") return undefined;
  for (const part of document.cookie.split(";")) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(`${RUNTIME_SUPABASE_COOKIE}=`)) continue;
    const value = decodeURIComponent(trimmed.slice(RUNTIME_SUPABASE_COOKIE.length + 1));
    if (LOOPBACK_ORIGIN.test(value)) return value;
  }
  return undefined;
}

function getPublicEnv() {
  const url = readLoopbackOverride() || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.",
    );
  }
  return { url, publishableKey };
}

function readCookies() {
  return parseCookieHeader(document.cookie);
}

export function createBrowserSupabaseClient() {
  const { url, publishableKey } = getPublicEnv();
  return createBrowserClient(url, publishableKey, {
    cookies: {
      getAll: readCookies,
      setAll(writes) {
        if (cookiesUnchanged(readCookies(), writes)) return;
        for (const { name, value, options } of writes) document.cookie = serializeCookieHeader(name, value, options);
      },
    },
    global: { fetch: withSignedTokenExpiry((input, init) => fetch(input, init), readCookies) },
  });
}
