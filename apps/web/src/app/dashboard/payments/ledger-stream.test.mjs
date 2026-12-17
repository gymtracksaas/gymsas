import assert from "node:assert/strict";
import test from "node:test";
import { readLedgerFrames } from "./ledger-stream.ts";

const encoder = new TextEncoder();

function body(...chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

const workspaceFrame = '{"workspace":{"organization":"A"}}\n';
const ledgerFrame = '{"ledger":{"items":[]}}\n';

test("releases the verified workspace without waiting for ledger rows", async () => {
  let controller;
  const stream = new ReadableStream({ start(value) { controller = value; } });
  const seen = Promise.withResolvers();
  const result = readLedgerFrames(stream, value => {
    seen.resolve(value);
    return value.organization === "A";
  }, value => value);
  controller.enqueue(encoder.encode(workspaceFrame.slice(0, 10)));
  controller.enqueue(encoder.encode(workspaceFrame.slice(10)));
  assert.deepEqual(await seen.promise, { organization: "A" });
  controller.enqueue(encoder.encode(ledgerFrame));
  controller.close();
  assert.deepEqual(await result, { items: [] });
});

test("rejects rows before workspace and rejects a foreign projection", async () => {
  const accepted = () => true;
  const ledger = value => value;
  await assert.rejects(readLedgerFrames(body(ledgerFrame, workspaceFrame), accepted, ledger));
  await assert.rejects(readLedgerFrames(body(workspaceFrame, ledgerFrame), () => false, ledger));
});

test("does not confuse truncated, oversized or duplicate frames with an empty ledger", async () => {
  const accepted = () => true;
  const ledger = value => value;
  for (const invalid of [body(workspaceFrame), body(workspaceFrame, ledgerFrame.slice(0, -1)), body(workspaceFrame, ledgerFrame, ledgerFrame), body(workspaceFrame, "x".repeat(1024 * 1024 + 1))]) {
    await assert.rejects(readLedgerFrames(invalid, accepted, ledger));
  }
});
