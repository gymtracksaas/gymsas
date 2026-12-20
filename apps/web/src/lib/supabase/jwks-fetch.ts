import { channel } from "node:diagnostics_channel";

type JwksSnapshot = { status: number; statusText: string; headers: [string, string][]; body: ArrayBuffer };

const JWKS_PATH = "/.well-known/jwks.json";
const JOIN_WINDOW_MS = 5_000;
const JWKS_TIMEOUT_MS = 5_000;
const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);
const pending = new Map<string, Promise<JwksSnapshot>>();
const jwksFetches = channel("gymtrack.web.auth");

function jwksKey(input: RequestInfo | URL, init?: RequestInit): string | null {
  if (input instanceof Request || init?.signal || (init?.method ?? "GET").toUpperCase() !== "GET") return null;
  const url = new URL(input instanceof URL ? input.href : input);
  return url.pathname.endsWith(JWKS_PATH) && !url.search ? url.href : null;
}

async function snapshot(response: Response): Promise<JwksSnapshot> {
  return { status: response.status, statusText: response.statusText, headers: [...response.headers], body: await response.arrayBuffer() };
}

function report(issuer: string, shared: boolean, outcome: "ok" | "failed", durationMs: number) {
  if (jwksFetches.hasSubscribers) jwksFetches.publish({ issuer, shared, outcome, durationMs, pid: process.pid });
}

function share(key: string, read: Promise<JwksSnapshot>): Promise<JwksSnapshot> {
  const release = () => {
    clearTimeout(timer);
    if (pending.get(key) === read) pending.delete(key);
  };
  const timer = setTimeout(release, JOIN_WINDOW_MS);
  timer.unref();
  pending.set(key, read);
  read.then(release, release);
  return read;
}

export const coalescedJwksFetch: typeof fetch = async (input, init) => {
  const key = jwksKey(input, init);
  if (key === null) return fetch(input, init);
  const issuer = new URL(key).origin;
  const started = performance.now();
  const inFlight = pending.get(key);
  const read = inFlight ?? share(key, fetch(input, { ...init, signal: AbortSignal.timeout(JWKS_TIMEOUT_MS) }).then(snapshot));
  try {
    const result = await read;
    report(issuer, inFlight !== undefined, "ok", performance.now() - started);
    const body = NULL_BODY_STATUS.has(result.status) ? null : result.body.slice(0);
    return new Response(body, { status: result.status, statusText: result.statusText, headers: result.headers });
  } catch (error) {
    report(issuer, inFlight !== undefined, "failed", performance.now() - started);
    throw error;
  }
};
