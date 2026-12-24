import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, expect } from "@playwright/test";

const webRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const repoRoot = resolve(webRoot, "../..");
const require = createRequire(import.meta.url);
const vitestRequire = createRequire(require.resolve(resolve(repoRoot, "apps/api/node_modules/vitest")));

let browserPromise;
let bundlePromise;

async function bundle() {
  if (!bundlePromise) {
    bundlePromise = (async () => {
      const { rolldown } = await import(pathToFileURL(vitestRequire.resolve("rolldown")).href);
      const stubs = resolve(webRoot, "test-support/staff-feedback-stubs");
      const stubServerModules = {
        name: "staff-feedback-stubs",
        resolveId(source) {
          if (source.endsWith("/staff/actions") || source === "../actions") return resolve(stubs, "actions.ts");
          if (source.endsWith("staff/role-options") || source === "../role-options") return resolve(stubs, "role-options.ts");
          return null;
        },
      };
      const built = await rolldown({
        input: resolve(webRoot, "test-support/staff-feedback.fixture.tsx"),
        cwd: webRoot,
        platform: "browser",
        plugins: [stubServerModules],
        resolve: { alias: { "@": resolve(webRoot, "src") }, conditionNames: ["browser", "import", "default"] },
        transform: { define: { "process.env.NODE_ENV": '"test"' } },
        onwarn() {},
      });
      try {
        const { output } = await built.generate({ format: "esm" });
        return new Map(output.filter((chunk) => chunk.type === "chunk").map((chunk) => [`/${chunk.fileName}`, chunk.code]));
      } finally {
        await built.close();
      }
    })();
  }
  return bundlePromise;
}

