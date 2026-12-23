import test, { after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { closeSharedBrowser, mountComponent } from "./component-browser.mjs";

after(closeSharedBrowser);

const FIXTURE = "test-support/workspace-frame.fixture.tsx";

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
    const trigger = page.getByRole("button", { name: "Account menu", exact: true });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const switchItem = page.getByRole("menuitem", { name: "Switch organization (2)", exact: true });
    const logOut = page.getByRole("menuitem", { name: "Log out", exact: true });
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
    await page.getByRole("button", { name: "Account menu", exact: true }).click();
    await expect(page.getByRole("menuitem")).toHaveCount(1);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect.poll(screen.events).toEqual(["post /logout"]);

    await page.goto(`${screen.origin}/?state=cleared`);
    await expect(page.getByRole("button", { name: "Account menu" })).toHaveCount(0);
    await page.getByRole("button", { name: "Log out", exact: true }).click();
    await expect.poll(screen.events).toEqual(["post /logout"]);
  } finally {
    await screen.dispose();
  }
});

test("Switch organization and the page path ask before unsaved entries are lost", async () => {
  const screen = await open();
  const { page } = screen;
  try {
    const field = page.getByLabel("First name");
    const discard = page.getByRole("alertdialog", { name: "Discard your changes?" });
    await field.fill("Salma");
    await page.getByRole("button", { name: "Account menu", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Switch organization/ }).click();
    await expect(discard).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await discard.getByRole("button", { name: "Keep editing" }).click();
    await expect(discard).toHaveCount(0);
    await expect(field).toHaveValue("Salma");
    await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none");
    assert.deepEqual(await screen.events(), []);

    await page.getByRole("banner").getByRole("link", { name: "Members", exact: true }).first().click();
    await expect(discard).toBeVisible();
    await discard.getByRole("button", { name: "Discard changes" }).click();
    await expect.poll(screen.events).toEqual(["push /dashboard/members"]);
  } finally {
    await screen.dispose();
  }
});
