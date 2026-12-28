import assert from "node:assert/strict";
import test from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
signInForPageRender(user);

const organization = {
  id: id(1), name: "Atlas Gym", role: "owner", status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false, hasCashPin: false,
};
const workspace = { user, organization, organizationCount: 1, platformAdmin: false };

async function render(file, params) {
  const paths = [];
  globalThis.fetch = async (url) => {
    const { pathname } = new URL(String(url));
    paths.push(pathname);
    if (pathname === "/history") {
      return Response.json({ data: { items: [], hasNewer: false, hasOlder: false, selectedActor: null }, workspace }, { headers: { "x-gymtrack-workspace": "selected" } });
    }
    return new Response([{ workspace }, { ledger: { items: [], hasMore: false, selectedCollector: null } }].map((frame) => `${JSON.stringify(frame)}\n`).join(""),
      { headers: { "content-type": "application/x-ndjson" } });
  };
  const html = await renderDashboardFile(file, "default", { searchParams: Promise.resolve({ organization: organization.id, ...params }) });
  assert.equal(paths.length, 1, "the picker reads nobody before it is opened");
  return html;
}

test("Caisse keeps its own collector field, words and selection", async () => {
  for (const selected of ["", id(20)]) {
    const html = await render("payments/page.tsx", selected ? { recordedByAuthUserId: selected } : {});
    assert.match(html, new RegExp(`name="recordedByAuthUserId"[^>]*value="${selected}"`));
    assert.match(html, /Encaissé par<\//);
    assert.match(html, /placeholder="Rechercher un encaisseur"/);
    assert.match(html, /aria-label="Afficher les encaisseurs"/);
    assert.doesNotMatch(html, /actorAuthUserId|Rechercher une personne/);
  }
});

test("Historique uses the same picker with its own field and words", async () => {
  for (const selected of ["", id(20)]) {
    const html = await render("history/page.tsx", selected ? { actorAuthUserId: selected } : {});
    assert.match(html, new RegExp(`name="actorAuthUserId"[^>]*value="${selected}"`));
    assert.match(html, /placeholder="Rechercher une personne"/);
    assert.match(html, /aria-label="Afficher les personnes"/);
    assert.doesNotMatch(html, /recordedByAuthUserId|encaisseur/);
  }
});
