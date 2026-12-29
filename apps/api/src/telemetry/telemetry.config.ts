export type TelemetryEnvironment = Record<string, string | undefined>;

export type TelemetryDisabledReason =
  | 'mode-off'
  | 'mode-observe'
  | 'invalid-mode'
  | 'environment-excluded'
  | 'conflicting-observe-enabled'
  | 'missing-credentials'
  | 'invalid-endpoint'
  | 'invalid-headers'
  | 'invalid-release'
  | 'invalid-trace-sample-ratio';

export type TelemetrySettings =
  | {
      enabled: false;
      requested: boolean;
      reason: TelemetryDisabledReason;
    }
  | {
      enabled: true;
      endpoint: string;
      headers: Record<string, string>;
      traceSampleRatio: number;
      healthTraceSampleRatio: number;
      traceSigningKey?: string;
      authProbeSecret?: string;
      environment: 'development' | 'production';
      release: string;
    };

const supportedModes = new Set(['off', 'observe', 'grafana']);
const headerNamePattern = /^[A-Za-z0-9-]+$/;
const approvedIngestionHostSuffix = '.grafana.net';

const disabled = (
  requested: boolean,
  reason: TelemetryDisabledReason,
): TelemetrySettings => ({ enabled: false, requested, reason });

export function readTelemetrySettings(
  env: TelemetryEnvironment,
): TelemetrySettings {
  const rawMode = (env.GYMTRACK_TELEMETRY_MODE ?? 'off').trim() || 'off';
  const requested = rawMode === 'grafana';

  if (env.CI === 'true' || env.CI === '1') {
    return disabled(requested, 'environment-excluded');
  }

  const production = env.VERCEL_ENV === 'production';
  const preview = env.VERCEL_ENV === 'preview';
  if (production && env.VERCEL !== '1') {
    return disabled(requested, 'environment-excluded');
  }
  if (preview && env.VERCEL_GIT_COMMIT_REF !== 'develop') {
    return disabled(requested, 'environment-excluded');
  }
  if (
    !production &&
    !preview &&
    (env.VERCEL === '1' || (env.VERCEL_ENV && env.VERCEL_ENV !== 'development'))
  ) {
    return disabled(requested, 'environment-excluded');
  }

  if (!supportedModes.has(rawMode)) {
    return disabled(requested, 'invalid-mode');
  }
  if (rawMode === 'off') {
    return disabled(requested, 'mode-off');
  }
  if (rawMode === 'observe') {
    return disabled(requested, 'mode-observe');
  }
  if (env.OBSERVE_ENABLED === 'true') {
    return disabled(requested, 'conflicting-observe-enabled');
  }

  const credentialPrefix = production ? 'GRAFANA_PROD' : preview ? 'GRAFANA' : 'GRAFANA_LOCAL';
  const rawEndpoint = env[`${credentialPrefix}_OTLP_ENDPOINT`]?.trim();
  const rawHeaders = env[`${credentialPrefix}_OTLP_HEADERS`]?.trim();
  if (!rawEndpoint || !rawHeaders) {
    return disabled(requested, 'missing-credentials');
  }
  const endpoint = normalizeOtlpEndpoint(rawEndpoint);
  if (!endpoint) return disabled(requested, 'invalid-endpoint');
  const headers = parseOtlpHeaders(rawHeaders);
  if (!headers) return disabled(requested, 'invalid-headers');

  const revision = env.VERCEL_GIT_COMMIT_SHA?.trim();
  const release = production
    ? revision || env.GYMTRACK_TELEMETRY_RELEASE?.trim() || ''
    : preview
      ? revision || 'unknown-revision'
      : env.GYMTRACK_TELEMETRY_RELEASE?.trim() || 'local-dev';
  if (production && !/^[a-f0-9]{40}$/.test(release)) {
    return disabled(requested, 'invalid-release');
  }

  const traceSampleRatio = parseTraceSampleRatio(
    env.GYMTRACK_TELEMETRY_TRACE_SAMPLE_RATIO,
    1,
  );
  const healthTraceSampleRatio = parseTraceSampleRatio(
    env.GYMTRACK_TELEMETRY_HEALTH_TRACE_SAMPLE_RATIO,
    0,
  );
  if (traceSampleRatio === null || healthTraceSampleRatio === null) {
    return disabled(requested, 'invalid-trace-sample-ratio');
  }

  const traceSigningKey = env.GYMTRACK_TRACE_SIGNING_KEY?.trim();
  const authProbeSecret = env.GYMTRACK_AUTH_PROBE_SECRET?.trim();
  return {
    enabled: true,
    ...(traceSigningKey && traceSigningKey.length >= 32 ? { traceSigningKey } : {}),
    ...(authProbeSecret && authProbeSecret.length >= 32 ? { authProbeSecret } : {}),
    endpoint,
    headers,
    traceSampleRatio,
    healthTraceSampleRatio,
    environment: production ? 'production' : 'development',
    release,
  };
}

export function telemetryDisabledDiagnostic(
  settings: TelemetrySettings,
): string | null {
  if (settings.enabled || !settings.requested) return null;
  return `[telemetry] disabled: ${settings.reason}`;
}

export function otlpSignalUrl(endpoint: string, signal: string): string {
  return `${endpoint}/v1/${signal}`;
}

function normalizeOtlpEndpoint(value: string | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  if (!parsed.hostname.endsWith(approvedIngestionHostSuffix)) return null;
  const { pathname } = parsed;
  let end = pathname.length;
  while (end > 0 && pathname[end - 1] === '/') end--;
  return `${parsed.origin}${pathname.slice(0, end)}`;
}

function parseOtlpHeaders(value: string | undefined): Record<string, string> | null {
  const raw = value?.trim();
  if (!raw) return null;
  const headers: Record<string, string> = {};
  for (const entry of raw.split(',')) {
    const separator = entry.indexOf('=');
    if (separator <= 0) return null;
    const name = entry.slice(0, separator).trim();
    const headerValue = entry.slice(separator + 1).trim();
    if (!headerNamePattern.test(name)) return null;
    if (!headerValue || /[\r\n]/.test(headerValue)) return null;
    if (Object.hasOwn(headers, name)) return null;
    headers[name] = headerValue;
  }
  return Object.keys(headers).length > 0 ? headers : null;
}

function parseTraceSampleRatio(
  value: string | undefined,
  fallback: number,
): number | null {
  const raw = value?.trim();
  if (!raw) return fallback;
  const ratio = Number(raw);
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) return null;
  return ratio;
}
