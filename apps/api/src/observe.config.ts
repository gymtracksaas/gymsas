export type ObserveEnvironment = Record<string, string | undefined>;

/** Never forward raw URL queries, which can contain customer identifiers. */
export const observeQueryRedaction = /\?.*$/g;

/** Exact liveness/readiness paths, including harmless query strings and trailing slash. */
export const observeHealthIgnore = /^\/health(?:\/database)?\/?(?:\?.*)?$/;

export type ObserveSettings =
  | { enabled: false }
  | { enabled: true; appKey: string; appSecret: string; serviceVersion: string };

/** Parse the GymTrack rollout switch strictly; never infer enablement from a truthy string. */
export function readObserveSettings(env: ObserveEnvironment): ObserveSettings {
  // A telemetry switch must never prevent the live API from starting.
  // Production rollout requires a separately approved GYM-50 code change.
  if (env.VERCEL_ENV === 'production') return { enabled: false };

  const setting = env.OBSERVE_ENABLED ?? 'false';
  if (setting === 'false' || setting === '') return { enabled: false };
  if (setting !== 'true') {
    throw new Error('OBSERVE_ENABLED must be true or false');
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
