import {
  observeHealthIgnore,
  observeQueryRedaction,
  readObserveSettings,
} from './observe.config.js';

describe('NestJS Observe rollout settings', () => {
  it('defaults to disabled without credentials', () => {
    expect(readObserveSettings({})).toEqual({ enabled: false });
    expect(readObserveSettings({ OBSERVE_ENABLED: 'false' })).toEqual({
      enabled: false,
    });
    expect(readObserveSettings({ OBSERVE_ENABLED: '' })).toEqual({
      enabled: false,
    });
  });

  it('rejects unexpected switch values rather than treating them as true', () => {
    for (const value of ['TRUE', '1', 'yes', ' false ']) {
      expect(() => readObserveSettings({ OBSERVE_ENABLED: value })).toThrow(
        /OBSERVE_ENABLED must be true or false/,
      );
    }
  });

  it('requires both server credentials when explicitly enabled', () => {
    expect(() => readObserveSettings({ OBSERVE_ENABLED: 'true' })).toThrow(
      /requires OBSERVE_LOCAL_APP_KEY and OBSERVE_LOCAL_APP_SECRET/,
    );
    expect(() =>
      readObserveSettings({
        OBSERVE_ENABLED: 'true',
        OBSERVE_LOCAL_APP_KEY: 'key',
      }),
    ).toThrow(/requires OBSERVE_LOCAL_APP_KEY and OBSERVE_LOCAL_APP_SECRET/);
    expect(() =>
      readObserveSettings({
        OBSERVE_ENABLED: 'true',
        OBSERVE_LOCAL_APP_KEY: ' ',
        OBSERVE_LOCAL_APP_SECRET: 'secret',
      }),
    ).toThrow(/requires OBSERVE_LOCAL_APP_KEY and OBSERVE_LOCAL_APP_SECRET/);
  });

  it('never makes production unavailable because monitoring was enabled accidentally', () => {
    expect(
      readObserveSettings({
        OBSERVE_ENABLED: 'true',
        VERCEL_ENV: 'production',
      }),
    ).toEqual({ enabled: false });
    expect(
      readObserveSettings({
        OBSERVE_ENABLED: 'true',
        VERCEL_ENV: 'production',
        OBSERVE_APP_KEY: 'key',
        OBSERVE_APP_SECRET: 'secret',
      }),
    ).toEqual({ enabled: false });
    expect(
      readObserveSettings({
        OBSERVE_ENABLED: 'invalid',
        VERCEL_ENV: 'production',
      }),
    ).toEqual({ enabled: false });
  });

  it('redacts the entire URL query string while preserving route paths', () => {
    expect(observeQueryRedaction.global).toBe(true);
    expect(
      '/v1/members?email=customer@example.test&memberId=123'.replace(
        observeQueryRedaction,
        '[REDACTED]',
      ),
    ).toBe('/v1/members[REDACTED]');
    expect(
      '/v1/members?first=1?second=2\nthird=3'.replace(
        observeQueryRedaction,
        '[REDACTED]',
      ),
    ).toBe('/v1/members[REDACTED]');
    expect('/health'.replace(observeQueryRedaction, '[REDACTED]')).toBe(
      '/health',
    );
  });

  it('ignores health URLs with query strings but not other routes', () => {
    for (const url of [
      '/health',
      '/health/',
      '/health?probe=1',
      '/health/database',
      '/health/database/',
      '/health/database?probe=1',
    ]) {
      expect(observeHealthIgnore.test(url), url).toBe(true);
    }
    for (const url of [
      '/healthcheck',
      '/health/database/deeper',
      '/v1/health',
      '/members?status=active',
    ]) {
      expect(observeHealthIgnore.test(url), url).toBe(false);
    }
  });

  it('isolates local credentials and uses the hosted revision only for develop', () => {
    const creds = {
      OBSERVE_ENABLED: 'true',
      OBSERVE_APP_KEY: 'hosted-key',
      OBSERVE_APP_SECRET: 'hosted-secret',
      OBSERVE_LOCAL_APP_KEY: 'key',
      OBSERVE_LOCAL_APP_SECRET: 'secret',
    };
    expect(readObserveSettings(creds)).toEqual({
      enabled: true,
      appKey: 'key',
      appSecret: 'secret',
      serviceVersion: 'local-dev',
    });
    expect(
      readObserveSettings({
        ...creds,
        VERCEL_ENV: 'preview',
        VERCEL_GIT_COMMIT_REF: 'develop',
        VERCEL_GIT_COMMIT_SHA: 'abc123',
      }),
    ).toMatchObject({
      appKey: 'hosted-key',
      appSecret: 'hosted-secret',
      serviceVersion: 'abc123',
    });
  });
  it.each([
    { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'feature/example' },
    { VERCEL_ENV: 'preview' },
    { VERCEL: '1' },
    { VERCEL_ENV: 'unknown' },
    { CI: 'true' },
    { CI: '1', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'develop' },
  ])(
    'disables excluded environments before reading credentials: %j',
    (environment) => {
      expect(
        readObserveSettings({ ...environment, OBSERVE_ENABLED: 'invalid' }),
      ).toEqual({ enabled: false });
    },
  );

  it('requires hosted credentials without falling back to local credentials', () => {
    expect(() =>
      readObserveSettings({
        OBSERVE_ENABLED: 'true',
        VERCEL_ENV: 'preview',
        VERCEL_GIT_COMMIT_REF: 'develop',
        OBSERVE_LOCAL_APP_KEY: 'local',
        OBSERVE_LOCAL_APP_SECRET: 'local',
      }),
    ).toThrow(/requires OBSERVE_APP_KEY and OBSERVE_APP_SECRET/);
  });

  it('does not reuse hosted credentials locally', () => {
    expect(() =>
      readObserveSettings({
        OBSERVE_ENABLED: 'true',
        OBSERVE_APP_KEY: 'hosted',
        OBSERVE_APP_SECRET: 'hosted',
      }),
    ).toThrow(/OBSERVE_LOCAL_APP_KEY/);
  });
});
