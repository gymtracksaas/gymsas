import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  TRIAL_REQUEST_PATH,
  rateLimitMessage,
} from "./demo-request.ts";

test("rate limit copy reports bounded minutes", () => {
  assert.match(rateLimitMessage(30), /dans 1 minute/);
  assert.match(rateLimitMessage(600), /dans 10 minutes/);
  assert.match(rateLimitMessage(0), /dans 1 minute/);
});

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

test("the old address opens the new page for good", () => {
  assert.match(read("../../../next.config.mts"), /\{ source: "\/book-demo\/:path\*", destination: "\/free-trial\/:path\*", permanent: true \}/);
  assert.equal(TRIAL_REQUEST_PATH, "/free-trial");
});

test("trial request form, confirmation, error, subscription page, and reminder banner share the single GymTrack WhatsApp contact component", () => {
  const form = read("../../app/free-trial/trial-request-form.tsx");
  assert.match(form, /context="trial_confirmation"/);
  assert.match(form, /context="trial_error"/);
  assert.match(form, /context="trial_form"/);
  assert.match(form, /gymName=\{values\.gymName\}/);

  const subPage = read("../../app/dashboard/subscription/page.tsx");
  assert.match(subPage, /GymtrackWhatsappContact/);
  assert.match(subPage, /gymName=\{organization\.name\}/);

  const banner = read("../../app/dashboard/_components/overview/subscription-reminder-banner.tsx");
  assert.match(banner, /GymtrackWhatsappContact/);
  assert.match(banner, /subscription_expired/);
  assert.match(banner, /subscription_ending_soon/);
});
