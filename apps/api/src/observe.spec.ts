import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => {
  const forRoot = vi.fn(() => ({ module: class MockObserveModule {} }));
  const ObserveInstrument = class MockObserveInstrument {};
  const createObserveModule = vi.fn(() => ({
    ObserveModule: { forRoot },
    ObserveInstrument,
  }));
  return { createObserveModule, forRoot, ObserveInstrument };
});

vi.mock('@nestjs/observe', () => ({
  createObserveModule: sdk.createObserveModule,
}));

describe('NestJS Observe module bootstrap', () => {
  beforeEach(() => {
    vi.stubEnv('CI', '');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'develop');
    vi.resetModules();
    sdk.createObserveModule.mockClear();
    sdk.forRoot.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('does not construct the SDK when disabled', async () => {
    vi.stubEnv('OBSERVE_ENABLED', 'false');
    vi.stubEnv('VERCEL_ENV', 'preview');
    const fetchBefore = globalThis.fetch;

    const observe = await import('./observe.js');

    expect(sdk.createObserveModule).not.toHaveBeenCalled();
    expect(sdk.forRoot).not.toHaveBeenCalled();
    expect(observe.observeImports).toEqual([]);
    expect(observe.observeFactoryOptions).toEqual({});
    expect(globalThis.fetch).toBe(fetchBefore);
  });

  it('does not construct the SDK for production, even if explicitly enabled', async () => {
    vi.stubEnv('OBSERVE_ENABLED', 'true');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('OBSERVE_APP_KEY', 'synthetic-key');
    vi.stubEnv('OBSERVE_APP_SECRET', 'synthetic-secret');

    const observe = await import('./observe.js');

    expect(sdk.createObserveModule).not.toHaveBeenCalled();
    expect(sdk.forRoot).not.toHaveBeenCalled();
    expect(observe.observeImports).toEqual([]);
    expect(observe.observeFactoryOptions).toEqual({});
  });

  it('constructs one SDK module and instrument with conservative settings when enabled', async () => {
    vi.stubEnv('OBSERVE_ENABLED', 'true');
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('OBSERVE_APP_KEY', 'synthetic-key');
    vi.stubEnv('OBSERVE_APP_SECRET', 'synthetic-secret');

    const observe = await import('./observe.js');

    expect(sdk.createObserveModule).toHaveBeenCalledExactlyOnceWith({
      sourceContext: false,
      attachTraceIdToLogs: false,
    });
    expect(sdk.forRoot).toHaveBeenCalledOnce();
    expect(sdk.forRoot).toHaveBeenCalledWith(
      expect.objectContaining({
        appKey: 'synthetic-key',
        appSecret: 'synthetic-secret',
        outgoing: false,
        runtimeMetrics: false,
        forwardLogs: false,
        tracesSampleRate: 0.1,
        http: expect.objectContaining({
          capture: false,
          ignore: [expect.any(RegExp)],
          queryParamsObfuscateRegex: expect.any(RegExp),
        }),
      }),
    );
    expect(observe.observeImports).toHaveLength(1);
    expect(observe.observeFactoryOptions.instrument).toBe(
      sdk.ObserveInstrument,
    );
  });
  it('constructs the local application with its own credentials and version', async () => {
    vi.stubEnv('VERCEL', '');
    vi.stubEnv('VERCEL_ENV', 'development');
    vi.stubEnv('OBSERVE_ENABLED', 'true');
    vi.stubEnv('OBSERVE_LOCAL_APP_KEY', 'local-key');
    vi.stubEnv('OBSERVE_LOCAL_APP_SECRET', 'local-secret');
    vi.stubEnv('OBSERVE_APP_KEY', 'hosted-key');
    vi.stubEnv('OBSERVE_APP_SECRET', 'hosted-secret');
    await import('./observe.js');
    expect(sdk.forRoot).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        appKey: 'local-key',
        appSecret: 'local-secret',
        serviceVersion: 'local-dev',
      }),
    );
  });

  it.each(['feature/example', ''])(
    'does not construct the SDK for preview branch %s',
    async (branch) => {
      vi.stubEnv('OBSERVE_ENABLED', 'true');
      vi.stubEnv('VERCEL_ENV', 'preview');
      vi.stubEnv('VERCEL_GIT_COMMIT_REF', branch);
      const observe = await import('./observe.js');
      expect(sdk.createObserveModule).not.toHaveBeenCalled();
      expect(observe.observeImports).toEqual([]);
    },
  );

  it('does not construct the SDK in CI on develop', async () => {
    vi.stubEnv('OBSERVE_ENABLED', 'true');
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('CI', 'true');
    const observe = await import('./observe.js');
    expect(sdk.createObserveModule).not.toHaveBeenCalled();
    expect(observe.observeImports).toEqual([]);
  });
});
