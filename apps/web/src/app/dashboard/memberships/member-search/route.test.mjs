import assert from "node:assert/strict";
import test from "node:test";
import module from "node:module";
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { resolve as resolvePath } from "node:path";

const hooks = module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") {
      return { url: "data:text/javascript,", format: "module", shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      const base = resolvePath(process.cwd(), "src", specifier.slice(2));
      for (const ext of [".ts", ".tsx", ".mjs", ".js"]) {
        if (existsSync(base + ext)) return nextResolve(pathToFileURL(base + ext).href, context);
      }
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && !/\.[a-z]+$/i.test(specifier)) {
      const base = resolvePath(context.parentURL ? new URL(".", context.parentURL).pathname : process.cwd(), specifier);
      for (const ext of [".ts", ".tsx", ".mjs", ".js"]) {
        if (existsSync(base + ext)) return nextResolve(pathToFileURL(base + ext).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

let POST;
try {
  ({ POST } = await import("./route.ts"));
} finally {
  hooks.deregister();
}

test("pre-aborted request returns 499 without parsing", async () => {
  const controller = new AbortController();
  controller.abort();
  const request = new Request("http://localhost/api", { method: "POST", body: "{}", signal: controller.signal });
  const response = await POST(request);
  assert.equal(response.status, 499);
});
test("body parse cancellation returns 499", async () => {
  const controller = new AbortController();
  const body = new ReadableStream({
    pull(streamController) {
      controller.abort();
      streamController.error(new DOMException("aborted", "AbortError"));
    },
  });
  const request = new Request("http://localhost/api", {
    method: "POST",
    body,
    signal: controller.signal,
    duplex: "half",
  });
  const response = await POST(request);
  assert.equal(response.status, 499);
});
