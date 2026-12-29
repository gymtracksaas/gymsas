import { existsSync, readFileSync } from "node:fs";
import module from "node:module";
import { fileURLToPath } from "node:url";
import { renderToReadableStream } from "react-dom/server";
import ts from "../../../scripts/dev/ts-api.mjs";

const WEB_SRC = new URL("../src/", import.meta.url);
const DASHBOARD = new URL("app/dashboard/", WEB_SRC);

const stubs = new Map([
  ["next/navigation", `export { redirect } from ${JSON.stringify(import.meta.resolve("next/dist/client/components/redirect.js"))};
    export function notFound() { const error = new Error("NEXT_NOT_FOUND"); error.digest = "NEXT_HTTP_ERROR_FALLBACK;404"; throw error; }
    export const useRouter = () => ({}); export const usePathname = () => "/dashboard"; export const useSearchParams = () => new URLSearchParams();
    export const unstable_rethrow = () => undefined; export const unstable_isUnrecognizedActionError = () => false;`],
  ["next/headers", "export const cookies = async () => ({ get: () => undefined }); export const headers = async () => new Headers();"],
  ["next/cache", "export const revalidatePath = () => undefined; export const refresh = () => undefined;"],
  ["next/dynamic", "export default () => () => null;"],
  ["next/link", `import { createElement } from ${JSON.stringify(import.meta.resolve("react"))};
    export default ({ children, className, href, "aria-label": label }) => createElement("a", { "aria-label": label, className, href }, children);`],
  ["next/form", `import { createElement } from ${JSON.stringify(import.meta.resolve("react"))};
    export default ({ children, className, action }) => createElement("form", { action, className }, children);`],
  ["next/image", `import { createElement } from ${JSON.stringify(import.meta.resolve("react"))};
    export default ({ src, alt, className }) => createElement("img", { src, alt, className });`],
  ["workspace-shell", `import { createElement } from ${JSON.stringify(import.meta.resolve("react"))};
    export const WorkspaceShell = ({ back, children, organization }) => createElement("div", {
      "data-shell": organization.id,
    }, back ? createElement("a", { href: back.href }, back.label) : null, children);`],
  ["dashboard-shell", `import { createElement } from ${JSON.stringify(import.meta.resolve("react"))};
    export const WorkspaceScopeClear = () => createElement("i", { "data-cleared": true });
    export const WorkspaceScope = ({ children }) => children;`],
  ["api-auth", "export const getRequestAuth = async () => globalThis.__pageRenderAuth;"],
]);

function sourceUrl(specifier, parent) {
  const base = specifier.startsWith("@/") ? new URL(specifier.slice(2), WEB_SRC) : new URL(specifier, parent);
  for (const extension of ["", ".ts", ".tsx", "/index.ts"]) {
    const url = new URL(base.href + extension);
    if (/\.tsx?$/.test(url.pathname) && existsSync(fileURLToPath(url))) return url.href;
  }
  return null;
}

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    const stub = specifier === "@/lib/api/auth" || (specifier === "./auth.ts" && context.parentURL?.includes("/lib/api/"))
      ? "api-auth"
      : specifier.startsWith("next/") ? specifier : specifier.split("/").at(-1);
    if (stubs.has(stub)) return { url: `test-stub:${stub}`, shortCircuit: true };
    if (context.parentURL?.startsWith(WEB_SRC.href) && /^(?:@\/|\.)/.test(specifier)) {
      const url = sourceUrl(specifier, context.parentURL);
      if (url) return { url, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("test-stub:")) {
      return { format: "module", source: stubs.get(url.slice("test-stub:".length)), shortCircuit: true };
    }
    if (url.startsWith(WEB_SRC.href) && /\.tsx?$/.test(url)) {
      const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        fileName: fileURLToPath(url),
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.ReactJSX },
      });
      return { format: "module", source: outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

export function signInForPageRender(user) {
  process.env.NEXT_PUBLIC_API_URL = "https://api.example.test";
  globalThis.__pageRenderAuth = { user, accessToken: "verified-token" };
}

export async function renderDashboardFile(file, name, props) {
  const Screen = (await import(new URL(file, DASHBOARD).href))[name];
  const stream = await renderToReadableStream(await Screen(props), { progressiveChunkSize: Number.POSITIVE_INFINITY });
  await stream.allReady;
  return new Response(stream).text();
}
