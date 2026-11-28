import { test as baseTest, expect, type Browser, type BrowserContext } from "@playwright/test";

import { signIn } from "./browser-steps.ts";
import {
  DEFAULT_ACTIVATED_ACTIONS,
  JOURNEY_FIXTURES,
  LOCAL_WEB_URL,
  journeyTemplatePort,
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
      const acceptance = await startMemberAcceptanceHarness(activatedActions, { templatePort: journeyTemplatePort() });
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

async function ownerStorageState(
  { acceptance, browser }: { acceptance: MemberAcceptanceHarness; browser: Browser },
  use: (state: StorageState) => Promise<void>,
): Promise<void> {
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
}

export const ownerDefaultActionsTest = test.extend({ storageState: ownerStorageState });
export const ownerFunctionalTest = noCustomActionsTest.extend({ storageState: ownerStorageState });

export { expect };
