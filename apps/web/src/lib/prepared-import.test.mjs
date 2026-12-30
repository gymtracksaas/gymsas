import assert from "node:assert/strict";
import test from "node:test";

import { parsePreparedImportCheck, uploadPreparedImport } from "./prepared-import.ts";

const answer = {
  counts: { total: 3, ready: 1, duplicate: 1, error: 1 }, freePlaces: null,
  errors: [{ rowNumber: 4, codes: [{ field: "phone", code: "INVALID_PHONE" }] }],
  columns: [{ header: "Nom complet", field: "fullName" }, { header: "Ville", field: null }],
};
const upload = { organizationId: "gym", siteId: "site", file: new File(["a;b"], "liste été.csv"), send: true };

test("a check explains rows and columns in English", () => {
  const check = parsePreparedImportCheck(answer);
  assert.deepEqual(check?.errors, [{ rowNumber: 4, messages: ["The phone number is not valid"] }]);
  assert.deepEqual(check?.columns, [{ header: "Nom complet", label: "Full name" }, { header: "Ville", label: null }]);
  for (const invalid of [null, { ...answer, counts: {} }, { ...answer, freePlaces: "3" }, { ...answer, errors: [{}] }]) {
    assert.equal(parsePreparedImportCheck(invalid), null);
  }
});

test("a file is sent once with its action and encoded name", async () => {
  const calls = [];
  const result = await uploadPreparedImport(upload, async (url, init) => {
    calls.push([url, init.headers["x-import-filename"]]);
    return Response.json(answer, { status: 201 });
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [["/admin/organizations/gym/import/file?siteId=site&action=send", "liste%20%C3%A9t%C3%A9.csv"]]);
});

test("a lost answer is uncertain only when sending", async () => {
  const lost = async () => { throw new Error("offline"); };
  const broken = async () => Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 });
  for (const fetcher of [lost, broken]) {
    const sent = await uploadPreparedImport(upload, fetcher);
    assert.equal(!sent.ok && sent.uncertain, true);
    const checked = await uploadPreparedImport({ ...upload, send: false }, fetcher);
    assert.equal(!checked.ok && checked.uncertain, false);
  }
});

test("a refused file keeps its reason, and an empty file is never sent", async () => {
  const refused = await uploadPreparedImport(upload, async () => Response.json({ code: "PREPARED_IMPORT_WAITING" }, { status: 409 }));
  assert.equal(!refused.ok && !refused.uncertain && /already has an import/.test(refused.message), true);
  const signedOut = await uploadPreparedImport(upload, async () => Response.json({ code: "UNAUTHENTICATED" }, { status: 401 }));
  assert.equal(!signedOut.ok && signedOut.signedOut, true);
  const empty = await uploadPreparedImport({ ...upload, file: new File([], "vide.csv") }, async () => assert.fail("must not send"));
  assert.equal(empty.ok, false);
});
