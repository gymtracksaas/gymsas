import { expect, test } from "@playwright/test";

/**
 * Public Book a Demo journey (GYM-76).
 *
 * The only network simulated here is the same-origin relay response. The form,
 * validation, focus management, request body and retry behavior are the real
 * implementation running in a real browser. Success/error responses are
 * stubbed so the journey is deterministic without touching a database; the
 * API/PostgreSQL boundary is covered by the Vitest e2e and integration suites.
 */

const VALUES = {
  fullName: "Salma Test",
  email: "salma.demo@example.invalid",
  phone: "06 12 34 56 78",
  gymName: "Salle Atlas Test",
};

async function fillValid(page: import("@playwright/test").Page) {
  await page.getByLabel("Nom complet").fill(VALUES.fullName);
  await page.getByLabel("Adresse e-mail").fill(VALUES.email);
  await page.getByLabel("Téléphone").fill(VALUES.phone);
  await page.getByLabel("Nom de la salle").fill(VALUES.gymName);
}

test("home offers the demo request and no public signup link", async ({ page }) => {
  await page.goto("/");
  const requestLinks = page.getByRole("link", { name: "Demander une démo" });
  expect(await requestLinks.count()).toBeGreaterThan(0);
  await expect(requestLinks.first()).toHaveAttribute("href", "/book-demo");
  await expect(page.locator('a[href="/signup"]')).toHaveCount(0);
});

test("the form is labelled, keyboard reachable and rejects empty input in place", async ({
  page,
}) => {
  await page.goto("/book-demo");
  await expect(
    page.getByRole("heading", { name: "Demander une démo", exact: true }),
  ).toBeVisible();

  const fullName = page.getByLabel("Nom complet");
  const email = page.getByLabel("Adresse e-mail");
  await expect(fullName).toHaveAttribute("autocomplete", "name");
  await expect(email).toHaveAttribute("autocomplete", "email");

  await fullName.focus();
  await page.keyboard.press("Tab");
  await expect(email).toBeFocused();

  let intercepted = 0;
  await page.route("**/book-demo/submit", async (route) => {
    intercepted += 1;
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ status: "pending" }),
    });
  });
  await page.getByRole("button", { name: "Envoyer ma demande" }).click();
  await expect(page.locator("p[role='alert']").first()).toContainText(
    "Indiquez votre nom complet.",
  );
  await expect(fullName).toBeFocused();
  expect(intercepted).toBe(0);
});

test("a valid desktop submission sends exactly four fields and shows a review receipt", async ({
  page,
}) => {
  await page.goto("/book-demo");
  const captured: { headers: Record<string, string>; body: unknown }[] = [];
  await page.route("**/book-demo/submit", async (route) => {
    captured.push({
      headers: route.request().headers(),
      body: route.request().postDataJSON(),
    });
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ status: "pending" }),
    });
  });

  await fillValid(page);
  await page.getByRole("button", { name: "Envoyer ma demande" }).click();

  await expect(
    page.getByRole("heading", { name: "Nous avons bien reçu votre demande" }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Demande envoyée");
  await expect(page.getByRole("status")).toContainText(
    "Aucun rendez-vous n’est confirmé",
  );
  await expect(
    page.getByRole("heading", { name: "Nous avons bien reçu votre demande" }),
  ).toBeFocused();

  expect(captured).toHaveLength(1);
  const request = captured[0];
  expect(Object.keys(request.body as Record<string, unknown>).sort()).toEqual([
    "email",
    "fullName",
    "gymName",
    "phone",
  ]);
  expect(request.headers["authorization"]).toBeUndefined();
  expect(request.headers["idempotency-key"]).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
});

test("a rate limit is explained and a retry reuses the same technical key", async ({
  page,
}) => {
  await page.goto("/book-demo");
  const keys: (string | undefined)[] = [];
  let call = 0;
  await page.route("**/book-demo/submit", async (route) => {
    keys.push(route.request().headers()["idempotency-key"]);
    call += 1;
    if (call === 1) {
      await route.fulfill({
        status: 429,
        contentType: "application/json",
        headers: { "retry-after": "600" },
        body: JSON.stringify({ code: "RATE_LIMITED", retryAfterSeconds: 600 }),
      });
      return;
    }
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ status: "pending" }),
    });
  });

  await fillValid(page);
  await page.getByRole("button", { name: "Envoyer ma demande" }).click();
  await expect(page.locator("p[role='alert']")).toContainText("Trop de demandes");
  await expect(page.locator("p[role='alert']")).toContainText("10 minutes");
  await expect(
    page.getByRole("button", { name: "Envoyer ma demande" }),
  ).toBeEnabled();

  await page.getByRole("button", { name: "Envoyer ma demande" }).click();
  await expect(
    page.getByRole("heading", { name: "Nous avons bien reçu votre demande" }),
  ).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
});

test("a service failure never claims success and a retry can complete", async ({
  page,
}) => {
  await page.goto("/book-demo");
  const keys: (string | undefined)[] = [];
  let call = 0;
  await page.route("**/book-demo/submit", async (route) => {
    keys.push(route.request().headers()["idempotency-key"]);
    call += 1;
    if (call === 1) {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ code: "SERVICE_UNAVAILABLE" }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: "pending" }),
    });
  });

  await fillValid(page);
  await page.getByRole("button", { name: "Envoyer ma demande" }).click();
  await expect(page.locator("p[role='alert']")).toContainText("pas pu confirmer");
  await expect(
    page.getByRole("heading", { name: "Nous avons bien reçu votre demande" }),
  ).toHaveCount(0);

  await page.getByRole("button", { name: "Envoyer ma demande" }).click();
  await expect(page.getByRole("status")).toContainText("Demande envoyée");
  expect(keys[0]).toBe(keys[1]);
});

