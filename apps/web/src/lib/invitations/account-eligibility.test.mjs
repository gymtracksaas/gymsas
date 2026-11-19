import test from "node:test";
import assert from "node:assert/strict";
import { checkInvitationAccount } from "./account-eligibility.ts";

for (const status of ["eligible", "invalid"]) {
  test(`account eligibility returns ${status} only from a valid same-origin response`, async () => {
    const result = await checkInvitationAccount("a".repeat(43), "owner@example.test", async (url, init) => {
      assert.equal(url, "/invite/account/eligibility");
      assert.equal(init.method, "POST");
      assert.equal(init.cache, "no-store");
      assert.deepEqual(JSON.parse(init.body), { token: "a".repeat(43), email: "owner@example.test" });
      return Response.json({ status });
    });
    assert.equal(result, status);
  });
}
test("outages and malformed successes remain unavailable, never an invalid invitation", async () => {
  for (const response of [Response.json({ status: "eligible" }, { status: 503 }), Response.json({ eligible: true }), new Response("edge", { status: 403 })]) {
    assert.equal(await checkInvitationAccount("a".repeat(43), "owner@example.test", async () => response), "unavailable");
  }
  assert.equal(await checkInvitationAccount("a".repeat(43), "owner@example.test", async () => { throw Error("offline"); }), "unavailable");
});
