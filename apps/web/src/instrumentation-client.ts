import { telemetryConfig } from "./lib/telemetry/config";

let routerTransitionStart: ((href: string, navigationType: string) => void) | undefined;

if (telemetryConfig().sentry) {
  void import("./lib/telemetry/sentry-browser")
    .then(({ initBrowserSentry }) => { routerTransitionStart = initBrowserSentry(); })
    .catch(() => {});
}

export function onRouterTransitionStart(href: string, navigationType: "push" | "replace" | "traverse") {
  try { routerTransitionStart?.(href, navigationType); } catch {}
}
