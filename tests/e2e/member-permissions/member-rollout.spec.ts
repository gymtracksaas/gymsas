/**
 * GYM-90 — a stored write grant that the deployment's rollout leaves disabled
 * must not produce an enabled control.
 *
 * This is the per-action rollout gate observed in a real browser: the role
 * stores `members.create` and `members.update`, but the deployment activates
 * only `members.read`, so the web must offer neither control and the API must
 * refuse the mutation.
 */
import { expect, test } from "@playwright/test";

import {
  expectNoAddMemberControl,
  membersUrl,
  newMemberUrl,
  signIn,
} from "./browser-steps.ts";
import {
  LOCAL_API_URL,
  MEMBER_FIXTURES,
  journeyTemplatePort,
  startMemberAcceptanceHarness,
  type MemberAcceptanceHarness,
} from "./local-harness.ts";

/** Only the read action is activated in this deployment. */
const ACTIVATED_ACTIONS = ["members.read"];

let acceptance: MemberAcceptanceHarness;

test.beforeAll(async () => {
  // quarantine: #109 existing multi-step journey timeout override
  test.setTimeout(300_000);
  acceptance = await startMemberAcceptanceHarness(ACTIVATED_ACTIONS, { templatePort: journeyTemplatePort() });
});

test.afterAll(async () => {
  await acceptance?.stop();
});

test("a stored write grant disabled by the rollout offers no control", async ({
  page,
}) => {
  await signIn(page, MEMBER_FIXTURES.createAndRead);
  await page.goto(membersUrl(MEMBER_FIXTURES.createAndRead.organizationId));

  // The role stores members.create, but the deployment does not activate it.
  await expectNoAddMemberControl(page);
  await page.goto(newMemberUrl(MEMBER_FIXTURES.createAndRead.organizationId));
  await expect(page.getByText("Création de membre indisponible")).toBeVisible();

  // The API refuses the mutation too: the stored grant is not effective.
  const response = await page.request.post(`${LOCAL_API_URL}/members`, {
    headers: {
      "x-organization-id": MEMBER_FIXTURES.createAndRead.organizationId,
      authorization: `Bearer ${acceptance.auth.tokenFor(MEMBER_FIXTURES.createAndRead)}`,
    },
    data: {
      siteId: MEMBER_FIXTURES.createAndRead.siteId,
      firstName: "Denied",
      lastName: "Denied",
    },
  });
  expect(response.status()).toBe(403);
});
