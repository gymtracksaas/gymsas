import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/cache") {
      return nextResolve("data:text/javascript,export function revalidatePath() {}", context);
    }
    if (specifier === "@/lib/api/customer-api") {
      return nextResolve(
        "data:text/javascript,export function createCustomerApiRequester() { throw new Error('Unexpected API call'); }",
        context,
      );
    }
    return nextResolve(specifier === "./contracts" ? "./contracts.ts" : specifier, context);
  },
});
const { createStaffAction } = await import("./actions.ts");
hooks.deregister();

test("staff creation preserves email shape and checks length after lowercasing", async () => {
  const maxEmail = `${"A".repeat(249)}Z@B.C`;
  for (const [email, expectedField] of [
    ["a@.b.c", "customRoleId"],
    ["a@b.c.", "customRoleId"],
    ["a@b..", "customRoleId"],
    [maxEmail, "customRoleId"],
    [`${"A".repeat(249)}İ@B.C`, "email"],
    ["a@.b", "email"],
    ["a@b.", "email"],
    ["a@@b.c", "email"],
    ["a@b.\u00a0c", "email"],
  ]) {
    const form = new FormData();
    form.set("displayName", "Amina");
    form.set("email", ` ${email} `);
    const result = await createStaffAction({ message: null }, form);
    assert.equal(result.field, expectedField, JSON.stringify(email));
    assert.equal(result.email, email.toLowerCase());
  }
});
