import test from "node:test";
import assert from "node:assert/strict";

import { EMPTY_MEMBER_PREFILL, newMemberHref, prefillFromParams, prefillFromSearch } from "./member-prefill.ts";

const ORGANIZATION = "00000000-0000-4000-8000-000000000001";

test("a typed phone fills the phone and a typed name fills the full name without splitting", () => {
  for (const phone of ["0612345678", "+212 6 12-34-56-78", "06.12.34", "+33 6 12 34 56 78"]) {
    assert.deepEqual(prefillFromSearch(` ${phone} `), { fullName: "", phone });
  }
  assert.deepEqual(prefillFromSearch("  Fatima Zahra El Alami "), { fullName: "Fatima Zahra El Alami", phone: "" });
  assert.deepEqual(prefillFromSearch("سلمى العلمي"), { fullName: "سلمى العلمي", phone: "" });
  assert.deepEqual(prefillFromSearch("Hamza"), { fullName: "Hamza", phone: "" });
});

test("a short number or an empty search fills nothing", () => {
  for (const query of ["1234", "", "  ", "--"]) assert.deepEqual(prefillFromSearch(query), EMPTY_MEMBER_PREFILL, query);
});

test("the form reads only single texts from the address and shortens them", () => {
  assert.deepEqual(prefillFromParams({ fullName: " Fatima Zahra El Alami ", phone: "0".repeat(40) }), {
    fullName: "Fatima Zahra El Alami",
    phone: "0".repeat(30),
  });
  assert.deepEqual(prefillFromParams({ firstName: " Salma ", lastName: ["A", "B"], phone: "0".repeat(40) }), {
    fullName: "Salma",
    phone: "0".repeat(30),
  });
  assert.deepEqual(prefillFromParams({}), EMPTY_MEMBER_PREFILL);
});

test("the new member link carries the search to the form this person may use", () => {
  const register = new URL(newMemberHref("register", ORGANIZATION, "0612345678"), "https://gym.test");
  assert.equal(register.pathname, "/dashboard/members/register");
  assert.deepEqual(Object.fromEntries(register.searchParams), { organization: ORGANIZATION, phone: "0612345678" });
  const simple = new URL(newMemberHref("new", ORGANIZATION, "Fatima Zahra El Alami"), "https://gym.test");
  assert.equal(simple.pathname, "/dashboard/members/new");
  assert.deepEqual(Object.fromEntries(simple.searchParams), { organization: ORGANIZATION, fullName: "Fatima Zahra El Alami" });
});
