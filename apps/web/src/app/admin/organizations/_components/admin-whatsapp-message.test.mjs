import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOwnerWhatsappHref,
  buildOwnerWhatsappMessage,
  hasValidOwnerWhatsappPhone,
} from "./admin-whatsapp-message.ts";

const atlasTarget = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  organizationName: "Atlas Gym",
  ownerName: "Karim Benali",
  phone: "+212612345678",
  timezone: "Africa/Casablanca",
  planName: "Pro Monthly",
  subscriptionState: "expired",
  endsAt: "2026-12-24T00:00:00.000Z",
};

test("builds French, Darija, and English owner messages with owner, gym, plan, and end date (AC11)", () => {
  const fr = buildOwnerWhatsappMessage(atlasTarget, "fr");
  assert.match(fr, /Karim Benali/);
  assert.match(fr, /Atlas Gym/);
  assert.match(fr, /Pro Monthly/);
  assert.match(fr, /24/);

  const darija = buildOwnerWhatsappMessage(atlasTarget, "darija");
  assert.match(darija, /Karim Benali/);
  assert.match(darija, /Atlas Gym/);
  assert.match(darija, /Pro Monthly/);

  const en = buildOwnerWhatsappMessage(atlasTarget, "en");
  assert.match(en, /Karim Benali/);
  assert.match(en, /Atlas Gym/);
  assert.match(en, /Pro Monthly/);
  assert.match(en, /24 December 2026/);
});

test("disables WhatsApp link when phone is missing or invalid while keeping message buildable (AC12)", () => {
  assert.equal(hasValidOwnerWhatsappPhone(null), false);
  assert.equal(hasValidOwnerWhatsappPhone("not-a-phone"), false);
  assert.equal(hasValidOwnerWhatsappPhone("+212612345678"), true);
  assert.equal(buildOwnerWhatsappHref(null, "Hello"), "");
  assert.match(buildOwnerWhatsappHref("+212612345678", "Hello Atlas"), /^https:\/\/wa\.me\/212612345678\?text=/);
});
