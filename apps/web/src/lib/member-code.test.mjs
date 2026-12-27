import assert from "node:assert/strict";
import test from "node:test";

import { memberReference, parseMemberCode } from "./member-code.ts";

test("a member code is a whole number from 100 sent as text, or absent", () => {
  for (const code of ["100", "124", "99999", "9223372036854775807"]) assert.equal(parseMemberCode(code), code);
  for (const absent of [null, undefined]) assert.equal(parseMemberCode(absent), null);
  for (const invalid of ["099", "99", "GT-1", "GT-000124", 124, "", " 124", "124\n", "12a", {}, false]) {
    assert.throws(() => parseMemberCode(invalid), /Invalid member code/, JSON.stringify(invalid));
  }
});

test("the displayed reference is the short code, else the old number", () => {
  assert.equal(memberReference({ memberCode: "124", memberNumber: "GT-000255" }), "124");
  assert.equal(memberReference({ memberCode: "124", memberNumber: null }), "124");
  assert.equal(memberReference({ memberCode: null, memberNumber: "GT-000255" }), "GT-000255");
  assert.equal(memberReference({ memberCode: null, memberNumber: null }), null);
});
