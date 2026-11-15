import { test as baseTest, expect } from "@playwright/test";

import {
  DEFAULT_ACTIVATED_ACTIONS,
  LOCAL_WEB_URL,
  startMemberAcceptanceHarness,
  type MemberAcceptanceHarness,
} from "./local-harness.ts";

export type JourneyWorkerFixtures = {
  acceptance: MemberAcceptanceHarness;
  activatedActions: readonly string[];
};

export const test = baseTest.extend<{}, JourneyWorkerFixtures>({
  baseURL: LOCAL_WEB_URL,
  activatedActions: [DEFAULT_ACTIVATED_ACTIONS, { option: true, scope: "worker" }],
  acceptance: [
    async ({ activatedActions }, use) => {
      const acceptance = await startMemberAcceptanceHarness(activatedActions);
      try {
        await use(acceptance);
      } finally {
        await acceptance.stop();
      }
    },
    { scope: "worker", auto: true, timeout: 300_000 },
  ],
});

export { expect };
