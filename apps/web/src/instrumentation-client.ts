import { telemetryConfig } from "./lib/telemetry/config";

if (telemetryConfig().sentry) {
  void import("./lib/telemetry/sentry-browser").then(({ initBrowserSentry }) => initBrowserSentry()).catch(() => {});
}
