import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const webRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const repoRoot = resolve(webRoot, "../..");
const require = createRequire(import.meta.url);
const vitestRequire = createRequire(require.resolve(resolve(repoRoot, "apps/api/node_modules/vitest")));

let rolldownLoader;
let sharedBrowserPromise;
const bundleCache = new Map();

async function loadRolldown() {
  if (!rolldownLoader) {
    rolldownLoader = import(pathToFileURL(vitestRequire.resolve("rolldown")).href).then((mod) => mod.rolldown);
  }
  return rolldownLoader;
}

export async function bundleBrowserEntry(entryPath, define = {}, alias = {}, singleFile = false) {
  const rolldown = await loadRolldown();
  const bundle = await rolldown({
    input: resolve(webRoot, entryPath),
    cwd: webRoot,
    platform: "browser",
    resolve: { alias: { "@": resolve(webRoot, "src"), ...alias }, conditionNames: ["browser", "import", "default"] },
    transform: { define: { "process.env.NODE_ENV": '"test"', ...define } },
    onwarn(warning, warn) {
      if (warning.code === "MODULE_LEVEL_DIRECTIVE") return;
      warn(warning);
    },
  });
  try {
    const { output } = await bundle.generate({ format: "esm", ...(singleFile ? { codeSplitting: false } : {}) });
    return new Map(output.map((chunk) => [`/${chunk.fileName}`, chunk.code]));
  } finally {
    await bundle.close();
  }
}

async function bundleFixture(entryPath, alias) {
  const key = JSON.stringify([resolve(webRoot, entryPath), alias]);
  if (!bundleCache.has(key)) bundleCache.set(key, [...(await bundleBrowserEntry(entryPath, {}, alias, true)).values()][0]);
  return bundleCache.get(key);
}

async function getSharedBrowser() {
  if (!sharedBrowserPromise) {
    sharedBrowserPromise = chromium.launch({ headless: true });
  }
  return sharedBrowserPromise;
}

export async function closeSharedBrowser() {
  if (!sharedBrowserPromise) return;
  const promise = sharedBrowserPromise;
  sharedBrowserPromise = null;
  const browser = await promise;
  await browser.close();
}

export async function mountComponent(entryPath, options = {}) {
  const { viewport = { width: 1280, height: 720 }, htmlClass = "", alias = {} } = options;
  const code = await bundleFixture(entryPath, alias);
  const server = createServer((req, res) => {
    if (req.url === "/bundle.js") {
      res.setHeader("Content-Type", "text/javascript; charset=utf-8");
      res.end(code);
      return;
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><html class="${htmlClass}"><head><meta charset="utf-8" /></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  const browser = await getSharedBrowser();
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  let disposed = false;
  async function dispose() {
    if (disposed) return;
    disposed = true;
    await context.close().catch(() => {});
    await new Promise((done) => {
      server.closeAllConnections();
      server.close(() => done());
    });
  }

  try {
    await page.goto(origin);
    await page.waitForFunction(() => Boolean(document.getElementById("root")?.childElementCount));
  } catch (error) {
    await dispose();
    throw error;
  }

  return {
    page,
    context,
    origin,
    consoleErrors,
    pageErrors,
    dispose,
    [Symbol.asyncDispose]: dispose,
  };
}
