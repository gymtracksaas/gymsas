import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runJourneys } from "../../../scripts/delivery/release-journeys.mts";
import { expect, test as defaultTest, type JourneyWorkerFixtures } from "./journey-fixtures.ts";
import { FIXTURE_PASSWORD } from "./local-auth-server.ts";
import { JOURNEY_FIXTURES, LOCAL_WEB_URL } from "./local-harness.ts";

type ReleaseChecks = { healthy: string; members: number; payments: number; staffCanCollect: string };

const { owner, scopedStaff } = JOURNEY_FIXTURES;

const releaseChecks = () =>
  runJourneys({
    webUrl: LOCAL_WEB_URL,
    output: mkdtempSync(join(tmpdir(), "release-journey-")),
    env: {
      PROD_SMOKE_OWNER_EMAIL: owner.email,
      PROD_SMOKE_OWNER_PASSWORD: FIXTURE_PASSWORD,
      PROD_SMOKE_STAFF_EMAIL: scopedStaff.email,
      PROD_SMOKE_STAFF_PASSWORD: FIXTURE_PASSWORD,
    },
  }).then(() => "passed", (error: Error) => error.message);

const test = defaultTest.extend<{}, JourneyWorkerFixtures & { checks: ReleaseChecks }>({
  checks: [async ({ acceptance: { harness } }, use) => {
    harness.adminSql(`
      INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
      VALUES ('${randomUUID()}', '${owner.organizationId}', 'Release check', 1, 100)
    `);
    const healthy = await releaseChecks();
    const count = (table: string, filter = "") =>
      harness.queryRows(`SELECT id FROM app.${table} WHERE organization_id = '${owner.organizationId}' ${filter}`).length;
    const members = count("customers", "AND first_name = 'Release'");
    const payments = count("payments");
    harness.adminSql(`UPDATE app.staff_memberships SET role = 'manager', custom_role_id = NULL WHERE id = '${scopedStaff.staffMembershipId}'`);
    await use({ healthy, members, payments, staffCanCollect: await releaseChecks() });
  }, { scope: "worker", timeout: 240_000 }],
});

test("the browser tests that guard production pass on this version and save one paid member", ({ checks }) => {
  expect(checks.healthy).toBe("passed");
  expect(checks.members).toBe(1);
  expect(checks.payments).toBe(1);
});

test("staff who can suddenly collect cash stop the release, and the message names only the step", ({ checks }) => {
  expect(checks.staffCanCollect).toBe("The browser test as staff failed at: staff cannot collect cash.");
});