test("a 2xx without the documented receipt is not shown as success", async ({ page }) => {
  await page.goto("/book-demo");
  const keys: (string | undefined)[] = [];
  let call = 0;
  await page.route("**/book-demo/submit", async (route) => {
    keys.push(route.request().headers()["idempotency-key"]);
    call += 1;
    if (call === 1) {
      await route.fulfill({
        status: 200,
        contentType: "text/plain",
        body: "not-json",
      });
      return;
    }
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ status: "pending" }),
    });
  });

  await fillValid(page);
  await page.getByRole("button", { name: "Envoyer ma demande" }).click();
  await expect(page.locator("p[role='alert']")).toContainText("pas pu confirmer");
  await expect(
    page.getByRole("heading", { name: "Nous avons bien reçu votre demande" }),
  ).toHaveCount(0);

  // The retry key survives the malformed response, so the retry is neutral.
  await page.getByRole("button", { name: "Envoyer ma demande" }).click();
  await expect(page.getByRole("status")).toContainText("Demande envoyée");
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
});

test("a missing retry key is rejected by the relay, not shown as success", async ({
  page,
}) => {
  await page.goto("/book-demo");
  const result = await page.evaluate(async () => {
    const response = await fetch("/book-demo/submit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fullName: "Salma Test",
        email: "salma.demo@example.invalid",
        phone: "06 12 34 56 78",
        gymName: "Salle Atlas Test",
      }),
    });
    return { status: response.status, body: await response.json() };
  });
  expect(result.status).toBe(400);
  expect(result.body.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
});

test("the relay rejects an oversized declared body before reading the key", async ({
  page,
}) => {
  await page.goto("/book-demo");
  const result = await page.evaluate(async () => {
    const payload =
      " ".repeat(9_000) +
      JSON.stringify({
        fullName: "Salma Test",
        email: "salma.demo@example.invalid",
        phone: "06 12 34 56 78",
        gymName: "Salle Atlas Test",
      });
    const response = await fetch("/book-demo/submit", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "00000000-0000-4000-8000-000000000001",
      },
      body: payload,
    });
    return { status: response.status, body: await response.json() };
  });
  expect(result.status).toBe(413);
  expect(result.body.code).toBe("PAYLOAD_TOO_LARGE");
});

test("the relay reports an over-bound raw phone as a phone field error", async ({
  page,
}) => {
  await page.goto("/book-demo");
  const result = await page.evaluate(async () => {
    const response = await fetch("/book-demo/submit", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "00000000-0000-4000-8000-000000000001",
      },
      body: JSON.stringify({
        fullName: "Salma Test",
        email: "salma.demo@example.invalid",
        phone: `+2126${" ".repeat(28)}12345678`,
        gymName: "Salle Atlas Test",
      }),
    });
    return { status: response.status, body: await response.json() };
  });
  expect(result.status).toBe(400);
  expect(result.body.code).toBe("VALIDATION_ERROR");
  expect(result.body.fields).toEqual({ phone: "TOO_LONG" });
});

test("the form blocks an over-bound raw phone before submitting", async ({ page }) => {
  await page.goto("/book-demo");
  let intercepted = 0;
  await page.route("**/book-demo/submit", async (route) => {
    intercepted += 1;
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ status: "pending" }),
    });
  });
  await fillValid(page);
  const phone = page.getByLabel("Téléphone");
  const overBound = `+2126${" ".repeat(28)}12345678`;
  await phone.fill(overBound);
  await page.getByRole("button", { name: "Envoyer ma demande" }).click();
  await expect(page.locator("p[role='alert']")).toContainText("trop long");
  await expect(phone).toBeFocused();
  expect(intercepted).toBe(0);
});

test("a stalled submission times out, keeps the key and retries cleanly", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/book-demo");
  const keys: (string | undefined)[] = [];
  let calls = 0;
  await page.route("**/book-demo/submit", async (route) => {
    calls += 1;
    keys.push(route.request().headers()["idempotency-key"]);
    if (calls === 1) {
      // Never settle the first response: the request/body read stalls until the
      // browser deadline aborts it.
      await new Promise(() => {});
      return;
    }
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ status: "pending" }),
    });
  });

  await fillValid(page);
  await page.getByRole("button", { name: "Envoyer ma demande" }).click();
  await expect(
    page.getByRole("button", { name: "Envoi en cours…" }),
  ).toBeDisabled();

  await page.clock.fastForward(20_000);

  await expect(page.locator("p[role='alert']")).toContainText("pas pu confirmer");
  await expect(
    page.getByRole("button", { name: "Envoyer ma demande" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("heading", { name: "Nous avons bien reçu votre demande" }),
  ).toHaveCount(0);

  // Retry uses the same technical key because the payload did not change.
  await page.getByRole("button", { name: "Envoyer ma demande" }).click();
  await expect(page.getByRole("status")).toContainText("Demande envoyée");
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
});

test("the legacy signup URL recovers to invitation-scoped account creation", async ({
  page,
}) => {
  await page.goto("/signup");
  await expect(page).toHaveURL(/\/invite\/account$/);
  await expect(page.getByRole("heading", { name: "Open your invitation link" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Email address" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Request a demo" })).toHaveAttribute(
    "href",
    "/book-demo",
  );
});
