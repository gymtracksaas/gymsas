export type ObserveEnvironment = Record<string, string | undefined>;

export type ObserveSettings =
  | { enabled: false }
  | { enabled: true; appKey: string; appSecret: string; serviceVersion: string };

/** Parse the GymTrack rollout switch strictly; never infer enablement from a truthy string. */
export function readObserveSettings(env: ObserveEnvironment): ObserveSettings {
  const setting = env.OBSERVE_ENABLED ?? 'false';
  if (setting === 'false' || setting === '') return { enabled: false };
  if (setting !== 'true') {
    throw new Error('OBSERVE_ENABLED must be true or false');
  }

  // GYM-50 owns a separately reviewed production rollout; DEV configuration
  // must never accidentally instrument an existing production deployment.
  if (env.VERCEL_ENV === 'production') {
    throw new Error('NestJS Observe production rollout is not approved (GYM-50)');
  }

  const appKey = env.OBSERVE_APP_KEY?.trim();
  const appSecret = env.OBSERVE_APP_SECRET?.trim();
  if (!appKey || !appSecret) {
    throw new Error('OBSERVE_ENABLED requires OBSERVE_APP_KEY and OBSERVE_APP_SECRET');
  }

  return {
    enabled: true,
    appKey,
    appSecret,
    serviceVersion: env.VERCEL_GIT_COMMIT_SHA?.trim() || 'local-dev',
  };
}
