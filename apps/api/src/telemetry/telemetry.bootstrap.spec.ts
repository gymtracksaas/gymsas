import { beforeEach, describe, expect, it, vi } from 'vitest';

const telemetryModule = vi.hoisted(() => ({ createTelemetry: vi.fn() }));

vi.mock('./telemetry.js', () => ({
  createTelemetry: telemetryModule.createTelemetry,
}));

const { createAppTelemetry } = await import('./telemetry.bootstrap.js');

const enabledEnvironment = {
  GYMTRACK_TELEMETRY_MODE: 'grafana',
  GRAFANA_LOCAL_OTLP_ENDPOINT:
    'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp',
  GRAFANA_LOCAL_OTLP_HEADERS: 'Authorization=Basic synthetic-local',
};

describe('telemetry bootstrap', () => {
  beforeEach(() => {
    telemetryModule.createTelemetry.mockReset();
  });

  it('does not load or construct the SDK when telemetry is disabled', async () => {
    const telemetry = await createAppTelemetry({});
    expect(telemetry).toBeUndefined();
    expect(telemetryModule.createTelemetry).not.toHaveBeenCalled();
  });

  it('constructs the SDK once for valid enabled settings', async () => {
    const sentinel = { enabled: true };
    telemetryModule.createTelemetry.mockReturnValue(sentinel);
    const telemetry = await createAppTelemetry(enabledEnvironment);
    expect(telemetry).toBe(sentinel);
    expect(telemetryModule.createTelemetry).toHaveBeenCalledOnce();
  });

  it('ignores standard OTEL_* variables when constructing enabled settings', async () => {
    const sentinel = { enabled: true };
    telemetryModule.createTelemetry.mockReturnValue(sentinel);
    await createAppTelemetry({
      ...enabledEnvironment,
      OTEL_EXPORTER_OTLP_ENDPOINT: 'https://attacker.example.test',
      OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Basic attacker',
      OTEL_RESOURCE_ATTRIBUTES: 'service.name=attacker',
      OTEL_TRACES_SAMPLER: 'always_on',
    });
    expect(telemetryModule.createTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: 'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp',
        headers: { Authorization: 'Basic synthetic-local' },
      }),
    );
  });

  it('fails open with a bounded diagnostic when SDK construction throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    telemetryModule.createTelemetry.mockImplementation(() => {
      throw new Error('synthetic initialization failure with credential canary');
    });

    await expect(createAppTelemetry(enabledEnvironment)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '[telemetry] disabled: initialization-failed',
    );
    expect(warn.mock.calls.flat().join(' ')).not.toContain('canary');
    warn.mockRestore();
  });
});
