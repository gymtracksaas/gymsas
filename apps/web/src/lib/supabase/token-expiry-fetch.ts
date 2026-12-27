import { combineChunks, stringFromBase64URL } from "@supabase/ssr";

const REFRESH_WINDOW_SECONDS = 120;
const BASE64_PREFIX = "base64-";
const SESSION_ENDPOINT = /\/auth\/v1\/(?:token|verify|signup)$/;

interface CookieValue {
  name: string;
  value: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function signedExpiry(accessToken: unknown): number | null {
  const payload = typeof accessToken === "string" ? accessToken.split(".")[1] : undefined;
  if (!payload) return null;
  try {
    const claims: unknown = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    return isRecord(claims) && typeof claims.exp === "number" && Number.isSafeInteger(claims.exp) ? claims.exp : null;
  } catch {
    return null;
  }
}

async function storedSession(url: URL, cookies: CookieValue[]): Promise<unknown> {
  try {
    const stored = await combineChunks(
      `sb-${url.hostname.split(".")[0]}-auth-token`,
      (chunk) => cookies.find(({ name }) => name === chunk)?.value,
    );
    if (!stored) return null;
    return JSON.parse(stored.startsWith(BASE64_PREFIX) ? stringFromBase64URL(stored.slice(BASE64_PREFIX.length)) : stored);
  } catch {
    return null;
  }
}

function requestedRefreshToken(url: URL, init: RequestInit | undefined): unknown {
  if (url.searchParams.get("grant_type") !== "refresh_token" || typeof init?.body !== "string") return null;
  try {
    const body: unknown = JSON.parse(init.body);
    return isRecord(body) ? body.refresh_token : null;
  } catch {
    return null;
  }
}

function outlivesHalfOfCappedLife({ access_token, expires_at, expires_in }: Record<string, unknown>): boolean {
  if (typeof expires_at !== "number" || typeof expires_in !== "number" || expires_at !== signedExpiry(access_token)) return false;
  return expires_in <= REFRESH_WINDOW_SECONDS && (expires_at - Math.floor(Date.now() / 1000)) * 2 > expires_in;
}

export function cookiesUnchanged(current: CookieValue[], writes: CookieValue[]): boolean {
  return writes.every(({ name, value }) => value === (current.find((cookie) => cookie.name === name)?.value ?? ""));
}

export function withSignedTokenExpiry(fetcher: typeof fetch, readCookies: () => CookieValue[]): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const sessionRequest = SESSION_ENDPOINT.test(url.pathname);
    const refreshToken = sessionRequest ? requestedRefreshToken(url, init) : null;
    if (typeof refreshToken === "string") {
      const held = await storedSession(url, readCookies());
      if (isRecord(held) && held.refresh_token === refreshToken && outlivesHalfOfCappedLife(held)) return Response.json(held);
    }
    const response = await fetcher(input, init);
    if (!response.ok || !sessionRequest) return response;
    const session: unknown = await response.clone().json().catch(() => null);
    const expiresAt = isRecord(session) ? signedExpiry(session.access_token) : null;
    if (!isRecord(session) || expiresAt === null) return response;
    const remaining = Math.max(0, expiresAt - Math.floor(Date.now() / 1000));
    if (session.expires_at === expiresAt && (remaining === 0 || session.expires_in === remaining)) return response;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    return Response.json(
      { ...session, expires_at: expiresAt, expires_in: remaining },
      { status: response.status, statusText: response.statusText, headers },
    );
  };
}
