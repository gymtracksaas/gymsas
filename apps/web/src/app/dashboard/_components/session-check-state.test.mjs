import assert from "node:assert/strict";
import test from "node:test";

import { SESSION_CHECK_SCREEN_DELAY_MS, SESSION_CHECK_SLOW_MS, sessionCheckMessage } from "./session-check-state.ts";

const online = { offline: false, failed: false };

test("a quick access check shows no text, then the wait is explained without a retry", () => {
  assert.equal(sessionCheckMessage({ ...online, progress: "covered" }), null);
  assert.deepEqual(sessionCheckMessage({ ...online, progress: "checking" }), {
    title: "Vérification de votre accès…",
    detail: "Votre page revient dans un instant.",
    retry: false,
  });
  assert.ok(SESSION_CHECK_SCREEN_DELAY_MS < SESSION_CHECK_SLOW_MS);
});

test("a long or failed check offers a retry at once", () => {
  const slow = {
    title: "Vérification de votre accès…",
    detail: "Cela prend plus de temps que d’habitude.",
    retry: true,
  };
  assert.deepEqual(sessionCheckMessage({ ...online, progress: "slow" }), slow);
  for (const progress of ["covered", "checking"]) {
    assert.deepEqual(sessionCheckMessage({ offline: false, failed: true, progress }), slow);
  }
});

test("a missing connection has its own text at every step", () => {
  for (const progress of ["covered", "checking", "slow"]) {
    for (const failed of [false, true]) {
      assert.deepEqual(sessionCheckMessage({ offline: true, failed, progress }), {
        title: "Vous êtes hors connexion.",
        detail: "Votre page revient dès que la connexion est rétablie.",
        retry: true,
      });
    }
  }
});
