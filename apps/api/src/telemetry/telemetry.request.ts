import { createHmac, timingSafeEqual } from 'node:crypto';

export type AuthorizationDenial =
  | 'credential_gate_denied'
  | 'organization_denied'
  | 'permission_denied'
  | 'site_denied'
  | 'platform_admin_denied';

export type AuthenticationFailure =
  | AuthorizationDenial
  | 'missing_bearer'
  | 'malformed_bearer'
  | 'invalid_token'
  | 'expired_token'
  | 'jwks_unavailable'
  | 'verification_unavailable'
  | 'credential_gate_unavailable'
  | 'read_cancelled'
  | 'read_deadline_exceeded'
  | 'read_timeout';

export const authenticationFailures = new WeakMap<object, AuthenticationFailure>();

export type RequestRouteShape = {
  baseUrl?: string;
  route?: { path?: unknown };
  headers?: Record<string, string | string[] | undefined>;
};

export type ParsedTraceparent = {
  traceId: string;
  spanId: string;
  traceFlags: number;
  isRemote: true;
};

const knownMethods = new Set([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
]);

const allowedCallers = new Set([
  'web.context',
  'web.dashboard',
  'web.members',
  'web.memberimports',
  'web.memberships',
  'web.plans',
  'web.deadlines',
  'web.payments',
  'web.staff',
  'web.roles',
  'web.sites',
  'web.admin',
  'web.announcements',
  'web.accesscheck',
  'web.closures',
  'web.gymdetails',
  'web.history',
  'web.messagetexts',
  'web.notifications',
  'web.owneronboarding',
  'web.profilephotos',
  'web.session',
  'web.setupchecklist',
  'web.subscription',
  'web.invitations',
  'web.action',
  'probe.synthetic',
]);

const traceparentPattern = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const zeroTraceId = '0'.repeat(32);
const zeroSpanId = '0'.repeat(16);

const maxRouteTemplateLength = 120;

function parseTraceparent(header: unknown): ParsedTraceparent | undefined {
  const raw: unknown = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== 'string') return undefined;
  const match = traceparentPattern.exec(raw.trim().toLowerCase());
  if (!match) return undefined;
  const [, traceId, spanId, flagsHex] = match;
  if (!traceId || !spanId || !flagsHex) return undefined;
  if (traceId === zeroTraceId || spanId === zeroSpanId) return undefined;
  return {
    traceId,
    spanId,
    traceFlags: Number.parseInt(flagsHex, 16),
    isRemote: true,
  };
}

function callerTemplateFor(header: unknown): string | undefined {
  const raw: unknown = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== 'string') return undefined;
  const normalized = raw.trim().toLowerCase();
  return allowedCallers.has(normalized) ? normalized : undefined;
}

export function trustedWebTrace(headers: RequestRouteShape['headers'], key: string | undefined) {
  if (!headers || !key || key.length < 32) return undefined;
  const signature = headers['x-gymtrack-trace-signature'];
  const parent = headers.traceparent;
  const caller = callerTemplateFor(headers['x-gymtrack-caller']);
  if (typeof signature !== 'string' || typeof parent !== 'string' || !caller) return undefined;
  const match = /^(\d{13})\.([a-f0-9]{64})$/.exec(signature);
  if (!match?.[1] || !match[2] || Math.abs(Date.now() - Number(match[1])) > 60_000) return undefined;
  const remoteParent = parseTraceparent(parent);
  if (!remoteParent) return undefined;
  const expected = createHmac('sha256', key).update(`${match[1]}.${caller}.${parent}`).digest();
  if (!timingSafeEqual(expected, Buffer.from(match[2], 'hex'))) return undefined;
  return { caller, remoteParent };
}

const healthProbePath = /^\/(?:v1\/)?health(?:\/database)?\/?(?:\?.*)?$/;

export type RequestKind = 'health' | 'application';

export function requestKindFor(path: unknown): RequestKind {
  return typeof path === 'string' && healthProbePath.test(path) ? 'health' : 'application';
}

export function routeTemplateFor(request: RequestRouteShape): string {
  const path = request.route?.path;
  const routePath: unknown = Array.isArray(path) ? path[0] : path;
  if (typeof routePath !== 'string' || !routePath.startsWith('/')) {
    return 'unmatched';
  }
  const template = `${request.baseUrl ?? ''}${routePath}`;
  return template.length <= maxRouteTemplateLength ? template : 'unmatched';
}

export function httpMethodFor(method: string | undefined): string {
  if (!method) return 'OTHER';
  const normalized = method.toUpperCase();
  return knownMethods.has(normalized) ? normalized : 'OTHER';
}

export function statusClassFor(status: number | undefined): string {
  if (typeof status !== 'number' || !Number.isInteger(status)) return 'unknown';
  if (status < 100 || status > 599) return 'unknown';
  return `${Math.floor(status / 100)}xx`;
}

const maxReportedStartupMillis = 600_000;

export function createInstanceStart(uptimeMillis: () => number = () => performance.now()) {
  let startupMillis: number | undefined;
  let served = false;
  const markReady = (): void => {
    startupMillis ??= Math.min(maxReportedStartupMillis, Math.max(0, Math.round(uptimeMillis())));
  };
  return {
    markReady,
    observeRequest() {
      if (served) return { instance_first_request: false };
      served = true;
      markReady();
      return { instance_first_request: true, instance_startup_ms: startupMillis };
    },
  };
}
