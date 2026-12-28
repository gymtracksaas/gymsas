import test from "node:test";
import assert from "node:assert/strict";

import { EMPTY_MEMBER_PREFILL, newMemberHref, prefillFromParams, prefillFromSearch } from "./member-prefill.ts";

const ORGANIZATION = "00000000-0000-4000-8000-000000000001";

test("a typed phone fills the phone and a typed name fills the name", () => {
  for (const phone of ["0612345678", "+212 6 12-34-56-78", "06.12.34", "+33 6 12 34 56 78"]) {
    assert.deepEqual(prefillFromSearch(` ${phone} `), { firstName: "", lastName: "", phone });
  }
  assert.deepEqual(prefillFromSearch("  Salma   El Alami "), { firstName: "Salma", lastName: "El Alami", phone: "" });
  assert.deepEqual(prefillFromSearch("سلمى العلمي"), { firstName: "سلمى", lastName: "العلمي", phone: "" });
  assert.deepEqual(prefillFromSearch("Salma"), { firstName: "Salma", lastName: "", phone: "" });
});

test("a short number or an empty search fills nothing", () => {
  for (const query of ["1234", "", "  ", "--"]) assert.deepEqual(prefillFromSearch(query), EMPTY_MEMBER_PREFILL, query);
});

test("the form reads only single texts from the address and shortens them", () => {
  assert.deepEqual(prefillFromParams({ firstName: " Salma ", lastName: ["A", "B"], phone: "0".repeat(40) }), {
    firstName: "Salma",
    lastName: "",
    phone: "0".repeat(30),
  });
  assert.deepEqual(prefillFromParams({}), EMPTY_MEMBER_PREFILL);
});

test("the new member link carries the search to the form this person may use", () => {
  const register = new URL(newMemberHref("register", ORGANIZATION, "0612345678"), "https://gym.test");
  assert.equal(register.pathname, "/dashboard/members/register");
  assert.deepEqual(Object.fromEntries(register.searchParams), { organization: ORGANIZATION, phone: "0612345678" });
  const simple = new URL(newMemberHref("new", ORGANIZATION, "Salma Alami"), "https://gym.test");
  assert.equal(simple.pathname, "/dashboard/members/new");
  assert.deepEqual(Object.fromEntries(simple.searchParams), { organization: ORGANIZATION, firstName: "Salma", lastName: "Alami" });
});
