import { randomUUID } from "node:crypto";
import { expect, test as base } from "@playwright/test";

import { checkOwnerJourney, checkStaffJourney } from "./journey.ts";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

const web = new URL(required("RELEASE_WEB_URL")).origin;
const bypass = process.env.RELEASE_WEB_BYPASS;

const test = base.extend({
  baseURL: web,
  context: async ({ context }, use) => {
    if (bypass) {
      const response = await context.request.get(`${web}/login`, {
        headers: { "x-vercel-protection-bypass": bypass, "x-vercel-set-bypass-cookie": "true" },
      });
      expect(response.status()).toBe(200);
    }
    await use(context);
  },
});

test.describe.configure({ mode: "serial" });
const lastName = `Check ${randomUUID().slice(0, 8)}`;

test("owner", async ({ page }) => {
  await checkOwnerJourney(page, { email: required("PROD_SMOKE_OWNER_EMAIL"), password: required("PROD_SMOKE_OWNER_PASSWORD") }, lastName);
});

test("staff", async ({ page }) => {
  await checkStaffJourney(page, { email: required("PROD_SMOKE_STAFF_EMAIL"), password: required("PROD_SMOKE_STAFF_PASSWORD") }, lastName);
});
