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
