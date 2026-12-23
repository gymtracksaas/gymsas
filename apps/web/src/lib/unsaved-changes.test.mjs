import test from "node:test";
import assert from "node:assert/strict";
import { enteredValues, hasChanged, isSamePageNavigation } from "./unsaved-changes.ts";

const field = (name, value, type = "text") => ({ name, type, value });
const checkbox = (value, checked) => ({ name: "siteIds", type: "checkbox", value, checked });
const radio = (name, value, checked) => ({ name, type: "radio", value, checked });

function form({ name = "", plan = "monthly", sites = [false, false], startDate = "2026-12-23", attempt = "first" } = {}) {
  return enteredValues([
    field("idempotencyKey", attempt, "hidden"),
    field("", "MAD"),
    field("name", name),
    field("planId", plan, "select-one"),
    field("startDate", startDate, "date"),
    checkbox("agdal", sites[0]),
    checkbox("maarif", sites[1]),
  ]);
}

test("only what differs from the starting values is a change", () => {
  const start = form();
  for (const [label, current, changed] of [
    ["untouched", form(), false],
    ["typed text", form({ name: "Sara" }), true],
    ["another list choice", form({ plan: "annual" }), true],
    ["a ticked checkbox", form({ sites: [false, true] }), true],
    ["put back", form({ name: "", plan: "monthly", sites: [false, false] }), false],
    ["a renewed hidden value", form({ attempt: "second" }), false],
  ]) assert.equal(hasChanged(start, current), changed, label);
});

test("a date filled before the person starts is not a change, and editing it is", () => {
  const start = form({ startDate: "2027-01-01" });
  assert.equal(hasChanged(start, form({ startDate: "2027-01-01" })), false);
  assert.equal(hasChanged(start, form({ startDate: "2027-01-02" })), true);
});

test("a field that appears empty later is not a change until it holds a value", () => {
  const start = enteredValues([field("planId", "", "select-one")]);
  assert.equal(hasChanged(start, enteredValues([field("planId", "", "select-one"), field("memberId", "", "textarea")])), false);
  assert.equal(hasChanged(start, enteredValues([field("planId", "", "select-one"), field("memberId", "member-1", "textarea")])), true);
});

test("distinct radio values detect switching and reverting", () => {
  const start = enteredValues([radio("priority", "normal", true), radio("priority", "important", false)]);
  assert.equal(hasChanged(start, enteredValues([radio("priority", "normal", true), radio("priority", "important", false)])), false);
  assert.equal(hasChanged(start, enteredValues([radio("priority", "normal", false), radio("priority", "important", true)])), true);
  assert.equal(hasChanged(start, enteredValues([radio("priority", "normal", true), radio("priority", "important", false)])), false);
});

test("isSamePageNavigation detects clicking the already open page", () => {
  const here = "https://gymtrack.example/dashboard/staff?organization=org-1";
  assert.equal(isSamePageNavigation("/dashboard/staff?organization=org-1", here), true);
  assert.equal(isSamePageNavigation("/dashboard/staff?organization=org-1#top", here), true);
  assert.equal(isSamePageNavigation("/dashboard/members?organization=org-1", here), false);
  assert.equal(isSamePageNavigation("/dashboard/staff?organization=org-2", here), false);
  assert.equal(isSamePageNavigation("/select-organization", here), false);
});
