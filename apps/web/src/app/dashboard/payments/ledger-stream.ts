const MAX_LEDGER_STREAM_BYTES = 1024 * 1024;

export async function readLedgerFrames<T>(
  stream: ReadableStream<Uint8Array>,
  acceptWorkspace: (value: unknown) => boolean,
  readLedger: (value: unknown) => T,
): Promise<T> {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let buffer = "";
  let workspaceReceived = false;
  let ledger: { value: T } | undefined;
  let ended = false;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) {
        ended = true;
        buffer += decoder.decode();
        if (buffer || !ledger) throw new Error("Incomplete ledger stream");
        return ledger.value;
      }
      bytes += part.value.byteLength;
      if (bytes > MAX_LEDGER_STREAM_BYTES) throw new Error("Ledger stream too large");
      buffer += decoder.decode(part.value, { stream: true });
      let end = buffer.indexOf("\n");
      while (end !== -1) {
        const frame: unknown = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (!frame || typeof frame !== "object" || Object.keys(frame).length !== 1) throw new Error("Invalid ledger frame");
        if (!workspaceReceived && "workspace" in frame && acceptWorkspace(frame.workspace)) {
          workspaceReceived = true;
        } else if (workspaceReceived && !ledger && "ledger" in frame) {
          ledger = { value: readLedger(frame.ledger) };
        } else {
          throw new Error("Invalid ledger frame order");
        }
        end = buffer.indexOf("\n");
      }
    }
  } finally {
    if (!ended) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