async function mount(query, viewport = { width: 1280, height: 800 }, colorScheme = "light") {
  const chunks = await bundle();
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    const chunk = chunks.get(path);
    if (chunk) {
      res.setHeader("Content-Type", "text/javascript; charset=utf-8");
      res.end(chunk);
      return;
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><html class="${colorScheme === "dark" ? "dark" : ""}"><head><meta charset="utf-8" /></head><body><div id="root"></div><script type="module" src="/staff-feedback.fixture.js"></script></body></html>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  browserPromise ??= chromium.launch({ headless: true });
  const browser = await browserPromise;
  const context = await browser.newContext({ viewport, colorScheme });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/${query}`);
  await page.waitForFunction(() => Boolean(document.getElementById("root")?.childElementCount));
  return {
    page,
    errors,
    calls: () => page.evaluate(() => window.staffCalls),
    async close() {
      await context.close();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}

after(async () => {
  if (browserPromise) await (await browserPromise).close();
});

async function openCreation(page) {
  await page.getByRole("button", { name: "Add staff", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Add staff", exact: true });
  await expect(form).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toBeFocused();
  return form;
}

async function fillCreation(page) {
  await openCreation(page);
  await page.getByLabel("Name", { exact: true }).fill("Sara Demo");
  await page.getByLabel("Email", { exact: true }).fill("sara.demo@example.test");
  await page.getByLabel("Custom role").selectOption("00000000-0000-4000-8000-000000000202");
  await page.getByRole("checkbox", { name: "North site", exact: true }).check();
}

test("confirmed creation opens a success popup with the person, role, sites and next step, then returns to Add staff", async () => {
  const screen = await mount("?view=create");
  const { page } = screen;
  await fillCreation(page);
  await page.getByRole("button", { name: "Create staff account" }).click();
  const dialog = page.getByRole("dialog", { name: "Staff account created" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Sara Demo");
  await expect(dialog).toContainText("sara.demo@example.test");
  await expect(dialog).toContainText("Reception");
  await expect(dialog).toContainText("North site");
  await expect(dialog).toContainText("They must sign in with the temporary password and change it within 72 hours.");
  await expect(dialog).not.toContainText("password:");
  assert.notEqual(await page.evaluate(() => document.activeElement === document.body), true, "focus moves into the popup");
  await expect(page.getByLabel("Name", { exact: true }), "the form dialog closed").toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add staff", exact: true })).toBeFocused();
  await openCreation(page);
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Custom role")).toHaveValue("");
  await expect(page.getByRole("checkbox", { name: "North site", exact: true })).not.toBeChecked();
  assert.deepEqual(await screen.calls(), ["POST /staff"]);
  assert.deepEqual(screen.errors, []);
  await screen.close();
});

test("refused and uncertain creations show no popup and keep the entry", async () => {
  for (const mode of ["refused", "uncertain"]) {
    const screen = await mount(`?view=create&mode=${mode}`);
    const { page } = screen;
    await fillCreation(page);
    await page.getByRole("button", { name: "Create staff account" }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Staff account created" })).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Add staff", exact: true })).toBeVisible();
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Sara Demo");
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue("sara.demo@example.test");
    await expect(page.getByLabel("Custom role")).toHaveValue("00000000-0000-4000-8000-000000000202");
    await expect(page.getByRole("checkbox", { name: "North site", exact: true })).toBeChecked();
    const result = page.getByRole("alert");
    await expect(result, mode + ": focus moves to the result instead of body").toBeFocused();
    assert.notEqual(await page.evaluate(() => document.activeElement === document.body), true, mode + ": focus is not left on body");

    await page.getByLabel("Name", { exact: true }).click();
    await page.getByRole("button", { name: mode === "uncertain" ? "Retry reconciliation safely" : "Create staff account" }).click();
    await expect(page.getByRole("button", { name: mode === "uncertain" ? "Retry reconciliation safely" : "Create staff account" })).toBeEnabled();
    await expect(result, mode + ": focus moves to the result again after a second refusal").toBeFocused();
    assert.notEqual(await page.evaluate(() => document.activeElement === document.body), true, mode + ": focus is not left on body after a second refusal");
    assert.deepEqual(await screen.calls(), ["POST /staff", "POST /staff"]);
    await screen.close();
  }
});

test("a refused field keeps every value and takes the focus", async () => {
  const screen = await mount("?view=create&mode=field");
  const { page } = screen;
  await fillCreation(page);
  await page.getByRole("button", { name: "Create staff account" }).click();
  const email = page.getByLabel("Email", { exact: true });
  await expect(page.getByRole("alert")).toContainText("Enter a complete email address");
  await expect(email).toBeFocused();
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toHaveAccessibleDescription(/Enter a complete email address/);
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Sara Demo");
  await expect(email).toHaveValue("sara.demo@example.test");
  await expect(page.getByLabel("Custom role")).toHaveValue("00000000-0000-4000-8000-000000000202");
  await expect(page.getByRole("checkbox", { name: "North site", exact: true })).toBeChecked();
  await screen.close();
});

test("a lost connection offers a safe retry with the same key, and the next person gets a new one", async () => {
  const screen = await mount("?view=create&mode=lost");
  const { page } = screen;
  await fillCreation(page);
  await page.getByRole("button", { name: "Create staff account" }).click();
  await expect(page.getByRole("alert")).toContainText("The result is unknown.");
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue("sara.demo@example.test");
  await page.getByRole("button", { name: "Retry reconciliation safely" }).click();
  const created = page.getByRole("dialog", { name: "Staff account created" });
  await expect(created).toBeVisible();
  await created.getByRole("button", { name: "Close", exact: true }).click();
  await fillCreation(page);
  await page.getByRole("button", { name: "Create staff account" }).click();
  await expect(created).toBeVisible();
  const [first, retry, next, ...rest] = await page.evaluate(() => window.staffKeys);
  assert.deepEqual(rest, []);
  assert.match(first, /^[0-9a-f-]{36}$/);
  assert.equal(retry, first);
  assert.notEqual(next, first);
  assert.deepEqual(screen.errors, []);
  await screen.close();
});

test("double click creates one account", async () => {
  const screen = await mount("?view=create&mode=slow");
  const { page } = screen;
  await fillCreation(page);
  const button = page.getByRole("button", { name: "Create staff account" });
  await button.dblclick();
  await expect(page.getByRole("button", { name: "Close add staff dialog" }), "the dialog stays until the result is known").toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Add staff", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Staff account created" })).toBeVisible();
  assert.deepEqual(await screen.calls(), ["POST /staff"]);
  await screen.close();
});

async function openReview(page, { role = "00000000-0000-4000-8000-000000000202", north = false, south = true } = {}) {
  await page.getByLabel("Replacement custom role").selectOption(role);
  const northBox = page.getByRole("checkbox", { name: "North site", exact: true });
  if ((await northBox.isChecked()) !== north) await northBox.setChecked(north);
  await page.getByRole("checkbox", { name: "South site", exact: true }).setChecked(south);
  await page.getByRole("button", { name: "Preview exact change" }).click();
}

test("review dialog shows readable changes, lost access first, and confirming shows success", async () => {
  const screen = await mount("?view=assign");
  const { page } = screen;
  await openReview(page, { north: false, south: true });
  const dialog = page.getByRole("dialog", { name: "Change access for Sara Demo?" });
  await expect(dialog).toBeVisible();
  const text = await dialog.innerText();
  assert.match(text, /Caissier[\s\S]*Reception/);
  assert.match(text, /Sites removed\s*North site/);
  assert.match(text, /Sites added\s*South site/);
  assert.ok(text.indexOf("Can no longer") < text.indexOf("Can now"), "lost access is listed before gained access");
  assert.match(text, /Collect cash payments/);
  assert.match(text, /Edit members/);
  assert.doesNotMatch(text, /payments\.collect|members\.create|members\.update|00000000|2026-12-23/);
  await expect(dialog.getByText("Sara Demo will not see any site until you assign one.")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel("Replacement custom role")).toHaveValue("00000000-0000-4000-8000-000000000202");
  await expect(page.getByRole("checkbox", { name: "South site", exact: true })).toBeChecked();
  await expect(page.getByRole("button", { name: "Preview exact change" })).toBeFocused();

  await page.getByRole("button", { name: "Preview exact change" }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Confirm change" }).click();
  const applied = page.getByRole("dialog", { name: "Access updated" });
  await expect(applied).toBeVisible();
  await applied.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Access updated" })).toBeVisible();
  assert.deepEqual(await screen.calls(), [
    "POST /staff/{id}/assignment-edits",
    "POST /staff/{id}/assignment-edits",
    "POST /staff/{id}/assignment-edits/confirm",
  ]);
  assert.deepEqual(screen.errors, []);
  await screen.close();
});

test("removing the last site warns, and an unchanged selection cannot be confirmed", async () => {
  const screen = await mount("?view=assign");
  const { page } = screen;
  await openReview(page, { role: "00000000-0000-4000-8000-000000000201", north: false, south: false });
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Sara Demo will not see any site until you assign one.")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await openReview(page, { role: "00000000-0000-4000-8000-000000000201", north: true, south: false });
  await expect(dialog.getByText("Nothing to change.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Confirm change" })).toHaveCount(0);
  await screen.close();
});

test("a refused preview moves focus to the page error instead of body", async () => {
  const screen = await mount("?view=assign&mode=preview-refused");
  const { page } = screen;
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true, "nothing is focused on first render");
  await openReview(page);
  const error = page.getByRole("alert");
  await expect(error).toContainText("temporarily unavailable");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(error, "focus moves to the refused preview error instead of body").toBeFocused();
  assert.notEqual(await page.evaluate(() => document.activeElement === document.body), true, "focus is not left on body");
  assert.deepEqual(screen.errors, []);
  await screen.close();
});

test("conflict asks for a new review and an unknown result blocks confirmation, neither looks like success", async () => {
  const conflict = await mount("?view=assign&mode=conflict");
  await openReview(conflict.page);
  await conflict.page.getByRole("dialog").getByRole("button", { name: "Confirm change" }).click();
  await expect(conflict.page.getByRole("dialog")).toHaveCount(0);
  const conflictAlert = conflict.page.getByRole("alert");
  await expect(conflictAlert).toContainText("Preview the current values again");
  await expect(conflict.page.getByText("Access updated")).toHaveCount(0);
  await conflict.close();

  const unknown = await mount("?view=assign&mode=unknown");
  await openReview(unknown.page);
  await unknown.page.getByRole("dialog").getByRole("button", { name: "Confirm change" }).click();
  await expect(unknown.page.getByRole("dialog").getByRole("alert")).toContainText("Reload this employee");
  await expect(unknown.page.getByRole("dialog").getByRole("button", { name: "Confirm change" })).toHaveCount(0);
  await unknown.page.keyboard.press("Escape");
  await expect(unknown.page.getByRole("button", { name: "Preview exact change" })).toBeDisabled();
  await unknown.close();
});

test("deactivation keeps its confirmation and styles its result", async () => {
  const screen = await mount("?view=deactivate");
  const { page } = screen;
  await page.getByRole("button", { name: "Deactivate staff" }).click();
  await expect(page.getByRole("alert")).toContainText("This person will lose access to this gym immediately.");
  await page.getByRole("button", { name: "Confirm deactivation" }).click();
  const deactivatedResult = page.getByRole("status").filter({ hasText: "Staff access deactivated" });
  await expect(page.getByText("This person is deactivated.")).toBeVisible();
  await expect(deactivatedResult, "the success result stays visible after the page shows the deactivated view").toBeVisible();
  await expect(page.getByRole("button", { name: "Deactivate staff" })).toHaveCount(0);
  await expect(deactivatedResult, "focus moves to the deactivation result instead of body").toBeFocused();
  await screen.close();

  const refused = await mount("?view=deactivate&mode=refused");
  await refused.page.getByRole("button", { name: "Deactivate staff" }).click();
  await refused.page.getByRole("button", { name: "Confirm deactivation" }).click();
  await expect(refused.page.getByRole("alert").filter({ hasText: "temporarily unavailable" })).toBeVisible();
  await refused.close();
});

test("a created account is not unsaved, and closing the dialog asks only about typed values", async () => {
  const screen = await mount("?view=create");
  const { page } = screen;
  await fillCreation(page);
  await page.getByRole("button", { name: "Create staff account" }).click();
  const createdDialog = page.getByRole("dialog", { name: "Staff account created" });
  await expect(createdDialog).toBeVisible();
  await createdDialog.getByRole("button", { name: "Create another" }).click();
  await expect(createdDialog).toHaveCount(0);
  const form = page.getByRole("dialog", { name: "Add staff", exact: true });
  const name = page.getByLabel("Name", { exact: true });
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("");

  const addStaff = page.getByRole("button", { name: "Add staff", exact: true });
  const discardDialog = page.getByRole("alertdialog", { name: "Abandonner vos modifications ?" });
  for (const leave of [
    () => page.getByRole("button", { name: "Cancel", exact: true }).click(),
    () => page.getByRole("button", { name: "Close add staff dialog" }).click(),
    () => page.keyboard.press("Escape"),
  ]) {
    await leave();
    await expect(discardDialog).toHaveCount(0);
    await expect(form).toHaveCount(0);
    await expect(addStaff).toBeFocused();

    await openCreation(page);
    await name.fill("Second Draft");
    await leave();
    await expect(discardDialog).toBeVisible();
    await discardDialog.getByRole("button", { name: "Continuer la saisie" }).click();
    await expect(discardDialog).toHaveCount(0);
    await expect(name).toHaveValue("Second Draft");
    await expect(name).toBeFocused();

    await leave();
    await discardDialog.getByRole("button", { name: "Abandonner" }).click();
    await expect(form).toHaveCount(0);
    await expect(addStaff).toBeFocused();
    await openCreation(page);
    await expect(name).toHaveValue("");
  }
  assert.deepEqual(screen.errors, []);
  await screen.close();
});
