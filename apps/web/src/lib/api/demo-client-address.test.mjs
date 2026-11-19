import test from "node:test";
import assert from "node:assert/strict";

import {
  demoRequestTrustedProxyHops,
  normalizeForwardedAddress,
  resolveDemoVisitorAddress,
} from "./demo-client-address.ts";

test("trusted proxy hops default to one only on Vercel", () => {
  assert.equal(demoRequestTrustedProxyHops({ VERCEL: "1" }), 1);
  assert.equal(demoRequestTrustedProxyHops({}), 0);
  for (const value of ["-1", "abc", "99"]) {
    assert.equal(demoRequestTrustedProxyHops({ DEMO_REQUEST_TRUSTED_PROXY_HOPS: value }), 0);
  }
  assert.equal(demoRequestTrustedProxyHops({ DEMO_REQUEST_TRUSTED_PROXY_HOPS: "2" }), 2);
});

test("normalizeForwardedAddress handles ports, brackets and IPv4-mapped IPv6", () => {
  assert.equal(normalizeForwardedAddress("203.0.113.7"), "203.0.113.7");
  assert.equal(normalizeForwardedAddress("203.0.113.7:44321"), "203.0.113.7");
  assert.equal(normalizeForwardedAddress("203.0.113.7:65535"), "203.0.113.7");
  assert.equal(normalizeForwardedAddress("[2001:DB8::1]:443"), "2001:db8::1");
  assert.equal(normalizeForwardedAddress("[2001:DB8::1]:65535"), "2001:db8::1");
  assert.equal(normalizeForwardedAddress("::ffff:198.51.100.9"), "198.51.100.9");
  for (const value of [
    "",
    "   ",
    "not-an-ip",
    "999.1.1.1",
    "example.com",
    "203.0.113.7:65536",
    "203.0.113.7:99999",
    "[2001:db8::1]garbage",
    "[2001:db8::1]:",
    "[2001:db8::1]:65536",
    "[2001:db8::1",
    null,
    undefined,
  ]) {
    assert.equal(normalizeForwardedAddress(value), undefined, String(value));
  }
});

test("resolveDemoVisitorAddress counts trusted hops from the right", () => {
  const headers = new Headers({ "x-forwarded-for": "9.9.9.9, 203.0.113.7, 10.0.0.1" });
  assert.equal(resolveDemoVisitorAddress(headers, 1), "10.0.0.1");
  assert.equal(resolveDemoVisitorAddress(headers, 2), "203.0.113.7");
  assert.equal(resolveDemoVisitorAddress(headers, 3), "9.9.9.9");
  assert.equal(resolveDemoVisitorAddress(headers, 0), undefined);
  assert.equal(resolveDemoVisitorAddress(headers, 4), undefined);
});

test("a malformed or absent header yields no forwarded address", () => {
  assert.equal(resolveDemoVisitorAddress(new Headers(), 1), undefined);
  assert.equal(
    resolveDemoVisitorAddress(new Headers({ "x-forwarded-for": "not-an-ip" }), 1),
    undefined,
  );
  assert.equal(
    resolveDemoVisitorAddress(new Headers({ "x-real-ip": "203.0.113.7" }), 1),
    "203.0.113.7",
  );
  for (const value of ["1.2.3.4,,5.6.7.8", ",1.2.3.4", "1.2.3.4,", " , "]) {
    assert.equal(
      resolveDemoVisitorAddress(new Headers({ "x-forwarded-for": value }), 1),
      undefined,
      value,
    );
  }
});
