import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import type { BrowserContext } from "@playwright/test";
import { noCustomActionsTest as test, expect } from "./journey-fixtures.ts";
import { addMemberControl, membersUrl, signIn, signOut } from "./browser-steps.ts";
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_WEB_URL, pgProgram } from "./local-harness.ts";
import { FIXTURE_PASSWORD } from "./local-auth-server.ts";

async function replaceAccessToken(context: BrowserContext, accessToken: string) {
  const cookies = (await context.cookies()).filter(cookie => /^sb-.+-auth-token(?:\.\d+)?$/.test(cookie.name));
  expect(cookies.length, "the browser has an authenticated session cookie").toBeGreaterThan(0);
  cookies.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const encoded = cookies.map(cookie => cookie.value).join("");
  expect(encoded.startsWith("base64-"), "the fixture uses the SSR session encoding").toBe(true);
  const session = JSON.parse(Buffer.from(encoded.slice(7), "base64url").toString("utf8"));
  session.access_token = accessToken;
  session.expires_at = Math.floor(Date.now() / 1000) - 60;
  const value = `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
  const first = cookies[0]!;
  const name = first.name.replace(/\.\d+$/, "");
  for (const cookie of cookies) await context.clearCookies({ name: cookie.name });
  await context.addCookies([{ ...first, name, value }]);
}

test("login waits for hydration before accepting credentials", async ({ page }) => {
  let releaseScripts!: () => void;
  const scripts = new Promise<void>(resolve => { releaseScripts = resolve; });
  const pattern = /\/_next\/static\/.*\.js(?:\?|$)/;
  await page.route(pattern, async route => {
    await scripts;
    await route.continue();
  });
  try {
    await page.goto(`${LOCAL_WEB_URL}/login`, { waitUntil: "commit" });
    const email = page.getByLabel("Email", { exact: true });
    const password = page.getByLabel("Password", { exact: true });
    const submit = page.getByRole("button", { name: "Sign in", exact: true });
    await test.step("login controls wait for client hydration", async () => {
      await expect(email, "email waits for hydration").toBeDisabled();
      await expect(password).toBeDisabled();
      await expect(submit).toBeDisabled();
    });
    releaseScripts();
    await expect(email).toBeEnabled();
    await expect(password).toBeEnabled();
    await expect(submit).toBeEnabled();
    await email.fill(JOURNEY_FIXTURES.owner.email);
    await password.fill(FIXTURE_PASSWORD);
    await submit.click();
    await expect(page).toHaveURL(/\/dashboard\?entry=login$/);
  } finally {
    releaseScripts();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("dashboard actions render while the cash overview query is blocked", async ({ page, acceptance }) => {
  await signIn(page, JOURNEY_FIXTURES.owner);
  await page.waitForLoadState("load");

  const lock = spawn(pgProgram("psql"), [
    "-X", "-qAt", "-v", "ON_ERROR_STOP=1", acceptance.harness.adminDatabaseUrl,
  ], {
    stdio: ["pipe", "pipe", "ignore"],
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^PG/i.test(name))),
  });
  const closed = once(lock, "close");
  try {
    lock.stdin.write("BEGIN; LOCK TABLE app.payments IN ACCESS EXCLUSIVE MODE; SELECT 1;\n");
    await Promise.race([
      once(lock.stdout, "data"),
      closed.then(() => { throw new Error("Could not acquire the disposable payments lock"); }),
    ]);

    await page.goto("/dashboard", { waitUntil: "commit" });
    await expect(page.getByRole("heading", { name: "Operational workspace" })).toBeVisible();
    await expect(page.getByLabel("Find a member")).toBeVisible();
    await expect(page.getByRole("region", { name: "Cash overview" })).toHaveAttribute("aria-busy", "true");
  } finally {
    lock.stdin.end("ROLLBACK;\n");
    await closed;
  }
  await expect(page.getByRole("heading", { name: "Cash overview" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the cash ledger" })).toBeVisible();
});

test("an expired access token refreshes across tabs and revoked refresh cannot submit an open form", async ({ page, context, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const firstName = `Expired${randomUUID()}`;
  await signIn(page, owner);
  const second = await context.newPage();
  try {
    await test.step("refresh an expired signed token through a protected request", async () => {
      await replaceAccessToken(context, acceptance.auth.tokenFor(owner, -60));
      await second.goto(membersUrl(owner.organizationId));
      await expect(second.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
      await page.goto(membersUrl(owner.organizationId));
      await expect(page.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
    });
    await addMemberControl(page).click();
    const dialog = page.getByRole("dialog", { name: "Add member" });
    await dialog.getByLabel("Site", { exact: true }).selectOption(JOURNEY_SITES.primary.id);
    await dialog.getByLabel("First name", { exact: true }).fill(firstName);
    await dialog.getByLabel("Last name", { exact: true }).fill("Expired");
    await test.step("reject expired access after refresh revocation without a member write", async () => {
      acceptance.auth.revokeSessions(owner);
      await replaceAccessToken(context, acceptance.auth.tokenFor(owner, -60));
      await dialog.getByRole("button", { name: "Create member", exact: true }).click();
      await expect(page).toHaveURL(/\/login(?:\?|$)/);
      await second.reload();
      await expect(second).toHaveURL(/\/login(?:\?|$)/);
      expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE organization_id = '${owner.organizationId}' AND first_name = '${firstName}'`), "a revoked session writes no member").toHaveLength(0);
    });
    await signIn(second, owner);
    await second.goto(membersUrl(owner.organizationId));
    await expect(second.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
  } finally {
    await second.close();
    acceptance.harness.adminSql(`DELETE FROM app.customers WHERE organization_id = '${owner.organizationId}' AND first_name = '${firstName}'`);
  }
});

