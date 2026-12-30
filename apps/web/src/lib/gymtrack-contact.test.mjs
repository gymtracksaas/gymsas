import assert from "node:assert/strict";
import test from "node:test";
import {
  GYMTRACK_WHATSAPP_LABEL,
  buildGymtrackWhatsappHref,
  buildGymtrackWhatsappMessage,
  formatReadablePhone,
  isGymtrackWhatsappMessageTooLong,
  resolveGymtrackWhatsappContact,
} from "./gymtrack-contact.ts";

test("resolves the single configured GymTrack WhatsApp contact and falls back cleanly when unset or invalid", () => {
  const previous = process.env.NEXT_PUBLIC_GYMTRACK_WHATSAPP_PHONE;
  try {
    delete process.env.NEXT_PUBLIC_GYMTRACK_WHATSAPP_PHONE;
    assert.equal(resolveGymtrackWhatsappContact(), null);
    assert.equal(resolveGymtrackWhatsappContact(""), null);
    assert.equal(resolveGymtrackWhatsappContact("not-a-phone"), null);

    process.env.NEXT_PUBLIC_GYMTRACK_WHATSAPP_PHONE = "06 12 34 56 78";
    const resolved = resolveGymtrackWhatsappContact();
    assert.deepEqual(resolved, {
      phone: "+212612345678",
      displayPhone: "+212 6 12 34 56 78",
      digits: "212612345678",
    });

    process.env.NEXT_PUBLIC_GYMTRACK_WHATSAPP_PHONE = "+212701020304";
    assert.equal(resolveGymtrackWhatsappContact()?.displayPhone, "+212 7 01 02 03 04");
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_GYMTRACK_WHATSAPP_PHONE;
    else process.env.NEXT_PUBLIC_GYMTRACK_WHATSAPP_PHONE = previous;
  }
});

test("formats Moroccan and international numbers cleanly for readable text", () => {
  assert.equal(formatReadablePhone("+212612345678"), "+212 6 12 34 56 78");
  assert.equal(formatReadablePhone("+33612345678"), "+33612345678");
});

test("pre-fills French messages with the gym name across trial and subscription contexts without visitor contact data", () => {
  assert.equal(GYMTRACK_WHATSAPP_LABEL, "Contacter GymTrack sur WhatsApp");

  const confirmation = buildGymtrackWhatsappMessage({
    context: "trial_confirmation",
    gymName: "  Atlas   Gym  ",
  });
  assert.match(confirmation, /Atlas Gym/);
  assert.match(confirmation, /demande d’essai gratuit/);

  const form = buildGymtrackWhatsappMessage({
    context: "trial_form",
    gymName: "Atlas Gym",
  });
  assert.match(form, /Atlas Gym/);
  assert.match(form, /question au sujet de l’essai gratuit/);

  const error = buildGymtrackWhatsappMessage({
    context: "trial_error",
    gymName: "Atlas Gym",
  });
  assert.match(error, /Atlas Gym/);
  assert.match(error, /pas pu envoyer/);

  const sub = buildGymtrackWhatsappMessage({
    context: "subscription",
    gymName: "Atlas Gym",
    planName: "Pro",
  });
  assert.match(sub, /Atlas Gym/);
  assert.match(sub, /Pro/);

  const endingSoon = buildGymtrackWhatsappMessage({
    context: "subscription_ending_soon",
    gymName: "Atlas Gym",
  });
  assert.match(endingSoon, /Atlas Gym/);
  assert.match(endingSoon, /bientôt à échéance/);

  const expired = buildGymtrackWhatsappMessage({
    context: "subscription_expired",
    gymName: "Atlas Gym",
  });
  assert.match(expired, /Atlas Gym/);
  assert.match(expired, /arrivé à échéance/);

  const withoutGym = buildGymtrackWhatsappMessage({ context: "trial_confirmation" });
  assert.match(withoutGym, /demande d’essai gratuit/);
  assert.equal(withoutGym.includes("undefined"), false);

  const suspension = buildGymtrackWhatsappMessage({
    context: "suspension",
    gymName: "  Atlas   Gym  ",
  });
  assert.match(suspension, /Atlas Gym/);
  assert.match(suspension, /est suspendue/);
  assert.equal(suspension.includes("Impayé"), false);
  const suspensionWithoutGym = buildGymtrackWhatsappMessage({ context: "suspension" });
  assert.match(suspensionWithoutGym, /ma salle est suspendue/);
  assert.equal(suspensionWithoutGym.includes("undefined"), false);
});

test("builds a wa.me link with encoded text and detects overly long messages", () => {
  const contact = resolveGymtrackWhatsappContact("+212612345678");
  assert.ok(contact);
  const href = buildGymtrackWhatsappHref(contact, "Bonjour Atlas Gym");
  assert.equal(href, "https://wa.me/212612345678?text=Bonjour%20Atlas%20Gym");
  assert.equal(isGymtrackWhatsappMessageTooLong(contact, "Bonjour Atlas Gym"), false);
  assert.equal(isGymtrackWhatsappMessageTooLong(contact, "a".repeat(4100)), true);
});
