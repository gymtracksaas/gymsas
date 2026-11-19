import { isIP } from "node:net";

/**
 * Resolve the visitor address that the web relay forwards to the API.
 *
 * Vercel overwrites `x-forwarded-for` at its edge, so one trusted hop is the
 * default there. Elsewhere the hop count defaults to zero and no address is
 * forwarded; the API then uses its own peer address. A malformed candidate is
 * omitted rather than forwarded, and the API validates it again before use.
 */
export function demoRequestTrustedProxyHops(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.DEMO_REQUEST_TRUSTED_PROXY_HOPS?.trim();
  if (raw) {
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 10 ? parsed : 0;
  }
  return env.VERCEL === "1" ? 1 : 0;
}

function validPort(value: string): boolean {
  return /^[0-9]{1,5}$/.test(value) && Number(value) <= 65_535;
}

export function normalizeForwardedAddress(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  let candidate = value.trim();
  if (candidate.length === 0) return undefined;
  if (candidate.startsWith("[")) {
    const end = candidate.indexOf("]");
    if (end === -1) return undefined;
    const rest = candidate.slice(end + 1);
    if (rest.length > 0 && !(rest.startsWith(":") && validPort(rest.slice(1)))) {
      return undefined;
    }
    candidate = candidate.slice(1, end);
  } else if (isIP(candidate) === 0 && candidate.includes(":")) {
    const lastColon = candidate.lastIndexOf(":");
    const host = candidate.slice(0, lastColon);
    const port = candidate.slice(lastColon + 1);
    if (validPort(port) && isIP(host) !== 0) candidate = host;
  }
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(candidate);
  if (mapped && isIP(mapped[1]) === 4) candidate = mapped[1];
  const kind = isIP(candidate);
  if (kind === 0) return undefined;
  return kind === 6 ? candidate.toLowerCase() : candidate;
}

export function resolveDemoVisitorAddress(
  headers: Headers,
  trustedProxyHops: number,
): string | undefined {
  if (!Number.isInteger(trustedProxyHops) || trustedProxyHops <= 0) return undefined;
  const forwarded = headers.get("x-forwarded-for") ?? headers.get("x-real-ip");
  if (!forwarded) return undefined;
  const parts = forwarded.split(",").map((entry) => entry.trim());
  if (parts.some((entry) => entry.length === 0)) return undefined;
  // Any non-address element makes the whole chain untrustworthy.
  if (parts.some((entry) => normalizeForwardedAddress(entry) === undefined)) {
    return undefined;
  }
  if (parts.length < trustedProxyHops) return undefined;
  return normalizeForwardedAddress(parts[parts.length - trustedProxyHops]);
}
