import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import { telemetryEnvironment, validRelease } from "./src/lib/telemetry/policy.ts";

const environment = telemetryEnvironment(process.env);
const release = validRelease(process.env.VERCEL_GIT_COMMIT_SHA) ?? validRelease(process.env.NEXT_PUBLIC_TELEMETRY_RELEASE);
const allowed = environment !== "disabled" && release !== null;

const nextConfig: NextConfig = {
  poweredByHeader: false,
  env: {
    NEXT_PUBLIC_TELEMETRY_ALLOWED: String(allowed),
    NEXT_PUBLIC_TELEMETRY_RELEASE: release ?? "",
    NEXT_PUBLIC_TELEMETRY_ENVIRONMENT: allowed ? environment : "disabled",
  },
  experimental: {
    cpus: 2,
    optimizePackageImports: ["radix-ui", "@ui-sdk/react"],
  },
  async redirects() {
    return [{ source: "/book-demo/:path*", destination: "/free-trial/:path*", permanent: true }];
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
      ],
    }];
  },
};

export default allowed && process.env.NEXT_PUBLIC_SENTRY_ENABLED === "true"
  ? withSentryConfig(nextConfig, {
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      authToken: process.env.SENTRY_AUTH_TOKEN,
      telemetry: false,
      tunnelRoute: false,
      silent: true,
      buildTimeInstrumentation: false,
      sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN, deleteSourcemapsAfterUpload: true },
      release: { name: release, create: Boolean(process.env.SENTRY_AUTH_TOKEN), finalize: Boolean(process.env.SENTRY_AUTH_TOKEN) },
    })
  : nextConfig;
