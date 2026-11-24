import { expect, type Page } from "@playwright/test";

import { FIXTURE_PASSWORD } from "./local-auth-server.ts";
import { LOCAL_WEB_URL, type MemberFixture } from "./local-harness.ts";

export async function signIn(
  page: Page,
  fixture: Pick<MemberFixture, "email">,
  password: string = FIXTURE_PASSWORD,
): Promise<void> {
  await page.goto(`${LOCAL_WEB_URL}/login`);
  await page.getByLabel("Email", { exact: true }).fill(fixture.email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/(dashboard|select-organization|admin|no-access)(?:\/|\?|$)/, {
    timeout: 30_000,
  });
}

export async function signOut(page: Page): Promise<void> {
  const navigation = page.getByRole("button", { name: "Open navigation", exact: true });
  if (await navigation.isVisible()) await navigation.click();
  await page.getByRole("button", { name: "Log out", exact: true }).click();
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

/** The asynchronous member picker on membership creation. */
export function membershipMemberPicker(page: Page) {
  return page.getByRole("combobox", { name: "Active member", exact: true });
}

export async function chooseMembershipMember(page: Page, name: string): Promise<void> {
  const picker = membershipMemberPicker(page);
  await picker.fill(name.split(/\s+/)[0] ?? name);
  const option = page.getByRole("option", { name, exact: false });
  await expect(option).toBeVisible();
  await option.click();
  await expect(picker).toHaveValue(name);
}

export async function expectNoMembershipMember(
  page: Page,
  absentName: string,
  presentName?: string,
): Promise<void> {
  const picker = membershipMemberPicker(page);
  await picker.fill(absentName.split(/\s+/)[0] ?? absentName);
  if (presentName) {
    await expect(
      page.getByRole("option", { name: presentName, exact: false }),
      "the same-prefix member at the selected site settles the search",
    ).toBeVisible();
  }
  await expect(page.getByRole("option", { name: absentName, exact: false })).toHaveCount(0);
}

/** The member creation page. */
export function newMemberUrl(organizationId: string): string {
  return `${LOCAL_WEB_URL}/dashboard/members/new?organization=${organizationId}`;
}

/** One member's edit page. */
export function editMemberUrl(memberId: string, organizationId: string): string {
  return `${LOCAL_WEB_URL}/dashboard/members/${memberId}/edit?organization=${organizationId}`;
}
