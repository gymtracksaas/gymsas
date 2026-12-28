import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEMO_REQUEST_PAGE_COPY,
  DEMO_REQUEST_SUCCESS_COPY,
  TRIAL_REQUEST_LABEL,
  TRIAL_REQUEST_PATH,
  conflictMessage,
  payloadTooLargeMessage,
  rateLimitMessage,
  serviceFailureMessage,
  unknownFieldMessage,
} from "./demo-request.ts";

test("fixed messages never include a submitted value", () => {
  assert.match(unknownFieldMessage(), /non pris en charge/i);
  assert.match(conflictMessage(), /déjà été utilisée/i);
  assert.match(payloadTooLargeMessage(), /trop volumineuse/i);
  assert.match(serviceFailureMessage(), /pas pu confirmer/i);
  assert.match(serviceFailureMessage(), /ne sera pas dupliquée/i);
  assert.equal(serviceFailureMessage().includes("@"), false);
});

test("rate limit copy reports bounded minutes", () => {
  assert.match(rateLimitMessage(30), /dans 1 minute/);
  assert.match(rateLimitMessage(600), /dans 10 minutes/);
  assert.match(rateLimitMessage(0), /dans 1 minute/);
});

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

test("no public page speaks of a demo, and each entry uses the free trial label and address", () => {
  assert.equal(TRIAL_REQUEST_LABEL, "Commencer l’essai gratuit de 14 jours");
  const pages = ["../../app/page.tsx", "../../app/_components/home-preview-board.tsx", "../../app/free-trial/page.tsx",
    "../../app/free-trial/trial-request-form.tsx", "../../app/signup/signup-form.tsx", "./auth.ts", "./demo-request.ts"];
  for (const file of pages) assert.doesNotMatch(read(file), /démo|book-demo/i, file);
  assert.equal(read("../../app/page.tsx").split("{TRIAL_REQUEST_LABEL}").length - 1, 3);
});

test("the confirmation says what happens next without a delay, an approval or a contact", () => {
  const text = [...Object.values(DEMO_REQUEST_PAGE_COPY), ...Object.values(DEMO_REQUEST_SUCCESS_COPY)].join(" ");
  assert.match(text, /reçu votre demande/);
  assert.match(text, /Une personne de notre équipe va la vérifier/);
  assert.match(text, /Si elle est acceptée, vous recevrez votre accès/);
  assert.doesNotMatch(text, /heure|sous \d|déjà|WhatsApp/i);
});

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
