import test from "node:test";
import assert from "node:assert/strict";

import {
  dismissReminderForDay,
  isReminderDismissedForDay,
  ownerSubscriptionResponse,
  subscriptionReminderCopy,
  formatSubscriptionPrice,
} from "./contracts.ts";

const ORG_ID = "00000000-0000-4000-8000-000000000001";

function sample(overrides = {}) {
  return {
    id: "00000000-0000-4000-8000-000000000010",
    planName: "Pro Mensuel",
    priceMinor: 49900,
    durationMonths: 1,
    memberLimit: 300,
    membersUsed: 124,
    state: "ending_soon",
    trial: false,
    startsAt: "2026-06-20T00:00:00.000Z",
    endsAt: "2026-07-19T23:00:00.000Z",
    timezone: "Africa/Casablanca",
    localToday: "2026-07-15",
    endsOn: "2026-07-20",
    daysRemaining: 5,
    reminderKind: "ending_soon",
    ...overrides,
  };
}

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
  };
}

test("validates owner subscription response and formats price in MAD", () => {
  const parsed = ownerSubscriptionResponse({ subscription: sample() });
  assert.equal(parsed.subscription?.planName, "Pro Mensuel");
  assert.equal(formatSubscriptionPrice(49900, 1), "499,00\u00a0MAD / mois");
  assert.equal(formatSubscriptionPrice(0, 1), "Gratuit");
  assert.equal(formatSubscriptionPrice(null, null), "Non renseigné");
});

test("builds French reminder copy for ending_soon and expired, and hides for trial or open-ended", () => {
  const fiveDays = subscriptionReminderCopy(sample({ daysRemaining: 5, reminderKind: "ending_soon" }));
  assert.equal(fiveDays?.title, "Votre abonnement expire dans 5 jours");
  assert.match(fiveDays?.body ?? "", /20\/07\/2026/);

  const oneDay = subscriptionReminderCopy(sample({ daysRemaining: 1, reminderKind: "ending_soon" }));
  assert.equal(oneDay?.title, "Votre abonnement expire demain");

  const today = subscriptionReminderCopy(sample({ daysRemaining: 0, reminderKind: "ending_soon" }));
  assert.equal(today?.title, "Votre abonnement expire aujourd’hui");

  const expired = subscriptionReminderCopy(sample({ state: "expired", daysRemaining: -2, reminderKind: "expired" }));
  assert.equal(expired?.title, "Votre abonnement GymTrack est expiré");
  assert.match(expired?.body ?? "", /continue de fonctionner normalement/);

  assert.equal(subscriptionReminderCopy(sample({ trial: true })), null);
  assert.equal(subscriptionReminderCopy(sample({ endsAt: null, endsOn: null, daysRemaining: null, reminderKind: null })), null);
  assert.equal(subscriptionReminderCopy(sample({ state: "active", daysRemaining: 6, reminderKind: null })), null);
});

test("dismisses reminder for the current gym-local day and reappears the next day or on end-date change", () => {
  const storage = memoryStorage();
  const day5 = sample({ localToday: "2026-07-15", daysRemaining: 5 });
  assert.equal(isReminderDismissedForDay(day5, ORG_ID, storage), false);

  dismissReminderForDay(day5, ORG_ID, storage);
  assert.equal(isReminderDismissedForDay(day5, ORG_ID, storage), true);

  const day4 = sample({ localToday: "2026-07-16", daysRemaining: 4 });
  assert.equal(isReminderDismissedForDay(day4, ORG_ID, storage), false);

  const expired = sample({ localToday: "2026-07-15", state: "expired", reminderKind: "expired" });
  assert.equal(isReminderDismissedForDay(expired, ORG_ID, storage), false);
});

test("trial countdown survives a null paid reminder and keeps renewal visible after expiry", () => {
  const trial = sample({ state: "trial", trial: true, reminderKind: null });
  assert.match(subscriptionReminderCopy(trial).title, /5 jours restants/);
  assert.match(subscriptionReminderCopy(trial).body, /124 \/ 300/);
  assert.match(subscriptionReminderCopy({ ...trial, state: "expired" }).body, /accès reste ouvert/);
  assert.equal(subscriptionReminderCopy({ ...trial, state: "active", trial: false }), null);
});
