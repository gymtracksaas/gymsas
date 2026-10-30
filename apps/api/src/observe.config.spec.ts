import { readObserveSettings } from './observe.config.js';

describe('NestJS Observe rollout settings', () => {
  it('defaults to disabled without credentials', () => {
    expect(readObserveSettings({})).toEqual({ enabled: false });
    expect(readObserveSettings({ OBSERVE_ENABLED: 'false' })).toEqual({ enabled: false });
    expect(readObserveSettings({ OBSERVE_ENABLED: '' })).toEqual({ enabled: false });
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
      /requires OBSERVE_APP_KEY and OBSERVE_APP_SECRET/,
    );
    expect(() =>
      readObserveSettings({ OBSERVE_ENABLED: 'true', OBSERVE_APP_KEY: 'key' }),
    ).toThrow(/requires OBSERVE_APP_KEY and OBSERVE_APP_SECRET/);
    expect(() =>
      readObserveSettings({
        OBSERVE_ENABLED: 'true',
        OBSERVE_APP_KEY: ' ',
        OBSERVE_APP_SECRET: 'secret',
      }),
    ).toThrow(/requires OBSERVE_APP_KEY and OBSERVE_APP_SECRET/);
  });

  it('blocks production even when DEV credentials are accidentally supplied', () => {
    expect(() =>
      readObserveSettings({
        OBSERVE_ENABLED: 'true',
        VERCEL_ENV: 'production',
        OBSERVE_APP_KEY: 'key',
        OBSERVE_APP_SECRET: 'secret',
      }),
    ).toThrow(/production rollout is not approved/);
  });

  it('uses the exact Vercel revision and a distinguishable local fallback', () => {
    const creds = {
      OBSERVE_ENABLED: 'true',
      OBSERVE_APP_KEY: 'key',
      OBSERVE_APP_SECRET: 'secret',
    };
    expect(readObserveSettings(creds)).toEqual({
      enabled: true,
      appKey: 'key',
      appSecret: 'secret',
      serviceVersion: 'local-dev',
    });
    expect(
      readObserveSettings({ ...creds, VERCEL_GIT_COMMIT_SHA: 'abc123' }),
    ).toMatchObject({ serviceVersion: 'abc123' });
  });
});
