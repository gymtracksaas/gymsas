import assert from "node:assert/strict";
import test from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../test-support/page-render.mjs";

const profile = () => renderDashboardFile("../profile/page.tsx", "default");

test("the profile separates an authentication outage from a signed-out visitor", async () => {
  signInForPageRender({ id: "00000000-0000-4000-8000-000000000010", email: "staff@example.test" });
  assert.doesNotMatch(await profile(), /staff@example\.test|Choisir une photo|Changer la photo/);
  globalThis.__pageRenderAuth = { user: null, accessToken: null, failure: "unavailable" };
  const outage = await profile();
  assert.match(outage, /Votre profil est temporairement indisponible/);
  assert.match(outage, /href="\/profile"/);
  assert.doesNotMatch(outage, /Choisir une photo|Changer la photo/);
  globalThis.__pageRenderAuth = { user: null, accessToken: null };
  await assert.rejects(profile(), (error) => error.digest?.includes("/login"));
});
