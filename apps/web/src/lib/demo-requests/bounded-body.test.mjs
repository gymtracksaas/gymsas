import test from "node:test";
import assert from "node:assert/strict";

import {
  BOUNDED_BODY_MAX_BYTES,
  readBoundedJsonBody,
} from "./bounded-body.ts";

function streamOf(text) {
  const bytes = new TextEncoder().encode(text);
  const chunkSize = 1024;
  return new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        controller.enqueue(bytes.slice(offset, offset + chunkSize));
      }
      controller.close();
    },
  });
}

function requestWith(body, headers = {}, { streamed = true } = {}) {
  return new Request("http://localhost/free-trial/submit", {
    method: "POST",
    ...(body === undefined
      ? {}
      : streamed
        ? { body: streamOf(body), duplex: "half" }
        : { body }),
    headers,
  });
}

test("reads and parses a bounded JSON body", async () => {
  const result = await readBoundedJsonBody(
    requestWith(JSON.stringify({ fullName: "Salma", gymName: "Atlas" })),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, { fullName: "Salma", gymName: "Atlas" });
});

test("rejects an over-bound declared content length without reading the body", async () => {
  const result = await readBoundedJsonBody(
    requestWith(JSON.stringify({ a: 1 }), {
      "content-length": String(BOUNDED_BODY_MAX_BYTES + 1),
    }),
  );
  assert.deepEqual(result, { ok: false, reason: "too_large" });
});

test("caps an actual chunked body over the bound", async () => {
  const oversize = " ".repeat(BOUNDED_BODY_MAX_BYTES + 100) + JSON.stringify({ a: 1 });
  const result = await readBoundedJsonBody(requestWith(oversize));
  assert.deepEqual(result, { ok: false, reason: "too_large" });
});

test("rejects a compressed body rather than inflating it", async () => {
  const result = await readBoundedJsonBody(
    requestWith(JSON.stringify({ a: 1 }), { "content-encoding": "gzip" }),
  );
  assert.deepEqual(result, { ok: false, reason: "unsupported_encoding" });
  const identity = await readBoundedJsonBody(
    requestWith(JSON.stringify({ a: 1 }), { "content-encoding": "identity" }),
  );
  assert.equal(identity.ok, true);
});

test("rejects malformed JSON and a missing body", async () => {
  assert.deepEqual(
    await readBoundedJsonBody(requestWith("{not json")),
    { ok: false, reason: "invalid" },
  );
  assert.deepEqual(
    await readBoundedJsonBody(requestWith(undefined)),
    { ok: false, reason: "invalid" },
  );
});
