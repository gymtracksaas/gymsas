import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

/**
 * Trusted client-address resolution for the public demo-request quota.
 *
 * The address is only ever used as a rate-limit bucket key (after hashing) and
 * is never logged, stored raw or returned. Two trust models are supported and
 * both fail closed to a single `unknown` bucket:
 *
 *  1. Server-to-server relay (the web Route Handler): when a server-only shared
 *     secret matches, the relayed visitor address is trusted. A direct public
 *     caller cannot set this because it does not hold the secret.
 *  2. Direct calls: the declared number of trusted proxy hops selects the
 *     client address from `x-forwarded-for` counted from the right. Vercel
 *     overwrites this header at its edge; a deployment that is not behind a
 *     reviewed proxy must set the hop count to 0 and use the socket address.
 *
 * A spoofed or malformed header becomes `unknown`, so it cannot escape the
 * shared bucket; the database-level global quota bounds rotation regardless.
 */

export const DEMO_REQUEST_RELAY_SECRET_HEADER = 'x-gymtrack-demo-relay-secret';
export const DEMO_REQUEST_CLIENT_ADDRESS_HEADER = 'x-gymtrack-demo-client-address';

export const UNKNOWN_CLIENT_ADDRESS = 'unknown';

export interface DemoRequestConfig {
  /** Server-only relay secret shared with the web Route Handler, or null. */
  readonly relaySecret: string | null;
  /** Number of trusted proxies in front of the API (0 disables header trust). */
  readonly trustedProxyHops: number;
}

export function demoRequestConfig(input: {
  relaySecret?: unknown;
  trustedProxyHops?: unknown;
  isVercel?: boolean;
}): DemoRequestConfig {
  const rawSecret = typeof input.relaySecret === 'string' ? input.relaySecret.trim() : '';
  const fallbackHops = input.isVercel ? 1 : 0;
  const rawHops =
    typeof input.trustedProxyHops === 'string' ? input.trustedProxyHops.trim() : '';
  let hops = fallbackHops;
  if (rawHops.length > 0) {
    const parsed = Number(rawHops);
    hops = Number.isInteger(parsed) && parsed >= 0 && parsed <= 10 ? parsed : 0;
  }
  return { relaySecret: rawSecret.length > 0 ? rawSecret : null, trustedProxyHops: hops };
}

function headerValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.every((entry) => typeof entry === 'string')) {
    return value.join(', ');
  }
  return undefined;
}

function secretsMatch(candidate: string, expected: string): boolean {
  const left = Buffer.from(candidate, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * Normalize one candidate to a bare IPv4/IPv6 literal or `undefined`.
 * Handles an optional port, bracketed IPv6 and IPv4-mapped IPv6.
 */
function validPort(value: string): boolean {
  return /^[0-9]{1,5}$/.test(value) && Number(value) <= 65_535;
}

export function normalizeClientIp(candidate: string | undefined): string | undefined {
  if (!candidate) return undefined;
  let value = candidate.trim();
  if (value.length === 0) return undefined;

  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end === -1) return undefined;
    const rest = value.slice(end + 1);
    // Only an optional, in-range `:port` may follow the bracketed literal.
    if (rest.length > 0 && !(rest.startsWith(':') && validPort(rest.slice(1)))) {
      return undefined;
    }
    value = value.slice(1, end);
  } else if (isIP(value) === 0 && value.includes(':')) {
    // `host:port` only; a bare IPv6 literal already passed `isIP` above.
    const lastColon = value.lastIndexOf(':');
    const host = value.slice(0, lastColon);
    const port = value.slice(lastColon + 1);
    if (validPort(port) && isIP(host) !== 0) value = host;
  }

  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(value);
  if (mapped && isIP(mapped[1]) === 4) value = mapped[1];

  const kind = isIP(value);
  if (kind === 0) return undefined;
  return kind === 6 ? value.toLowerCase() : value;
}

/** A chain with an empty element is malformed and is not trusted. */
function forwardedChain(value: string | undefined): string[] | null {
  if (!value) return null;
  const parts = value.split(',').map((entry) => entry.trim());
  if (parts.some((entry) => entry.length === 0)) return null;
  return parts;
}

export interface ClientAddressInput {
  readonly headers: Record<string, unknown>;
  /** Connection peer address, used only when header trust is disabled. */
  readonly socketAddress?: string | undefined;
  readonly config: DemoRequestConfig;
}

export function resolveDemoRequestClientAddress(input: ClientAddressInput): string {
  const { headers, config } = input;

  if (config.relaySecret) {
    const relaySecret = headerValue(headers[DEMO_REQUEST_RELAY_SECRET_HEADER]);
    if (relaySecret && secretsMatch(relaySecret, config.relaySecret)) {
      // The trusted relay is the peer; do not fall back to its address, which
      // would merge every visitor into one bucket.
      return (
        normalizeClientIp(headerValue(headers[DEMO_REQUEST_CLIENT_ADDRESS_HEADER])) ??
        UNKNOWN_CLIENT_ADDRESS
      );
    }
  }

  if (config.trustedProxyHops > 0) {
    const rawForwarded =
      headerValue(headers['x-forwarded-for']) ?? headerValue(headers['x-real-ip']);
    const chain = forwardedChain(rawForwarded);
    if (!chain) return UNKNOWN_CLIENT_ADDRESS;
    // Every forwarded entry must be a usable address. A chain containing a
    // hostname or junk element is malformed, so the whole chain is discarded
    // rather than selecting a plausible-looking neighbour.
    if (chain.some((entry) => normalizeClientIp(entry) === undefined)) {
      return UNKNOWN_CLIENT_ADDRESS;
    }
    if (chain.length >= config.trustedProxyHops) {
      const candidate = chain[chain.length - config.trustedProxyHops];
      return normalizeClientIp(candidate) ?? UNKNOWN_CLIENT_ADDRESS;
    }
    return UNKNOWN_CLIENT_ADDRESS;
  }

  return normalizeClientIp(input.socketAddress) ?? UNKNOWN_CLIENT_ADDRESS;
}
