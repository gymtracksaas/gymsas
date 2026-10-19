/**
 * Shared browser steps for the GYM-90 Member permission acceptance runs.
 *
 * The sign-in flow and the Member URLs are identical in every case, so they
 * live here once instead of being repeated in each spec file.
 */
import { expect, type Page } from "@playwright/test";

import { LOCAL_WEB_URL, type MemberFixture } from "./local-harness.ts";

/** The password the local auth fixture accepts for every synthetic identity. */
const FIXTURE_PASSWORD = "local-fixture-password";

/** Sign a persona in through the real login form. */
export async function signIn(
  page: Page,
  fixture: Pick<MemberFixture, "email">,
): Promise<void> {
  await page.goto(`${LOCAL_WEB_URL}/login`);
  await page.getByLabel("Email", { exact: true }).fill(fixture.email);
  await page.getByLabel("Password", { exact: true }).fill(FIXTURE_PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/(start|dashboard|select-organization)/, {
    timeout: 30_000,
  });
}

/** The Members list for an organization. */
export function membersUrl(organizationId: string): string {
  return `${LOCAL_WEB_URL}/dashboard/members?organization=${organizationId}`;
}

/** One member's detail page. */
export function memberUrl(memberId: string, organizationId: string): string {
  return `${LOCAL_WEB_URL}/dashboard/members/${memberId}?organization=${organizationId}`;
}

/** The member creation page. */
export function newMemberUrl(organizationId: string): string {
  return `${LOCAL_WEB_URL}/dashboard/members/new?organization=${organizationId}`;
}

/** One member's edit page. */
export function editMemberUrl(memberId: string, organizationId: string): string {
  return `${LOCAL_WEB_URL}/dashboard/members/${memberId}/edit?organization=${organizationId}`;
}
