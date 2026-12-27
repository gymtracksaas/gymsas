const SESSION_ENDPOINT = /\/auth\/v1\/(?:token|verify|signup)$/;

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

export function withSignedTokenExpiry(fetcher: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await fetcher(input, init);
    const url = input instanceof Request ? input.url : String(input);
    if (!response.ok || !SESSION_ENDPOINT.test(new URL(url).pathname)) return response;
    const session: unknown = await response.clone().json().catch(() => null);
    const expiresAt = isRecord(session) ? signedExpiry(session.access_token) : null;
    if (!isRecord(session) || expiresAt === null || session.expires_at === expiresAt) return response;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    return Response.json(
      { ...session, expires_at: expiresAt, expires_in: Math.max(0, expiresAt - Math.floor(Date.now() / 1000)) },
      { status: response.status, statusText: response.statusText, headers },
    );
  };
}
