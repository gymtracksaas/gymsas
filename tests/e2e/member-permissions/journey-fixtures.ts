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

export const test = baseTest.extend<{ baseURL: string }, JourneyWorkerFixtures>({
  baseURL: [LOCAL_WEB_URL, { option: true }],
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
    { scope: "worker" },
  ],
});

export { expect };
