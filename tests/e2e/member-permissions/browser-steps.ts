import { expect, type Locator, type Page } from "@playwright/test";

import { FIXTURE_PASSWORD } from "./local-auth-server.ts";
import { LOCAL_WEB_URL, type MemberFixture } from "./local-harness.ts";

export async function signIn(
  page: Page,
  fixture: Pick<MemberFixture, "email">,
  password: string = FIXTURE_PASSWORD,
): Promise<void> {
  await page.goto(`${LOCAL_WEB_URL}/login`);
  await page.getByLabel("E-mail", { exact: true }).fill(fixture.email);
  await page.getByLabel("Mot de passe", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 }).filter({
    hasNotText: /^(Se connecter|Choix de votre espace)$/,
  }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(url =>
    /^\/(dashboard|select-organization|admin|no-access|start)(?:\/|$)/.test(url.pathname) &&
    url.searchParams.get("entry") !== "login",
  );
}

export async function signOut(page: Page): Promise<void> {
  const accountMenu = page.getByRole("button", { name: "Menu du compte", exact: true });
  const logOut = page.getByRole("button", { name: /^(Se déconnecter|Log out)$/ });
  await expect(accountMenu.or(logOut)).toBeVisible();
  if (await accountMenu.isVisible()) {
    await accountMenu.click();
    await page.getByRole("menuitem", { name: "Se déconnecter", exact: true }).click();
    return;
  }
  await logOut.click();
}

export async function openAccountMenuAs(page: Page, email: string): Promise<void> {
  await page.getByRole("button", { name: "Menu du compte", exact: true }).click();
  await expect(page.getByRole("menu").getByText(email, { exact: true })).toBeVisible();
}

export async function expectSignedInAs(page: Page, email: string, previousEmail: string): Promise<void> {
  await openAccountMenuAs(page, email);
  await expect(page.getByText(previousEmail, { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

const MEMBER_SEARCH_NAME = "Rechercher un membre";
export const MEMBER_SEARCH_SELECTOR = `header [aria-label="${MEMBER_SEARCH_NAME}"]`;

export function memberSearchEntry(page: Page): Locator {
  return page.locator(MEMBER_SEARCH_SELECTOR).filter({ visible: true });
}

export async function openMemberSearch(page: Page): Promise<Locator> {
  const phoneButton = page.getByRole("button", { name: MEMBER_SEARCH_NAME, exact: true });
  await expect(memberSearchEntry(page)).toBeVisible();
  if (!await phoneButton.isVisible()) return page.locator("header").getByRole("search");
  await phoneButton.click();
  return page.getByRole("dialog", { name: MEMBER_SEARCH_NAME, exact: true });
}

export async function searchMember(page: Page, text: string): Promise<Locator> {
  const area = await openMemberSearch(page);
  await area.getByRole("searchbox", { name: MEMBER_SEARCH_NAME, exact: true }).fill(text);
  return area;
}

export async function typeInMemberSearch(page: Page, text: string): Promise<() => Promise<void>> {
  const entry = memberSearchEntry(page);
  await expect(entry).toBeVisible();
  await entry.focus();
  const isField = await entry.evaluate((element) => element instanceof HTMLInputElement);
  const keepsTyping = async () => {
    await expect(entry).toBeFocused();
    if (isField) await expect(entry).toHaveValue(text);
  };
  await expect(entry).toBeFocused();
  await page.keyboard.type(text);
  await keepsTyping();
  return keepsTyping;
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
  return page.getByRole("button", { name: "Ajouter un membre", exact: true });
}

/**
 * Asserts that no create control is offered.
 *
 * The button is the shipped control; the anchor check keeps a future regression
 * from reintroducing a link that the button assertion alone would miss.
 */
export async function expectNoAddMemberControl(page: Page): Promise<void> {
  await expect(addMemberControl(page)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Ajouter un membre" })).toHaveCount(0);
}

export async function expectContainedViewport(
  page: Page,
  options: {
    path: string;
    width: number;
    height?: number;
    requireSelector?: string;
    scrollRegionName?: string;
  },
): Promise<void> {
  const height = options.height ?? 800;
  await page.setViewportSize({ width: options.width, height });
  await page.goto(options.path);
  if (options.requireSelector) {
    await expect(page.locator(options.requireSelector)).toBeVisible();
  }
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(1);
  if (options.scrollRegionName) {
    const region = page.getByRole("region", { name: options.scrollRegionName });
    await expect.poll(() => region.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  }
}

/** One member's detail page. */
export function memberUrl(memberId: string, organizationId: string): string {
  return `${LOCAL_WEB_URL}/dashboard/members/${memberId}?organization=${organizationId}`;
}

export function membershipMemberPicker(page: Page) {
  return page.getByRole("combobox", { name: "Membre actif", exact: true });
}

export async function chooseMembershipMember(
  page: Page,
  query: string,
  label: string,
): Promise<void> {
  const picker = membershipMemberPicker(page);
  await picker.fill(query);
  const option = page.getByRole("option", { name: label, exact: false });
  await expect(option).toBeVisible();
  await option.click();
  await expect(picker).toHaveValue(label);
}

export async function expectNoMembershipMember(
  page: Page,
  query: string,
  absentLabel: string,
  presentLabel?: string,
): Promise<void> {
  const picker = membershipMemberPicker(page);
  await picker.fill(query);
  if (presentLabel) {
    await expect(
      page.getByRole("option", { name: presentLabel, exact: false }),
      "the same-prefix member at the selected site settles the search",
    ).toBeVisible();
  }
  await expect(page.getByRole("option", { name: absentLabel, exact: false })).toHaveCount(0);
}

/** The member creation page. */
export function newMemberUrl(organizationId: string): string {
  return `${LOCAL_WEB_URL}/dashboard/members/new?organization=${organizationId}`;
}

/** One member's edit page. */
export function editMemberUrl(memberId: string, organizationId: string): string {
  return `${LOCAL_WEB_URL}/dashboard/members/${memberId}/edit?organization=${organizationId}`;
}

export async function choosePayment(scope: Page | Locator, choice: "Encaisser" | "Non payé"): Promise<void> {
  await scope.getByRole("radio", { name: choice, exact: true }).check();
}

export function oneMonthEnd(start: string): string {
  const date = new Date(`${start}T00:00:00Z`);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 2, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()) - 1);
  return date.toISOString().slice(0, 10);
}
