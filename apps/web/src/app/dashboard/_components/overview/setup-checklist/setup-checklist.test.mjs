import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { signInForPageRender } from "../../../../../../test-support/page-render.mjs";

const { updateSetupChecklistAction } = await import("./actions.ts");
const {
  isOptionalSetupStep,
  parseSetupChecklist,
  parseSetupChecklistUpdateInput,
  parseSetupChecklistUpdateState,
  setupChecklistSteps,
} = await import("../../../_lib/setup-checklist.ts");
const { setupChecklistCopy, setupChecklistLanguages, setupChecklistProgressText } = await import("./guides.ts");

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
signInForPageRender({ id: id(10), email: "owner@example.test" });
const context = Response.json({
  user: { id: id(10), email: "owner@example.test" },
  organizations: [{ id: id(1), name: "Atlas Gym", role: "owner", status: "active", sites: [] }],
  platformAdmin: false,
});

const requests = [];
let respond;
beforeEach(() => {
  requests.length = 0;
  globalThis.fetch = async (input, init = {}) => {
    const { pathname } = new URL(String(input));
    if (pathname === "/v1/me/context") return context.clone();
    requests.push({ call: `${init.method ?? "GET"} ${pathname}`, body: init.body ? JSON.parse(String(init.body)) : null });
    return respond(pathname);
  };
});

test("setup checklist contract parses only complete step and skip states", () => {
  const valid = { steps: { gym: true, plan: false, member: true, staff: false, offers: false, insurance: false, fees: false, schedule: false, payment: false }, skippedSteps: ["staff", "offers"] };
  assert.deepEqual(parseSetupChecklist(valid), valid);
  assert.throws(() => parseSetupChecklist(null));
  assert.throws(() => parseSetupChecklist({ steps: { gym: true }, skippedSteps: [] }));
  assert.throws(() => parseSetupChecklist({ ...valid, steps: { ...valid.steps, member: "yes" } }));
  assert.throws(() => parseSetupChecklist({ ...valid, skippedSteps: "staff" }));
  assert.deepEqual(parseSetupChecklist({ ...valid, skippedSteps: ["future-step", "payment", "offers"] }).skippedSteps, ["offers"],
    "a step this version does not know never hides the whole list");
  assert.deepEqual(parseSetupChecklistUpdateState({ visible: false, skippedSteps: ["staff"] }), { visible: false, skippedSteps: ["staff"] });
  assert.throws(() => parseSetupChecklistUpdateState({ visible: "yes", skippedSteps: [] }));
});

test("setup checklist updates accept only hide, reopen, and skip or unskip for an optional step", () => {
  assert.deepEqual(parseSetupChecklistUpdateInput({ action: "hide" }), { action: "hide" });
  assert.deepEqual(parseSetupChecklistUpdateInput({ action: "reopen" }), { action: "reopen" });
  for (const action of ["skip", "unskip"]) {
    for (const step of ["staff", "offers", "insurance", "fees", "schedule"]) assert.deepEqual(parseSetupChecklistUpdateInput({ action, step }), { action, step });
  }
  for (const invalid of [
    null,
    {},
    { action: "hide", step: "staff" },
    { action: "reopen", extra: true },
    { action: "skip" },
    { action: "skip", step: "payment" },
    { action: "skip", step: "staff", extra: true },
    { action: "unskip" },
    { action: "delete" },
  ]) {
    assert.equal(parseSetupChecklistUpdateInput(invalid), null, JSON.stringify(invalid));
  }
});

test("every setup step has a French and Latin-letter Darija guide and progress copy", () => {
  assert.deepEqual(setupChecklistLanguages.map(({ key }) => key), ["fr", "darija"]);
  assert.equal(setupChecklistLanguages[1].lang, "ary-Latn");
  for (const step of setupChecklistSteps) {
    const copy = setupChecklistCopy.steps[step];
    for (const language of ["fr", "darija"]) {
      for (const value of [copy.title[language], copy.guide[language], copy.action[language]]) {
        assert.ok(typeof value === "string" && value.trim().length > 0, `${step}.${language}`);
      }
      assert.doesNotMatch(copy.guide.darija, /[\u0600-\u06FF]/);
    }
  }
  assert.deepEqual(setupChecklistSteps.filter(isOptionalSetupStep), ["staff", "offers", "insurance", "fees", "schedule"]);
  assert.equal(setupChecklistProgressText("fr", 0, 5), "0 sur 5 étapes terminées");
  assert.equal(setupChecklistProgressText("darija", 0, 5), "0 mn 5 khatwat kamlin");
  assert.equal(setupChecklistProgressText("fr", 4, 4), setupChecklistCopy.complete.fr);
});

test("the setup checklist action sends one strict PATCH and returns the new state", async () => {
  respond = () => Response.json({ visible: true, skippedSteps: ["staff"] });
  const result = await updateSetupChecklistAction(id(1), { action: "skip", step: "staff" });
  assert.deepEqual(result, { ok: true, state: { visible: true, skippedSteps: ["staff"] } });
  assert.deepEqual(requests, [{ call: "PATCH /setup-checklist", body: { action: "skip", step: "staff" } }]);
});

test("invalid updates never reach the API and refusals or lost answers are explained", async () => {
  respond = () => Response.json({ visible: true, skippedSteps: [] });
  const invalid = await updateSetupChecklistAction(id(1), { action: "skip", step: "payment" });
  assert.equal(invalid.ok, false);
  assert.deepEqual(requests, []);

  respond = () => Response.json({ code: "FORBIDDEN" }, { status: 403 });
  const refused = await updateSetupChecklistAction(id(1), { action: "hide" });
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.match(refused.message, /Seul le propriétaire/);

  respond = () => { throw new TypeError("network"); };
  const lost = await updateSetupChecklistAction(id(1), { action: "hide" });
  assert.equal(lost.ok, false);
  if (!lost.ok) assert.match(lost.message, /interrompue/);
});

test("the gym settings reopen control is present and the customer path allowlist accepts its route", async () => {
  const { readFileSync } = await import("node:fs");
  const gymPage = readFileSync(new URL("../../../gym/page.tsx", import.meta.url), "utf8");
  assert.match(gymPage, /Configuration de la salle/);
  assert.match(gymPage, /<ReopenSetupChecklistButton organizationId=\{organizationId\} \/>/);
  const customerApi = readFileSync(new URL("../../../../../lib/api/customer-api.ts", import.meta.url), "utf8");
  assert.match(customerApi, /gym-details\|setup-checklist/);
});

test("the setup checklist header gives its title the full card width on phones", async () => {
  const { readFileSync } = await import("node:fs");
  const card = readFileSync(new URL("./setup-checklist-card.tsx", import.meta.url), "utf8");
  assert.match(card, /<div className="min-w-0 flex-1 max-sm:basis-full">\s*<h2[^>]*id="setup-checklist-heading"/);
});
