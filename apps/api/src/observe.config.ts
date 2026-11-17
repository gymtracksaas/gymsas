export type ObserveEnvironment = Record<string, string | undefined>;

/** Never forward raw URL queries, which can contain customer identifiers. */
export const observeQueryRedaction = /\?.*$/g;

/** Exact liveness/readiness paths, including harmless query strings and trailing slash. */
export const observeHealthIgnore = /^\/health(?:\/database)?\/?(?:\?.*)?$/;

export type ObserveSettings =
  | { enabled: false }
  | {
      enabled: true;
      appKey: string;
      appSecret: string;
      serviceVersion: string;
    };

export function readObserveSettings(env: ObserveEnvironment): ObserveSettings {
  if (env.VERCEL_ENV === 'production' || env.CI === 'true' || env.CI === '1') {
    return { enabled: false };
  }
  const hosted = env.VERCEL_ENV === 'preview';
  if (hosted && env.VERCEL_GIT_COMMIT_REF !== 'develop')
    return { enabled: false };
  if (
    !hosted &&
    (env.VERCEL === '1' || (env.VERCEL_ENV && env.VERCEL_ENV !== 'development'))
  ) {
    return { enabled: false };
  }

  const setting = env.OBSERVE_ENABLED ?? 'false';
  if (setting === 'false' || setting === '') return { enabled: false };
  if (setting !== 'true') {
    throw new Error('OBSERVE_ENABLED must be true or false');
  }

  const keyName = hosted ? 'OBSERVE_APP_KEY' : 'OBSERVE_LOCAL_APP_KEY';
  const secretName = hosted ? 'OBSERVE_APP_SECRET' : 'OBSERVE_LOCAL_APP_SECRET';
  const appKey = env[keyName]?.trim();
  const appSecret = env[secretName]?.trim();
  if (!appKey || !appSecret) {
    throw new Error(`OBSERVE_ENABLED requires ${keyName} and ${secretName}`);
  }

  return {
    enabled: true,
    appKey,
    appSecret,
    serviceVersion: hosted
      ? env.VERCEL_GIT_COMMIT_SHA?.trim() || 'unknown-revision'
      : 'local-dev',
  };
}
