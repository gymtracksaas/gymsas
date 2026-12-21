export type Screen = "dashboard" | "members_list" | "memberships_list" | "plans_list" | "first_site";

export type ProductEvent =
  | { event: "screen_viewed"; screen: Screen }
  | { event: "first_site_submit_attempted" }
  | { event: "first_site_completion_observed" }
  | { event: "first_site_submit_failed"; reason: "invalid" | "denied" | "blocked" | "uncertain" };

export function screenForPath(path: string): Screen | null {
  switch (path) {
    case "/dashboard": return "dashboard";
    case "/dashboard/members": return "members_list";
    case "/dashboard/memberships": return "memberships_list";
    case "/dashboard/plans": return "plans_list";
    case "/onboarding/first-site": return "first_site";
    default: return null;
  }
}

export function telemetryEnvironment(env: NodeJS.ProcessEnv) {
  if (env.VERCEL_ENV === "production") {
    return env.VERCEL === "1" && env.GYMTRACK_WEB_TELEMETRY_PRODUCTION === "true" ? "production" : "disabled";
  }
  if (env.VERCEL === "1" || env.VERCEL_ENV) {
    return env.VERCEL_ENV === "preview" && env.VERCEL_GIT_COMMIT_REF === "develop" ? "preproduction" : "disabled";
  }
  if (env.CI === "true" || env.CI === "1") return "disabled";
  return env.NODE_ENV === "development" ? "development" : "disabled";
}

const defaultTracesSampleRate: Record<string, number> = { development: 0, preproduction: 0.2, production: 0.1 };

export function tracesSampleRate(sentry: boolean, environment: string | undefined, tracing: string | undefined, override: string | undefined): number | null {
  const fallback = environment === undefined ? undefined : defaultTracesSampleRate[environment];
  if (!sentry || tracing !== "true" || fallback === undefined) return null;
  const rate = override === undefined || override === "" ? fallback
    : /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(override) ? Number(override) : 0;
  return rate > 0 ? rate : null;
}

export function validRelease(value: string | undefined): string | null {
  return value && /^[a-f0-9]{40}$/.test(value) ? value : null;
}

export function parseProductEvent(event: string, properties: Record<string, unknown>): ProductEvent | null {
  switch (event) {
    case "screen_viewed": {
      const screen = properties.screen;
      if (screen === "dashboard" || screen === "members_list" || screen === "memberships_list" || screen === "plans_list" || screen === "first_site") return { event, screen };
      return null;
    }
    case "first_site_submit_attempted":
    case "first_site_completion_observed": return { event };
    case "first_site_submit_failed": {
      const reason = properties.reason;
      if (reason === "invalid" || reason === "denied" || reason === "blocked" || reason === "uncertain") return { event, reason };
      return null;
    }
    default: return null;
  }
}
