import test from "node:test";
import assert from "node:assert/strict";

import { readJwtIssuedAt, signInAfterPasswordChange } from "./post-sign-in.ts";

function fakeJwt(payload) {
  const encode = (value) =>
    Buffer.from(JSON.stringify(value))
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  return `${encode({ alg: "RS256", typ: "JWT" })}.${encode(payload)}.signature`;
}

test("readJwtIssuedAt parses valid server-signed iat and rejects malformed tokens", () => {
  assert.equal(readJwtIssuedAt(fakeJwt({ sub: "user-1", iat: 1798000001 })), 1798000001);
  assert.equal(readJwtIssuedAt(fakeJwt({ sub: ">>>???", iat: 1798000002 })), 1798000002);
  assert.equal(readJwtIssuedAt(fakeJwt({ sub: "user-1" })), null);
  assert.equal(readJwtIssuedAt(fakeJwt({ iat: 0 })), null);
  assert.equal(readJwtIssuedAt(fakeJwt({ iat: -10 })), null);
  assert.equal(readJwtIssuedAt(fakeJwt({ iat: 1798000001.5 })), null);
  assert.equal(readJwtIssuedAt(fakeJwt({ iat: "1798000001" })), null);
  assert.equal(readJwtIssuedAt("not-a-jwt"), null);
  assert.equal(readJwtIssuedAt("a.!!!.c"), null);
  assert.equal(readJwtIssuedAt(null), null);
});

test("continues immediately with one sign-in when token iat is strictly after cutoff", async () => {
  const waits = [];
  let signIns = 0;
  let signOuts = 0;
  const outcome = await signInAfterPasswordChange({
    email: "owner@example.test",
    password: "New-Password-48!",
    sessionValidAfter: 1798000000,
    waitMs: async (ms) => { waits.push(ms); },
    auth: {
      signInWithPassword: async () => {
        signIns += 1;
        return { data: { session: { access_token: fakeJwt({ iat: 1798000001 }) } }, error: null };
      },
      signOutLocal: async () => { signOuts += 1; },
    },
  });
  assert.deepEqual(outcome, { kind: "signed_in", attempts: 1 });
  assert.equal(signIns, 1);
  assert.equal(signOuts, 0);
  assert.deepEqual(waits, []);
});

test("retries once after waiting the exact missing second when first token is in the cutoff second", async () => {
  const waits = [];
  const iats = [1798000000, 1798000001];
  let signOuts = 0;
  const outcome = await signInAfterPasswordChange({
    email: "cashier@example.test",
    password: "New-Password-48!",
    sessionValidAfter: 1798000000,
    waitMs: async (ms) => { waits.push(ms); },
    auth: {
      signInWithPassword: async () => ({
        data: { session: { access_token: fakeJwt({ iat: iats.shift() }) } },
        error: null,
      }),
      signOutLocal: async () => { signOuts += 1; },
    },
  });
  assert.deepEqual(outcome, { kind: "signed_in", attempts: 2 });
  assert.equal(signOuts, 1);
  assert.deepEqual(waits, [1000]);
});

test("falls back after at most two attempts when sign-in keeps returning the cutoff second", async () => {
  const waits = [];
  let signIns = 0;
  let signOuts = 0;
  const outcome = await signInAfterPasswordChange({
    email: "cashier@example.test",
    password: "New-Password-48!",
    sessionValidAfter: 1798000000,
    waitMs: async (ms) => { waits.push(ms); },
    auth: {
      signInWithPassword: async () => {
        signIns += 1;
        return { data: { session: { access_token: fakeJwt({ iat: 1798000000 }) } }, error: null };
      },
      signOutLocal: async () => { signOuts += 1; },
    },
  });
  assert.deepEqual(outcome, { kind: "manual_sign_in", attempts: 2 });
  assert.equal(signIns, 2);
  assert.equal(signOuts, 2);
  assert.deepEqual(waits, [1000]);
});

test("falls back immediately without retrying when clock gap exceeds 3 seconds", async () => {
  const waits = [];
  let signIns = 0;
  let signOuts = 0;
  const outcome = await signInAfterPasswordChange({
    email: "owner@example.test",
    password: "New-Password-48!",
    sessionValidAfter: 1798000000,
    waitMs: async (ms) => { waits.push(ms); },
    auth: {
      signInWithPassword: async () => {
        signIns += 1;
        return { data: { session: { access_token: fakeJwt({ iat: 1797999997 }) } }, error: null };
      },
      signOutLocal: async () => { signOuts += 1; },
    },
  });
  assert.deepEqual(outcome, { kind: "manual_sign_in", attempts: 1 });
  assert.equal(signIns, 1);
  assert.equal(signOuts, 1);
  assert.deepEqual(waits, []);
});

test("falls back immediately without sign-in when older API omits sessionValidAfter", async () => {
  let signIns = 0;
  const outcome = await signInAfterPasswordChange({
    email: "owner@example.test",
    password: "New-Password-48!",
    sessionValidAfter: undefined,
    auth: {
      signInWithPassword: async () => {
        signIns += 1;
        return { data: { session: null }, error: null };
      },
      signOutLocal: async () => {},
    },
  });
  assert.deepEqual(outcome, { kind: "manual_sign_in", attempts: 0 });
  assert.equal(signIns, 0);
});

test("falls back cleanly when sign-in fails, throws, or omits access_token", async () => {
  for (const mode of ["error", "throw", "no-token"]) {
    let signOuts = 0;
    const outcome = await signInAfterPasswordChange({
      email: "owner@example.test",
      password: "New-Password-48!",
      sessionValidAfter: 1798000000,
      waitMs: async () => {},
      auth: {
        signInWithPassword: async () => {
          if (mode === "throw") throw new Error("network down");
          if (mode === "error") return { data: { session: null }, error: new Error("rate limited") };
          return { data: { session: null }, error: null };
        },
        signOutLocal: async () => { signOuts += 1; },
      },
    });
    assert.deepEqual(outcome, { kind: "manual_sign_in", attempts: 1 });
    assert.equal(signOuts, 1);
  }
});

test("ignores device clock skew completely (one hour ahead or behind gives the same result)", async () => {
  const realDateNow = Date.now;
  try {
    for (const offsetMs of [3_600_000, -3_600_000]) {
      Date.now = () => realDateNow() + offsetMs;
      const waits = [];
      const iats = [1798000000, 1798000001];
      const outcome = await signInAfterPasswordChange({
        email: "owner@example.test",
        password: "New-Password-48!",
        sessionValidAfter: 1798000000,
        waitMs: async (ms) => { waits.push(ms); },
        auth: {
          signInWithPassword: async () => ({
            data: { session: { access_token: fakeJwt({ iat: iats.shift() }) } },
            error: null,
          }),
          signOutLocal: async () => {},
        },
      });
      assert.deepEqual(outcome, { kind: "signed_in", attempts: 2 });
      assert.deepEqual(waits, [1000]);
    }
  } finally {
    Date.now = realDateNow;
  }
});
