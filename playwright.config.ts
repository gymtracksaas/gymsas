import { defineConfig, devices } from "@playwright/test";
import { join } from "node:path";
import { assertManagedOrigins, assertSafeTarget, environment } from "./tests/e2e/environment";

assertSafeTarget();
const startServers = process.env.E2E_START_SERVERS === "1";
const web = new URL(environment.web);
const api = new URL(environment.api);
const artifacts = process.env.E2E_ARTIFACT_ROOT || ".";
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
  ],
  use: {
    baseURL: environment.web,
    actionTimeout: 10000,
    navigationTimeout: environment.timeout,
    // Auth traffic and DOM can contain credentials/PII. No automatic artifacts.
    trace: "off",
    screenshot: "off",
    video: "off",
    serviceWorkers: "block",
  },
  projects: [
    {
      name: "chromium-desktop",
      testMatch: /(?:authentication|legacy-regression|book-demo|admin-applications)\.spec\.ts/,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "chromium-mobile",
      testMatch: /(?:authentication|legacy-regression|book-demo)\.spec\.ts/,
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
        /(?:member-(?:permissions|rollout|lifecycle|list)|plan-(?:permissions|lifecycle)|owner-journey|membership-(?:journey|permissions|validity|recovery)|session-scope|validation-layers|admin-onboarding|roles-staff|authenticated-interactions)\.spec\.ts/,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "chromium-journey-mobile",
      testMatch: /(?:owner-journey|authenticated-interactions)\.spec\.ts/,
      use: { ...devices["Pixel 7"], defaultBrowserType: "chromium" },
    },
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
