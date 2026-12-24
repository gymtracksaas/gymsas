import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { permissionInFrench } from "./permission-words.ts";

const API = new URL("../../../../../api/src/", import.meta.url);
const read = (file) => readFileSync(new URL(file, API), "utf8");
const keys = [...read("authorization/permission-catalog.ts").match(/export const permissionKeys = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map(([, key]) => key);
const metadata = read("staff-roles/permission-metadata.ts");
const labels = new Map([...metadata.matchAll(/'([a-z.]+)': \{ label: '([^']+)', group: '([a-z]+)' \}/g)].map(([, key, label, group]) => [key, { label, group }]));
const groups = new Map([...metadata.matchAll(/\{ id: '([a-z]+)', label: '([^']+)' \}/g)].map(([, id, label]) => [id, label]));
const limitations = new Map(metadata.split(/\n {4}(?=')/).flatMap((entry) => {
  const found = entry.match(/^'([a-z.]+)': \{[\s\S]*?limitation:\s*'([^']+)'/);
  return found ? [[found[1], found[2]]] : [];
}));
const words = keys.map((key) => [key, permissionInFrench({
  key,
  label: labels.get(key)?.label ?? "",
  group: groups.get(labels.get(key)?.group) ?? "",
  limitation: limitations.get(key) ?? null,
})]);

test("the API permission list, groups and limits are all read by this check", () => {
  assert.ok(keys.length >= 14);
  assert.deepEqual([...labels.keys()].toSorted(), keys.toSorted());
  assert.ok(groups.size >= 4);
  assert.equal(limitations.size, metadata.match(/limitation:\s*'/g).length);
});

test("every API permission has its own French name, explanation, group and limit", () => {
  for (const [key, french] of words) {
    const api = labels.get(key);
    assert.notEqual(french.label, api.label, `${key} needs a French name`);
    assert.ok(french.explanation, `${key} needs a French explanation`);
    assert.notEqual(french.group, groups.get(api.group), `${key} needs a French group`);
    if (limitations.has(key)) assert.notEqual(french.limitation, limitations.get(key), `${key} needs a French limit`);
    else assert.equal(french.limitation, null, `${key} has no limit in the API`);
  }
  for (const field of ["label", "explanation"]) {
    assert.equal(new Set(words.map(([, french]) => french[field])).size, keys.length, `each ${field} is different`);
  }
});

test("a permission without French words keeps the words of the API", () => {
  assert.deepEqual(
    permissionInFrench({ key: "lockers.read", label: "View lockers", group: "Lockers", limitation: "Only one site." }),
    { label: "View lockers", group: "Lockers", explanation: null, limitation: "Only one site." },
  );
  assert.equal(permissionInFrench({ key: "constructor", label: "API label", group: "toString", limitation: null }).label, "API label");
  assert.equal(permissionInFrench({ key: "constructor", label: "API label", group: "toString", limitation: null }).group, "toString");
});

test("the French words are given to an already translated permission without a change", () => {
  const [, once] = words.find(([key]) => key === "memberships.update");
  assert.deepEqual(permissionInFrench({ key: "memberships.update", ...once }), once);
});
