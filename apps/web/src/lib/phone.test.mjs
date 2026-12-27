import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { whatsappDigits } from "../app/dashboard/_components/member-message/link.ts";
import { normalizePhone } from "./phone.ts";

const { accepted, rejected } = JSON.parse(
  readFileSync(new URL("../../../../tests/fixtures/phone-numbers.json", import.meta.url), "utf8"),
);

test("every accepted format gives the saved phone and the same WhatsApp number", () => {
  assert.ok(accepted.length > 0);
  for (const [input, stored] of accepted) {
    assert.equal(normalizePhone(input), stored, JSON.stringify(input));
    assert.equal(normalizePhone(stored), stored, stored);
    assert.equal(whatsappDigits(input), stored.slice(1), JSON.stringify(input));
  }
});

test("every impossible or ambiguous phone is refused and gives no WhatsApp number", () => {
  assert.ok(rejected.length > 0);
  for (const input of rejected) {
    assert.equal(normalizePhone(input), null, JSON.stringify(input));
    assert.equal(whatsappDigits(input), null, JSON.stringify(input));
  }
});
