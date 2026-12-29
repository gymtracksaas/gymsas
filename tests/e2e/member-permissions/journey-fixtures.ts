import { test as baseTest, expect, type BrowserContext } from "@playwright/test";

import { signIn } from "./browser-steps.ts";
import {
  DEFAULT_ACTIVATED_ACTIONS,
  JOURNEY_FIXTURES,
  LOCAL_WEB_URL,
  journeyTemplatePort,
  startMemberAcceptanceHarness,
  type HarnessOptions,
  type MemberAcceptanceHarness,
} from "./local-harness.ts";

export type JourneyWorkerFixtures = {
  acceptance: MemberAcceptanceHarness;
  activatedActions: readonly string[];
  autoArchive: boolean;
  webApiResponseStatus: HarnessOptions["webApiResponseStatus"];
  webApiResponseCompletion: HarnessOptions["webApiResponseCompletion"];
  webApiRequestAborted: HarnessOptions["webApiRequestAborted"];
};

export const test = baseTest.extend<{}, JourneyWorkerFixtures>({
  baseURL: LOCAL_WEB_URL,
  page: async ({ page }, use, testInfo) => {
    if (process.env.GYMTRACK_PERF_JOURNEY !== "1") return use(page);
    const { profilePage } = await import("./performance.ts");
    await profilePage(page, use, testInfo, "primary");
  },
  activatedActions: [DEFAULT_ACTIVATED_ACTIONS, { option: true, scope: "worker" }],
  autoArchive: [false, { option: true, scope: "worker" }],
  webApiResponseStatus: [undefined, { option: true, scope: "worker" }],
  webApiResponseCompletion: [undefined, { option: true, scope: "worker" }],
  webApiRequestAborted: [undefined, { option: true, scope: "worker" }],
  acceptance: [
    async ({ activatedActions, autoArchive, webApiResponseStatus, webApiResponseCompletion, webApiRequestAborted }, use) => {
      const acceptance = await startMemberAcceptanceHarness(activatedActions, {
        templatePort: journeyTemplatePort(),
        autoArchive,
        webApiResponseStatus,
        webApiResponseCompletion,
        webApiRequestAborted,
      });
      try {
        await use(acceptance);
      } finally {
        await acceptance.stop();
      }
    },
    { scope: "worker", auto: true, timeout: 300_000 },
  ],
});

export const noCustomActionsTest = test.extend<{}, JourneyWorkerFixtures>({
  activatedActions: [],
});

export const memberActionsTest = test.extend<{}, JourneyWorkerFixtures>({
  activatedActions: ["members.read", "members.create", "members.update"],
});

type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;
const ownerStates = new WeakMap<MemberAcceptanceHarness, Promise<StorageState>>();

export const ownerFunctionalTest = noCustomActionsTest.extend({
  storageState: async ({ acceptance, browser }, use) => {
    let state = ownerStates.get(acceptance);
    if (!state) {
      state = (async () => {
        const context = await browser.newContext();
        try {
          await signIn(await context.newPage(), JOURNEY_FIXTURES.owner);
          return await context.storageState();
        } finally {
          await context.close();
        }
      })();
      ownerStates.set(acceptance, state);
    }
    await use(await state);
  },
});

export { expect };
