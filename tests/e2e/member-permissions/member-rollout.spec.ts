/**
 * GYM-90 — a stored write grant that the deployment's rollout leaves disabled
 * must not produce an enabled control.
 *
 * This is the per-action rollout gate observed in a real browser: the role
 * stores `members.create` and `members.update`, but the deployment activates
 * only `members.read`, so the web must offer neither control and the API must
 * refuse the mutation.
 */
import { expect, test, type Page } from "@playwright/test";

import {
  FIXTURE_IDENTITIES,
  LOCAL_API_URL,
  LOCAL_WEB_URL,
  MEMBER_FIXTURES,
  startLocalMemberHarness,
  type LocalHarness,
} from "./local-harness.ts";
import { startLocalAuthServer, type LocalAuthServer } from "./local-auth-server.ts";

/** Only the read action is activated in this deployment. */
const ACTIVATED_ACTIONS = ["members.read"];

let auth: LocalAuthServer;
let harness: LocalHarness;

test.beforeAll(async () => {
  // The hook starts a disposable database, the API and the web server, which
  // takes longer than the default hook timeout.
  test.setTimeout(300_000);
  auth = await startLocalAuthServer(FIXTURE_IDENTITIES);
  harness = await startLocalMemberHarness(ACTIVATED_ACTIONS, { withWeb: true });
});

test.afterAll(async () => {
  await harness?.stop();
  await auth?.close();
});

async function signIn(page: Page): Promise<void> {
  await page.goto(`${LOCAL_WEB_URL}/login`);
  await page.getByLabel("Email", { exact: true }).fill(
    MEMBER_FIXTURES.createAndRead.email,
  );
  await page.getByLabel("Password", { exact: true }).fill("local-fixture-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/(start|dashboard|select-organization)/, {
    timeout: 30_000,
  });
}

test("a stored write grant disabled by the rollout offers no control", async ({
  page,
}) => {
  await signIn(page);
  await page.goto(
    `${LOCAL_WEB_URL}/dashboard/members?organization=${MEMBER_FIXTURES.createAndRead.organizationId}`,
  );

  // The role stores members.create, but the deployment does not activate it.
  await expect(page.getByRole("link", { name: "Add member" })).toHaveCount(0);
  await page.goto(
    `${LOCAL_WEB_URL}/dashboard/members/new?organization=${MEMBER_FIXTURES.createAndRead.organizationId}`,
  );
  await expect(page.getByText("Member creation is unavailable")).toBeVisible();

  // The API refuses the mutation too: the stored grant is not effective.
  const response = await page.request.post(`${LOCAL_API_URL}/members`, {
    headers: {
      'x-organization-id': MEMBER_FIXTURES.createAndRead.organizationId,
      authorization: `Bearer ${auth.tokenFor(MEMBER_FIXTURES.createAndRead)}`,
    },
    data: {
      siteId: MEMBER_FIXTURES.createAndRead.siteId,
      firstName: 'Denied',
      lastName: 'Denied',
    },
  });
  expect(response.status()).toBe(403);
});
