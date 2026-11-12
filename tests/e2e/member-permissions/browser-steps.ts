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

/**
 * The current create control on the Members list.
 *
 * Creation opens a dialog in place; the trigger is a button, not the anchor the
 * pre-dialog design used. The direct `/dashboard/members/new` route remains a
 * separate fallback, so denial cases still check that route explicitly.
 */
export function addMemberControl(page: Page) {
  return page.getByRole("button", { name: "Add member", exact: true });
}

/**
 * Asserts that no create control is offered.
 *
 * The button is the shipped control; the anchor check keeps a future regression
 * from reintroducing a link that the button assertion alone would miss.
 */
export async function expectNoAddMemberControl(page: Page): Promise<void> {
  await expect(addMemberControl(page)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Add member" })).toHaveCount(0);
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
