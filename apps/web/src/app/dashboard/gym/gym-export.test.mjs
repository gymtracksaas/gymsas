import assert from "node:assert/strict";
import test from "node:test";

import { answerGymExport } from "./export/export-request.ts";
import { exportFailureMessage } from "./gym-export-failure.ts";

const organizationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const post = (body) => new Request("https://app.example.test/dashboard/gym/export", { method: "POST", body: JSON.stringify(body) });

test("the export route sends the password once and streams the ZIP without a cache", async () => {
  const calls = [];
  const response = await answerGymExport(post({ organizationId, password: "secret" }), async (password, init) => {
    calls.push([password, init]);
    return { ok: true, status: 200, data: new Response("zip").body };
  });
  assert.deepEqual(calls, [["secret", { organizationId }]]);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/zip");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("content-disposition"), 'attachment; filename="gymtrack-donnees.zip"');
  assert.equal(await response.text(), "zip");
});

test("the export route refuses a bad request before the API", async () => {
  const never = async () => assert.fail("the API must not be called");
  for (const body of [null, [], {}, { organizationId }, { organizationId: "other", password: "secret" },
    { organizationId, password: "" }, { organizationId, password: "x".repeat(1025) }]) {
    const response = await answerGymExport(post(body), never);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { code: "VALIDATION_ERROR" });
  }
});

test("the export route returns only the code of a refusal", async () => {
  const refuse = (status, code) => answerGymExport(post({ organizationId, password: "secret" }), async () => (
    { ok: false, error: { status, code, message: "internal secret detail" } }
  ));
  const wrong = await refuse(403, "REAUTH_REQUIRED");
  assert.equal(wrong.status, 403);
  assert.deepEqual(await wrong.json(), { code: "REAUTH_REQUIRED" });
  const offline = await refuse(0, undefined);
  assert.equal(offline.status, 503);
  assert.deepEqual(await offline.json(), { code: "SERVICE_UNAVAILABLE" });
});

test("each refusal tells the owner what to do", () => {
  assert.match(exportFailureMessage(403, { code: "REAUTH_REQUIRED" }), /^Mot de passe incorrect/);
  assert.match(exportFailureMessage(409, { code: "GYM_EXPORT_RUNNING" }), /déjà en cours/);
  assert.match(exportFailureMessage(409, { code: "GYM_EXPORT_OUTDATED" }), /import a été annulé.*nouvel export/);
  assert.match(exportFailureMessage(413, { code: "GYM_EXPORT_TOO_LARGE" }), /trop volumineuses/);
  assert.match(exportFailureMessage(403, { code: "FORBIDDEN" }), /Seul le propriétaire/);
  assert.match(exportFailureMessage(401, { code: "UNAUTHENTICATED" }), /Reconnectez-vous/);
  for (const body of [null, "text", { code: 3 }, { code: "toString" }]) {
    assert.match(exportFailureMessage(503, body), /pas pu être préparé/);
  }
});
