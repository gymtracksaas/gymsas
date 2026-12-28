import test, { after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { closeSharedBrowser, mountComponent } from "./component-browser.mjs";

after(closeSharedBrowser);

const FIXTURE = "test-support/workspace-frame.fixture.tsx";
const ORGANIZATION = "00000000-0000-4000-8000-000000000001";
const FOUND_MEMBER = {
  member: {
    id: "00000000-0000-4000-8000-000000000003",
    siteId: "00000000-0000-4000-8000-000000000002",
    firstName: "Salma",
    lastName: "Alami",
    memberCode: "1234",
    memberNumber: null,
    phone: "+212612345678",
    status: "active",
  },
  siteName: "Centre",
  matchReason: "name",
  canMessage: false,
  canEditPhone: false,
  canAddMembership: false,
};

async function open(query = "") {
  const screen = await mountComponent(FIXTURE, { alias: { "next/link": fileURLToPath(new URL("./app-link-stub.tsx", import.meta.url)) } });
  if (query) {
    await screen.page.goto(`${screen.origin}/${query}`);
    await screen.page.getByRole("banner").waitFor();
  }
  return { ...screen, events: () => screen.page.evaluate(() => window.workspaceEvents) };
}

test("the account menu opens, moves and closes with the keyboard and returns focus", async () => {
  const screen = await open();
  const { page } = screen;
  try {
    const trigger = page.getByRole("button", { name: "Menu du compte", exact: true });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const profile = page.getByRole("menuitem", { name: "Mon profil", exact: true });
    const switchItem = page.getByRole("menuitem", { name: "Changer d’organisation (2)", exact: true });
    const logOut = page.getByRole("menuitem", { name: "Se déconnecter", exact: true });
    await expect(profile).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(switchItem).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(logOut).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(trigger).toBeFocused();
    assert.deepEqual(await screen.events(), []);
    assert.deepEqual(screen.pageErrors, []);
  } finally {
    await screen.dispose();
  }
});

test("Log out submits one POST from the account menu and from a page without verified access", async () => {
  const screen = await open("?gyms=1");
  const { page } = screen;
  try {
    await page.getByRole("button", { name: "Menu du compte", exact: true }).click();
    await expect(page.getByRole("menuitem")).toHaveCount(2);
    await expect(page.getByRole("menu")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Mon profil", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Se déconnecter", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(screen.events).toEqual(["post /logout"]);

    await page.goto(`${screen.origin}/?state=cleared`);
    await expect(page.getByRole("button", { name: "Menu du compte" })).toHaveCount(0);
    await page.getByRole("button", { name: "Se déconnecter", exact: true }).click();
    await expect.poll(screen.events).toEqual(["post /logout"]);
  } finally {
    await screen.dispose();
  }
});

test("Changer d’organisation and the member search ask before unsaved entries are lost", async () => {
  const screen = await open();
  const { page } = screen;
  try {
    const field = page.getByLabel("Prénom");
    const discard = page.getByRole("alertdialog", { name: "Abandonner vos modifications ?" });
    await field.fill("Salma");
    await page.getByRole("button", { name: "Menu du compte", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Changer d’organisation/ }).click();
    await expect(discard).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await discard.getByRole("button", { name: "Continuer la saisie" }).click();
    await expect(discard).toHaveCount(0);
    await expect(field).toHaveValue("Salma");
    await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none");
    assert.deepEqual(await screen.events(), []);

    const asked = [];
    await page.route("**/dashboard/member-search", async (route) => {
      asked.push(route.request().postDataJSON());
      await route.fulfill({ json: { ok: true, items: [FOUND_MEMBER], hasMore: false, newMemberForm: "register" } });
    });
    const search = page.getByRole("banner").getByRole("searchbox", { name: "Rechercher un membre", exact: true });
    await search.fill("  Salma & Ali ");
    await search.press("Enter");
    const found = page.getByRole("list", { name: "Membres trouvés", exact: true }).getByRole("listitem");
    await expect(found).toContainText("Trouvé par : Nom");
    assert.deepEqual(await screen.events(), []);
    assert.deepEqual(asked, [{ organizationId: ORGANIZATION, query: "Salma & Ali" }]);
    await search.press("ArrowDown");
    const profile = found.getByRole("link", { name: "Voir le profil : Salma Alami", exact: true });
    await expect(profile).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(found).toHaveCount(0);
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("  Salma & Ali ");
    await search.press("ArrowDown");
    await profile.click();
    await expect(discard).toBeVisible();
    await discard.getByRole("button", { name: "Abandonner" }).click();
    await expect.poll(screen.events).toEqual([`push /dashboard/members/${FOUND_MEMBER.member.id}?organization=${ORGANIZATION}`]);
  } finally {
    await screen.dispose();
  }
});

test("each collapsed icon shows its name at once on pointer and focus, one at a time and announced once", async () => {
  const screen = await open("?sidebar=collapsed");
  const { page } = screen;
  try {
    const sidebar = page.getByRole("complementary", { name: "Menu latéral" });
    const names = page.locator("[data-radix-popper-content-wrapper]");
    const links = await sidebar.getByRole("link").all();
    assert.equal(links.length, 10);
    for (const link of links) {
      const name = (await link.innerText()).trim();
      await link.hover();
      await expect(names).toHaveCount(1);
      await expect(names).toContainText(name);
      await expect(link).not.toHaveAttribute("aria-describedby");
      await expect(link).not.toHaveAttribute("title");
      await expect(link).toHaveAccessibleName(name);
      assert.equal(await names.evaluate((node) => node.parentElement === document.body), true);
    }
    await page.mouse.move(900, 600);
    await expect(names).toHaveCount(0);

    const plans = sidebar.getByRole("link", { name: "Formules", exact: true });
    await plans.focus();
    await expect(names).toContainText("Formules");
    await expect(plans).not.toHaveAttribute("aria-describedby");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(names).toHaveCount(0);
    await expect(plans).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(names).toContainText("Équipe");
    await sidebar.getByRole("link", { name: "Membres", exact: true }).click();
    await expect(names).toHaveCount(0);
    assert.deepEqual(await screen.events(), ["push /dashboard/members?organization=00000000-0000-4000-8000-000000000001"]);
    assert.deepEqual(screen.pageErrors, []);
  } finally {
    await screen.dispose();
  }
});

test("opening and closing the sidebar keeps the keyboard focus and adds no name when it is open", async () => {
  const screen = await open("?sidebar=collapsed");
  const { page } = screen;
  try {
    const sidebar = page.getByRole("complementary", { name: "Menu latéral" });
    const names = page.locator("[data-radix-popper-content-wrapper]");
    const expand = page.getByRole("banner").getByRole("button", { name: "Déplier le menu", exact: true });
    await expand.focus();
    await page.keyboard.press("Enter");
    const collapse = page.getByRole("banner").getByRole("button", { name: "Replier le menu", exact: true });
    await expect(collapse).toBeFocused();
    await expect(names).toHaveCount(0);
    await sidebar.getByRole("link", { name: "Formules", exact: true }).hover();
    await sidebar.getByRole("link", { name: "Formules", exact: true }).focus();
    await expect(names).toHaveCount(0);
    await collapse.focus();
    await page.keyboard.press("Enter");
    await expect(expand).toBeFocused();
  } finally {
    await screen.dispose();
  }
});
