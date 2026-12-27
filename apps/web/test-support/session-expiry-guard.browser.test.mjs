import test, { after } from "node:test";
import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { closeSharedBrowser, mountComponent } from "./component-browser.mjs";

after(closeSharedBrowser);

const fixture = "test-support/session-expiry-guard.fixture.tsx";

for (const [name, status, viewport] of [
  ["shows the page again after a successful retry", 200, { width: 1280, height: 720 }],
  ["signs out only after a confirmed invalid session", 401, { width: 390, height: 844 }],
]) {
  test(`an unverified session stays hidden and ${name}`, async () => {
    await using screen = await mountComponent(fixture, { viewport });
    const { page } = screen;
    const sent = [];
    page.on("request", (request) => sent.push(`${request.method()} ${new URL(request.url()).pathname}`));
    const locked = page.getByRole("alert").filter({ hasText: "Votre session n’a pas pu être vérifiée" });
    const content = page.getByText("Contenu protégé");
    const retry = page.getByRole("button", { name: "Réessayer" });
    await expect(locked).toBeVisible();
    await expect(content).toHaveCount(0);

    let answer = { status: 503 };
    await page.route("**/api/session/activity", (route) => route.fulfill(answer));
    await retry.click();
    await expect.poll(() => sent).toContain("GET /api/session/activity");
    await expect(retry).toBeVisible();
    await expect(content).toHaveCount(0);

    answer = { status, json: { idleRemainingMs: 3_000_000, absoluteRemainingMs: 20_000_000 } };
    await retry.click();
    if (status === 200) await expect(content).toBeVisible();
    else await page.waitForURL("**/logout");
    assert.equal(sent.includes("POST /logout"), status === 401);
    assert.deepEqual(screen.pageErrors, []);
  });
}

for (const [name, status] of [["keeps its content when the server accepts it", 200], ["asks for a new sign-in when the server refuses it", 401]]) {
  test(`a page that opens without stored limits ${name}`, async () => {
    await using screen = await mountComponent(fixture);
    const { page } = screen;
    const sent = [];
    const held = Promise.withResolvers();
    await page.route("**/api/session/activity", async (route) => {
      await held.promise;
      await route.fulfill({ status, json: { idleRemainingMs: 3_000_000, absoluteRemainingMs: 20_000_000 } });
    });
    page.on("request", (request) => sent.push(`${request.method()} ${new URL(request.url()).pathname}`));
    await page.reload();
    const content = page.getByText("Contenu protégé");
    await expect.poll(() => sent).toContain("GET /api/session/activity");
    await expect(content).toBeVisible();
    const original = await content.elementHandle();
    held.resolve();
    if (status === 200) {
      await expect.poll(() => page.evaluate(() => localStorage.getItem("gymtrack-session-expiry"))).not.toBeNull();
      assert.equal(await original.evaluate((node) => node.isConnected), true);
    } else await page.waitForURL("**/login?reauth=1");
    assert.equal(sent.includes("POST /logout"), false);
    assert.deepEqual(screen.pageErrors, []);
  });
}
