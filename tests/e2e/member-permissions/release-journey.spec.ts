import { randomUUID } from "node:crypto";

import { runJourneys } from "../../../scripts/delivery/release-journeys.ts";
import { expect, test as defaultTest, type JourneyWorkerFixtures } from "./journey-fixtures.ts";
import { FIXTURE_PASSWORD } from "./local-auth-server.ts";
import { DEFAULT_ACTIVATED_ACTIONS, JOURNEY_FIXTURES, LOCAL_WEB_URL } from "./local-harness.ts";

const test = defaultTest.extend<{}, JourneyWorkerFixtures>({
  activatedActions: [...DEFAULT_ACTIVATED_ACTIONS],
});
test.setTimeout(240_000);
const { owner, scopedStaff } = JOURNEY_FIXTURES;
const env = {
  PROD_SMOKE_OWNER_EMAIL: owner.email,
  PROD_SMOKE_OWNER_PASSWORD: FIXTURE_PASSWORD,
  PROD_SMOKE_STAFF_EMAIL: scopedStaff.email,
  PROD_SMOKE_STAFF_PASSWORD: FIXTURE_PASSWORD,
};

test("the browser tests that guard production pass on this version", async ({ acceptance }, testInfo) => {
  acceptance.harness.adminSql(`
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
    VALUES ('${randomUUID()}', '${owner.organizationId}', 'Release check', 1, 100)
  `);
  const result = await runJourneys({ webUrl: LOCAL_WEB_URL, output: testInfo.outputPath("release"), env });
  expect(result.passed).toBe(true);
  expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE organization_id = '${owner.organizationId}' AND first_name = 'Release'`)).toHaveLength(1);
  expect(acceptance.harness.queryRows(`SELECT id FROM app.payments WHERE organization_id = '${owner.organizationId}'`)).toHaveLength(1);
});

test("staff who can suddenly collect cash stop the release, and the message names only the step", async ({ acceptance }, testInfo) => {
  acceptance.harness.adminSql(`UPDATE app.staff_memberships SET role = 'manager', custom_role_id = NULL WHERE id = '${scopedStaff.staffMembershipId}'`);
  const failure = await runJourneys({ webUrl: LOCAL_WEB_URL, output: testInfo.outputPath("release"), env }).catch((error: Error) => error.message);
  expect(failure).toBe("The browser test as staff failed at: staff cannot collect cash.");
});
