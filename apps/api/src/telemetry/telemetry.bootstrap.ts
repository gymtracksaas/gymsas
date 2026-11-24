import {
  readTelemetrySettings,
  telemetryDisabledDiagnostic,
  type TelemetryEnvironment,
} from './telemetry.config.js';
import type { Telemetry } from './telemetry.js';

export async function createAppTelemetry(
  env: TelemetryEnvironment,
): Promise<Telemetry | undefined> {
  const settings = readTelemetrySettings(env);
  const diagnostic = telemetryDisabledDiagnostic(settings);
  if (diagnostic) console.warn(diagnostic);
  if (!settings.enabled) return undefined;
  try {
    const { createTelemetry } = await import('./telemetry.js');
    return createTelemetry(settings);
  } catch {
    console.warn('[telemetry] disabled: initialization-failed');
    return undefined;
  }
}
