import { defineConfig, devices } from "@playwright/test";
import { join } from "node:path";
import { assertManagedOrigins, assertSafeTarget, environment } from "./tests/e2e/environment";

assertSafeTarget();
const startServers = process.env.E2E_START_SERVERS === "1";
const web = new URL(environment.web);
const api = new URL(environment.api);
const artifacts = process.env.E2E_ARTIFACT_ROOT || ".";
const record = process.env.GYMTRACK_E2E_EVIDENCE === "record";
const journeyEvidence = {
  trace: record ? "retain-on-failure" as const : "off" as const,
  screenshot: record ? "only-on-failure" as const : "off" as const,
  video: record ? "on" as const : "off" as const,
};
if (record && (environment.name !== "isolated" || startServers)) {
  throw new Error("Recording requires the disposable isolated harness");
}
const profile = process.env.GYMTRACK_PERF_JOURNEY === "1";
if (profile && (environment.name !== "isolated" || startServers || process.env.CI)) {
  throw new Error("Performance measurement requires the disposable isolated harness");
}
if (startServers) assertManagedOrigins();

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: environment.timeout,
  expect: { timeout: 10000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  outputDir: join(artifacts, "test-results"),
  forbidOnly: Boolean(process.env.CI),
  reporter: [
    ["list"],
    [
      "html",
      { outputFolder: join(artifacts, "playwright-report"), open: "never" },
    ],
    ["junit", { outputFile: join(artifacts, "test-results/junit.xml") }],
    ["json", { outputFile: join(artifacts, "test-results/results.json") }],
    ...(environment.name === "isolated" ? [["./tests/e2e/journey-reporter.ts"] as [string]] : []),
  ],
  use: {
    baseURL: environment.web,
    actionTimeout: 10000,
    navigationTimeout: environment.timeout,
    trace: "off",
    screenshot: "off",
    video: "off",
    serviceWorkers: "block",
  },
  projects: profile ? [
    {
      name: "chromium-member-permissions",
      timeout: 180_000,
      testMatch: /(?:perf-baseline|owner-journey|authenticated-interactions|admin-directory|member-list|cash-checkout|session-scope|screen-requests|member-import|member-import-requests)\.spec\.ts/,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "chromium-journey-mobile",
      timeout: 180_000,
      testMatch: /(?:perf-baseline|owner-journey|authenticated-interactions|admin-directory|member-list|cash-checkout|member-import|member-import-requests)\.spec\.ts/,
      use: { ...devices["Pixel 7"], defaultBrowserType: "chromium" },
    },
  ] : [
    {
      name: "chromium-desktop",
      testMatch: /(?:authentication|legacy-regression|free-trial|admin-applications)\.spec\.ts/,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "chromium-mobile",
      testMatch: /(?:authentication|legacy-regression|free-trial)\.spec\.ts/,
      use: { ...devices["Pixel 7"], defaultBrowserType: "chromium" },
    },
    { name: "api", testMatch: /authorization\.spec\.ts/ },
    {
      name: "chromium-accounts",
      testMatch: /existing-accounts\.spec\.ts/,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "chromium-member-permissions",
      testMatch:
        /(?:member-(?:permissions|rollout|lifecycle|list|auto-archive)|member-picker|plan-(?:permissions|lifecycle)|owner-journey|setup-checklist|gym-export|cash-checkout|membership-(?:journey|permissions|validity|recovery|deadlines)|session-scope|validation-layers|admin-(?:directory|onboarding)|roles-staff|site-management|authenticated-interactions|theme|frontend-screens|screen-requests|member-import|member-import-requests|password-recovery|profile-photo|staff-schedule|member-answers)\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], ...journeyEvidence },
    },
    {
      name: "chromium-journey-mobile",
      testMatch: /(?:owner-journey|authenticated-interactions|admin-directory|frontend-screens|screen-requests|member-import|member-import-requests|cash-checkout|roles-staff|member-list|member-auto-archive)\.spec\.ts/,
      use: { ...devices["Pixel 7"], defaultBrowserType: "chromium", ...journeyEvidence },
    },
    ...(["Firefox", "Safari"] as const).map((device) => ({
      name: `${device === "Firefox" ? "firefox" : "webkit"}-journey-smoke`,
      testMatch: /(?:owner-journey|authenticated-interactions|profile-photo)\.spec\.ts/,
      use: { ...devices[`Desktop ${device}`], ...journeyEvidence },
    })),
  ],
  webServer: startServers
    ? [
        {
          command:
            "node --env-file-if-exists=apps/api/.env apps/api/dist/main.js",
          url: `${environment.api}/health`,
          reuseExistingServer: false,
          timeout: 60000,
          stdout: "ignore",
          stderr: "pipe",
          env: {
            PORT: api.port,
            CORS_ALLOWED_ORIGINS: environment.web,
          },
        },
        {
          command: `node apps/web/node_modules/next/dist/bin/next start apps/web --hostname 127.0.0.1 --port ${web.port}`,
          url: `${environment.web}/login`,
          reuseExistingServer: false,
          timeout: 60000,
          stdout: "ignore",
          stderr: "pipe",
        },
      ]
    : undefined,
});
