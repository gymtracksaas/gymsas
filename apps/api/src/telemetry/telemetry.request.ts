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
  'web.members.register',
  'web.members.create',
  'web.members.update',
  'web.members.move',
  'web.members.archive',
  'web.members.restore',
  'web.members.archivebatch',
  'web.members.limitalert',
  'web.memberimports',
  'web.memberimports.inspect',
  'web.memberimports.createdraft',
  'web.memberimports.save',
  'web.memberimports.cancel',
  'web.memberimports.confirm',
  'web.memberimports.continue',
  'web.memberimports.undo',
  'web.memberimports.patchrow',
  'web.memberimports.select',
  'web.memberships',
  'web.memberships.record',
  'web.memberships.update',
  'web.memberships.settle',
  'web.memberships.cancelunpaid',
  'web.memberships.correctimport',
  'web.memberships.coveragebatchpreview',
  'web.memberships.coveragebatch',
  'web.plans',
  'web.plans.create',
  'web.plans.update',
  'web.deadlines',
  'web.deadlines.renew',
  'web.deadlines.remind',
  'web.deadlines.messagecheck',
  'web.payments',
  'web.receipts',
  'web.payments.collect',
  'web.payments.fees',
  'web.payments.insurance',
  'web.payments.reverse',
  'web.payments.return',
  'web.payments.replace',
  'web.payments.setcode',
  'web.payments.pinpolicy',
  'web.staff',
  'web.staff.create',
  'web.staff.deactivate',
  'web.staff.assignmentpreview',
  'web.staff.assignmentupdate',
  'web.staff.cashpinreset',
  'web.roles',
  'web.roles.create',
  'web.roles.preview',
  'web.roles.update',
  'web.sites',
  'web.sites.create',
  'web.sites.update',
  'web.admin',
  'web.admin.write',
  'web.announcements',
  'web.announcements.create',
  'web.announcements.withdraw',
  'web.announcements.read',
  'web.accesscheck',
  'web.closures',
  'web.closures.preview',
  'web.closures.create',
  'web.closures.extend',
  'web.closures.undo',
  'web.fees',
  'web.fees.create',
  'web.fees.update',
  'web.gymdetails',
  'web.gymdetails.update',
  'web.gymdetails.insurance',
  'web.history',
  'web.monthlyreport',
  'web.monthlyreport.download',
  'web.messagetexts',
  'web.messagetexts.update',
  'web.messagetexts.delete',
  'web.notifications',
  'web.notifications.read',
  'web.notifications.readall',
  'web.offers',
  'web.offers.create',
  'web.offers.update',
  'web.offers.state',
  'web.offers.delete',
  'web.owneronboarding',
  'web.owneronboarding.create',
  'web.profilephotos',
  'web.profilephotos.save',
  'web.profilephotos.delete',
  'web.session',
  'web.session.activity',
  'web.setupchecklist',
  'web.setupchecklist.update',
  'web.subscription',
  'web.invitations',
  'web.invitations.resolve',
  'web.invitations.accept',
  'web.credentials.change',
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

const authProbeRoute = '/v1/me/context';
const authProbeSecretHeader = 'x-gymtrack-auth-probe';
const minimumAuthProbeSecretLength = 32;

function authProbeSecretMatches(headers: RequestRouteShape['headers'], expected: string | undefined): boolean {
  if (!headers || !expected || expected.length < minimumAuthProbeSecretLength) return false;
  const candidate = headers[authProbeSecretHeader];
  if (typeof candidate !== 'string') return false;
  const candidateBytes = Buffer.from(candidate, 'utf8');
  const expectedBytes = Buffer.from(expected, 'utf8');
  if (candidateBytes.length !== expectedBytes.length) return false;
  return timingSafeEqual(candidateBytes, expectedBytes);
}

export function isAuthProbeCompletion(input: {
  method: string;
  route: string;
  status: number | undefined;
  authFailure: AuthenticationFailure | undefined;
  headers?: RequestRouteShape['headers'];
  secret?: string;
}): boolean {
  return input.method === 'GET' &&
    input.route === authProbeRoute &&
    input.status === 401 &&
    input.authFailure === 'missing_bearer' &&
    authProbeSecretMatches(input.headers, input.secret);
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
