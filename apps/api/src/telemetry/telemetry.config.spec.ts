import {
  otlpSignalUrl,
  readTelemetrySettings,
  telemetryDisabledDiagnostic,
} from './telemetry.config.js';

const localCredentials = {
  GYMTRACK_TELEMETRY_MODE: 'grafana',
  GRAFANA_LOCAL_OTLP_ENDPOINT:
    'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp',
  GRAFANA_LOCAL_OTLP_HEADERS: 'Authorization=Basic synthetic-local',
};

const hostedCredentials = {
  GYMTRACK_TELEMETRY_MODE: 'grafana',
  VERCEL_ENV: 'preview',
  VERCEL_GIT_COMMIT_REF: 'develop',
  GRAFANA_OTLP_ENDPOINT: 'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp',
  GRAFANA_OTLP_HEADERS: 'Authorization=Basic synthetic-hosted',
};

describe('telemetry settings', () => {
  it('is disabled by default without constructing a requested diagnostic', () => {
    expect(readTelemetrySettings({})).toEqual({
      enabled: false,
      requested: false,
      reason: 'mode-off',
    });
    expect(telemetryDisabledDiagnostic(readTelemetrySettings({}))).toBeNull();
  });

  it.each(['TRUE', 'on', 'grafanaa'])(
    'rejects unsupported mode %j without throwing',
    (mode) => {
      expect(readTelemetrySettings({ GYMTRACK_TELEMETRY_MODE: mode })).toEqual({
        enabled: false,
        requested: false,
        reason: 'invalid-mode',
      });
    },
  );

  it('never activates the legacy Observe mode', () => {
    expect(
      readTelemetrySettings({ GYMTRACK_TELEMETRY_MODE: 'observe' }),
    ).toMatchObject({ enabled: false, reason: 'mode-observe' });
  });

  it.each([
    { CI: 'true' },
    { CI: '1' },
    { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'feature/example' },
    { VERCEL_ENV: 'preview' },
    { VERCEL_ENV: 'production' },
    { VERCEL: '1' },
    { VERCEL_ENV: 'staging' },
  ])('keeps excluded environments disabled: %j', (environment) => {
    expect(
      readTelemetrySettings({ ...environment, GYMTRACK_TELEMETRY_MODE: 'grafana' }),
    ).toMatchObject({ enabled: false, reason: 'environment-excluded' });
  });

  it('requires production ingestion credentials and a full release SHA', () => {
    const production = {
      ...hostedCredentials,
      VERCEL: '1',
      VERCEL_ENV: 'production',
      GYMTRACK_TELEMETRY_RELEASE: 'a'.repeat(40),
    };
    expect(readTelemetrySettings(production)).toMatchObject({
      enabled: false,
      reason: 'missing-credentials',
    });
    const configured = {
      ...production,
      GRAFANA_PROD_OTLP_ENDPOINT: hostedCredentials.GRAFANA_OTLP_ENDPOINT,
      GRAFANA_PROD_OTLP_HEADERS: 'Authorization=Basic synthetic-production',
    };
    expect(readTelemetrySettings(configured)).toMatchObject({
      enabled: true,
      environment: 'production',
      release: production.GYMTRACK_TELEMETRY_RELEASE,
      headers: { Authorization: 'Basic synthetic-production' },
    });
    expect(readTelemetrySettings({ ...configured, GYMTRACK_TELEMETRY_RELEASE: 'dev' }))
      .toMatchObject({ enabled: false, reason: 'invalid-release' });
    expect(readTelemetrySettings({ ...configured, VERCEL_GIT_COMMIT_SHA: 'b'.repeat(40) }))
      .toMatchObject({ enabled: true, release: 'b'.repeat(40) });
    expect(readTelemetrySettings({ ...configured, GYMTRACK_TELEMETRY_MODE: 'off' }))
      .toMatchObject({ enabled: false, reason: 'mode-off' });
    expect(readTelemetrySettings({ ...configured, CI: 'true' }))
      .toMatchObject({ enabled: false, reason: 'environment-excluded' });
  });

  it('refuses to run alongside an enabled Observe integration', () => {
    expect(
      readTelemetrySettings({
        ...localCredentials,
        OBSERVE_ENABLED: 'true',
      }),
    ).toMatchObject({ enabled: false, reason: 'conflicting-observe-enabled' });
  });

  it('fails open when credentials are missing instead of throwing', () => {
    expect(
      readTelemetrySettings({ GYMTRACK_TELEMETRY_MODE: 'grafana' }),
    ).toMatchObject({ enabled: false, reason: 'missing-credentials' });
    expect(
      telemetryDisabledDiagnostic(
        readTelemetrySettings({ GYMTRACK_TELEMETRY_MODE: 'grafana' }),
      ),
    ).toBe('[telemetry] disabled: missing-credentials');
  });

  it('never falls back between hosted and local credentials', () => {
    expect(
      readTelemetrySettings({
        GYMTRACK_TELEMETRY_MODE: 'grafana',
        GRAFANA_OTLP_ENDPOINT: hostedCredentials.GRAFANA_OTLP_ENDPOINT,
        GRAFANA_OTLP_HEADERS: hostedCredentials.GRAFANA_OTLP_HEADERS,
      }),
    ).toMatchObject({ enabled: false, reason: 'missing-credentials' });
    expect(
      readTelemetrySettings({
        ...hostedCredentials,
        GRAFANA_OTLP_ENDPOINT: undefined,
        GRAFANA_OTLP_HEADERS: undefined,
        GRAFANA_LOCAL_OTLP_ENDPOINT: localCredentials.GRAFANA_LOCAL_OTLP_ENDPOINT,
        GRAFANA_LOCAL_OTLP_HEADERS: localCredentials.GRAFANA_LOCAL_OTLP_HEADERS,
      }),
    ).toMatchObject({ enabled: false, reason: 'missing-credentials' });
  });

  it.each([
    'http://otlp-gateway-prod-eu-west-0.grafana.net/otlp',
    'https://telemetry.example.test/otlp',
    'https://user:secret@otlp-gateway-prod-eu-west-0.grafana.net/otlp',
    'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp?x=1',
    'not-a-url',
  ])('rejects non-approved endpoint %j without echoing it', (endpoint) => {
    const settings = readTelemetrySettings({
      ...localCredentials,
      GRAFANA_LOCAL_OTLP_ENDPOINT: endpoint,
    });
    expect(settings).toMatchObject({ enabled: false, reason: 'invalid-endpoint' });
    expect(JSON.stringify(settings)).not.toContain('secret');
  });

  it.each([
    'Authorization',
    'Authorization=',
    'Bad Header=value',
    'Authorization=one,Authorization=two',
    'Authorization=line\nbreak',
  ])('rejects malformed headers %j', (headers) => {
    expect(
      readTelemetrySettings({
        ...localCredentials,
        GRAFANA_LOCAL_OTLP_HEADERS: headers,
      }),
    ).toMatchObject({ enabled: false, reason: 'invalid-headers' });
  });

  it.each(['-0.1', '1.1', 'not-a-number', ''])(
    'rejects invalid application sample ratio %j except an absent value',
    (ratio) => {
      const settings = readTelemetrySettings({
        ...localCredentials,
        GYMTRACK_TELEMETRY_TRACE_SAMPLE_RATIO: ratio,
      });
      if (ratio === '') {
        expect(settings).toMatchObject({ enabled: true, traceSampleRatio: 1 });
      } else {
        expect(settings).toMatchObject({
          enabled: false,
          reason: 'invalid-trace-sample-ratio',
        });
      }
    },
  );

  it.each(['-0.1', '1.1', 'not-a-number'])(
    'rejects invalid health sample ratio %j',
    (ratio) => {
      expect(
        readTelemetrySettings({
          ...localCredentials,
          GYMTRACK_TELEMETRY_HEALTH_TRACE_SAMPLE_RATIO: ratio,
        }),
      ).toMatchObject({ enabled: false, reason: 'invalid-trace-sample-ratio' });
    },
  );

  it('uses separate application and health trace sampling ratios', () => {
    expect(
      readTelemetrySettings({
        ...localCredentials,
        GYMTRACK_TELEMETRY_TRACE_SAMPLE_RATIO: '0.25',
        GYMTRACK_TELEMETRY_HEALTH_TRACE_SAMPLE_RATIO: '0.01',
      }),
    ).toMatchObject({
      enabled: true,
      traceSampleRatio: 0.25,
      healthTraceSampleRatio: 0.01,
    });
  });

  it('enables local development with local credentials only', () => {
    expect(readTelemetrySettings(localCredentials)).toEqual({
      enabled: true,
      endpoint: 'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp',
      headers: { Authorization: 'Basic synthetic-local' },
      traceSampleRatio: 1,
      healthTraceSampleRatio: 0,
      environment: 'development',
      release: 'local-dev',
    });
  });

  it('accepts only an auth probe secret of at least 32 characters', () => {
    const secret = 'a'.repeat(32);
    expect(
      readTelemetrySettings({
        ...localCredentials,
        GYMTRACK_AUTH_PROBE_SECRET: secret,
      }),
    ).toMatchObject({ enabled: true, authProbeSecret: secret });
    expect(
      readTelemetrySettings({
        ...localCredentials,
        GYMTRACK_AUTH_PROBE_SECRET: 'a'.repeat(31),
      }),
    ).not.toHaveProperty('authProbeSecret');
  });

  it('uses an explicit release tag for local runs when provided', () => {
    expect(
      readTelemetrySettings({
        ...localCredentials,
        GYMTRACK_TELEMETRY_RELEASE: '2eab1fb2a547573c13adf40c4f592751ffce57a5',
      }),
    ).toMatchObject({
      enabled: true,
      environment: 'development',
      release: '2eab1fb2a547573c13adf40c4f592751ffce57a5',
    });
  });

  it('enables hosted develop with hosted credentials and the deployment revision', () => {
    expect(
      readTelemetrySettings({
        ...hostedCredentials,
        VERCEL_GIT_COMMIT_SHA: 'abc123',
      }),
    ).toEqual({
      enabled: true,
      endpoint: 'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp',
      headers: { Authorization: 'Basic synthetic-hosted' },
      traceSampleRatio: 1,
      healthTraceSampleRatio: 0,
      environment: 'development',
      release: 'abc123',
    });
  });

  it('ignores unrelated standard OTEL_* environment variables', () => {
    const settings = readTelemetrySettings({
      ...localCredentials,
      OTEL_EXPORTER_OTLP_ENDPOINT: 'https://attacker.example.test',
      OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Basic attacker',
      OTEL_RESOURCE_ATTRIBUTES: 'service.name=attacker',
      OTEL_TRACES_SAMPLER: 'always_on',
    });
    expect(settings).toMatchObject({
      enabled: true,
      endpoint: 'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp',
      headers: { Authorization: 'Basic synthetic-local' },
    });
  });

  it.each([
    ['///', ''],
    ['/otlp//collector///', '/otlp//collector'],
  ])('removes trailing slashes from endpoint path %s', (path, expectedPath) => {
    const origin = 'https://otlp-gateway-prod-eu-west-0.grafana.net';
    expect(
      readTelemetrySettings({
        ...localCredentials,
        GRAFANA_LOCAL_OTLP_ENDPOINT: origin + path,
      }),
    ).toMatchObject({ enabled: true, endpoint: origin + expectedPath });
  });

  it('appends signal paths to the approved endpoint', () => {
    expect(
      otlpSignalUrl('https://otlp-gateway-prod-eu-west-0.grafana.net/otlp', 'traces'),
    ).toBe(
      'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp/v1/traces',
    );
  });
});
