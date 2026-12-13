import {
  readTelemetrySettings,
  telemetryDisabledDiagnostic,
  type TelemetryEnvironment,
} from './telemetry.config.js';
import type { Telemetry } from './telemetry.js';
import {
  setActiveTelemetryRuntime,
} from './telemetry.runtime.js';

export async function createAppTelemetry(
  env: TelemetryEnvironment,
): Promise<Telemetry | undefined> {
  const journeyKey = env.GYMTRACK_TRACE_SIGNING_KEY;
  if (env.GYMTRACK_PERF_JOURNEY === '1' && env.E2E_ENVIRONMENT === 'isolated' &&
      !env.VERCEL && env.DATABASE_URL?.startsWith('postgresql://gymtrack_runtime@127.0.0.1:') &&
      journeyKey && /^[a-f0-9]{64}$/.test(journeyKey)) {
    const { createJourneyTelemetry } = await import('./telemetry.journey.js');
    const telemetry = createJourneyTelemetry(journeyKey);
    setActiveTelemetryRuntime(telemetry);
    return telemetry;
  }
  const settings = readTelemetrySettings(env);
  const diagnostic = telemetryDisabledDiagnostic(settings);
  if (diagnostic) console.warn(diagnostic);
  if (!settings.enabled) {
    setActiveTelemetryRuntime(undefined);
    return undefined;
  }
  try {
    const { createTelemetry } = await import('./telemetry.js');
    const telemetry = createTelemetry(settings);
    setActiveTelemetryRuntime(telemetry);
    return telemetry;
  } catch {
    setActiveTelemetryRuntime(undefined);
    console.warn('[telemetry] disabled: initialization-failed');
    return undefined;
  }
}