test("a pending member submission disables repeated input and stores exactly one member", async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const firstName = `Pending${randomUUID()}`;
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  await addMemberControl(page).click();
  const dialog = page.getByRole("dialog", { name: "Add member" });
  await dialog.getByLabel("Site", { exact: true }).selectOption(JOURNEY_SITES.primary.id);
  await dialog.getByLabel("First name", { exact: true }).fill(firstName);
  await dialog.getByLabel("Last name", { exact: true }).fill("Pending");
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let actions = 0;
  const routePattern = "**/dashboard/members?*";
  await page.route(routePattern, async route => {
    if (route.request().method() === "POST" && route.request().headers()["next-action"]) {
      actions += 1;
      await held;
    }
    await route.continue();
  });
  try {
    await test.step("hold the real action in transit and inspect the pending state", async () => {
      await dialog.getByRole("button", { name: "Create member", exact: true }).click();
      await expect.poll(() => actions).toBe(1);
      await expect(dialog.getByRole("button", { name: "Saving…", exact: true })).toBeDisabled();
      await expect(dialog.getByLabel("First name", { exact: true })).toBeDisabled();
      await page.keyboard.press("Enter");
      expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE organization_id = '${owner.organizationId}' AND first_name = '${firstName}'`), "the held action has not written yet").toHaveLength(0);
    });
    await test.step("release the real backend write and verify exactly one persisted member", async () => {
      release();
      await expect(page).toHaveURL(/\/dashboard\/members\/[0-9a-f-]{36}/);
      await page.reload();
      await expect(page.getByRole("heading", { name: `${firstName} Pending`, exact: true })).toBeVisible();
      expect(actions, "only one Server Action was dispatched").toBe(1);
      expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE organization_id = '${owner.organizationId}' AND first_name = '${firstName}'`), "the real backend persisted exactly one member").toHaveLength(1);
    });
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
    acceptance.harness.adminSql(`DELETE FROM app.customers WHERE organization_id = '${owner.organizationId}' AND first_name = '${firstName}'`);
  }
});

test("Owner logout invalidates a second tab on its next protected request", async ({ page, context }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  const second = await context.newPage();
  try {
    await second.goto(membersUrl(owner.organizationId));
    await expect(second.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
    await signOut(page);
    await expect(page).toHaveURL(/\/$/);
    await test.step("the second tab cannot regain protected data after logout", async () => {
      await second.reload();
      await expect(second).toHaveURL(/\/login(?:\?|$)/);
      await expect(second.getByRole("heading", { name: "Members", exact: true })).toHaveCount(0);
      await expect(second.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    });
    await signIn(second, owner);
    await second.goto(membersUrl(owner.organizationId));
    await expect(second.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
  } finally {
    await second.close();
  }
});

test("Owner logout, protected history and re-entry keep organization scope", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const organizationId = owner.organizationId;
  await test.step("open the Owner member list", async () => {
    await signIn(page, owner);
    await page.goto(membersUrl(organizationId));
    await expect(page.getByRole("heading", { name: "Members", exact: true }), "the signed-in Owner sees the scoped member list").toBeVisible();
  });
  await test.step("log out and use Back against a protected page", async () => {
    await signOut(page);
    await expect(page).toHaveURL(/\/$/);
    await page.goBack();
    await expect(page, "history navigation must return to the login boundary").toHaveURL(/\/login(?:\?|$)/);
    await expect(page.getByRole("button", { name: "Sign in", exact: true }), "logged-out history renders the login form").toBeVisible();
    await page.goto(membersUrl(organizationId));
    await expect(page, "direct protected navigation also requires sign-in").toHaveURL(/\/login(?:\?|$)/);
  });
  await test.step("sign in again and confirm the original organization", async () => {
    await signIn(page, owner);
    await page.goto(membersUrl(organizationId));
    await expect(page.getByRole("heading", { name: "Members", exact: true }), "re-entry restores an authorized positive page").toBeVisible();
    await expect(page, "re-entry preserves the original organization").toHaveURL(membersUrl(organizationId));
  });
});

test("Owner add-member dialog supports keyboard dismissal and return focus", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  const trigger = addMemberControl(page);
  const dialog = page.getByRole("dialog", { name: "Add member" });
  await test.step("open and traverse the narrow dialog using the keyboard", async () => {
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(dialog, "keyboard activation opens the member form").toBeVisible();
    await expect(dialog, "the dialog fits within the narrow viewport").toBeInViewport({ ratio: 1 });
    await expect(dialog.getByLabel("Site", { exact: true }), "initial focus reaches the first form field").toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByLabel("First name", { exact: true }), "Tab advances to first name").toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByLabel("Last name", { exact: true }), "Tab remains inside the form").toBeFocused();
    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
    await cancel.focus();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Close add member dialog", exact: true }), "Tab wraps from the final control inside the modal").toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(cancel, "reverse traversal stays trapped inside the modal").toBeFocused();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), {
      message: "the open dialog does not cause document-level horizontal overflow",
    }).toBeLessThanOrEqual(1);
  });
  await test.step("dismiss without saving and return focus", async () => {
    await page.keyboard.press("Escape");
    await expect(dialog, "Escape closes the modal").toBeHidden();
    await expect(trigger, "closing returns focus to the dialog trigger").toBeFocused();
  });
});
