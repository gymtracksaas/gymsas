import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import ts from "../../../../../scripts/dev/ts-api.mjs";

const require = createRequire(import.meta.url);
const React = require("react");
const { ErrorBoundaryHandler } = require("next/dist/client/components/error-boundary.js");

async function fallback(name) {
  const source = await readFile(new URL(`../../${name}.tsx`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  new Function("require", "exports", compiled)((name) => {
    if (name === "react") return { ...React, useEffect: () => {} };
    if (name === "react/jsx-runtime") return require(name);
    if (name === "@/lib/telemetry/sentry-browser") return { captureBoundaryError: () => assert.fail("telemetry must remain disabled") };
    if (name === "@/lib/telemetry/config") return { telemetryConfig: () => ({ sentry: false }) };
    if (name === "@/components/ui/button") return { Button: "button" };
    throw new Error(`Unexpected fallback dependency: ${name}`);
  }, exports);
  return exports.default;
}

function retryControl(element) {
  if (!React.isValidElement(element)) return undefined;
  if (element.type === "button") return element;
  return React.Children.toArray(element.props.children).map(retryControl).find(Boolean);
}

for (const name of ["app/error", "app/global-error", "components/workspace-error"]) {
  test(`${name} recovery asks the installed Next boundary to refresh server data`, async () => {
    const Component = await fallback(name);
    const boundary = new ErrorBoundaryHandler({ pathname: "/dashboard", children: "failed render" });
    boundary.state.error = { thrownValue: new Error("transient synthetic server failure") };
    let refreshes = 0;
    boundary.context = { refresh: () => { refreshes++; } };
    boundary.setState = (patch) => { boundary.state = { ...boundary.state, ...patch }; };
    const control = retryControl(Component({
      error: boundary.state.error.thrownValue,
      boundary: "dashboard",
      reset: boundary.reset,
      retry: boundary.retry,
    }));
    assert.ok(control, "the error fallback offers a recovery control");
    control.props.onClick();
    assert.equal(refreshes, 1, "recovery must request fresh server data rather than only clear local error state");
    assert.equal(boundary.state.error, null);
  });
}
