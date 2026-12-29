import * as Sentry from "@sentry/nextjs";
import { serverSentryOptions } from "../src/lib/telemetry/sentry-options.ts";

const [secret, appId] = process.argv.slice(2);
const envelopes = [];
Sentry.init({
  ...serverSentryOptions(),
  transport: () => ({
    send: async (envelope) => { envelopes.push(envelope); return { statusCode: 200 }; },
    flush: async () => true,
  }),
});
const error = new TypeError(`${secret} ${appId}`);
error.stack = `TypeError: ${secret}\n    at render (/home/${secret}/.next/server/chunks/${appId}.js:12:8)`;
Sentry.withScope((scope) => {
  scope.setUser({ id: appId, email: secret, ip_address: "203.0.113.7" });
  scope.setContext("member", { name: secret, phone: "+212612345678" });
  scope.setTag("organization", appId);
  scope.setExtra("pin", "PIN-4321");
  scope.addBreadcrumb({ message: secret });
  Sentry.captureRequestError(
    error,
    { path: `/dashboard/members/${appId}?q=${secret}#token=${secret}`, method: "GET", headers: { cookie: `sb-auth=${secret}`, authorization: `Bearer eyJ.${secret}.sig` } },
    { routerKind: "App Router", routePath: "/dashboard/members/[memberId]", routeType: "render" },
  );
});
Sentry.startSpan({ name: `/dashboard/members/${appId}`, op: "http.server" }, () => {});
await Sentry.flush(2000);
process.stdout.write(JSON.stringify({ envelopes, traceProvider: Sentry.getClient()?.traceProvider !== undefined, tracing: Object.entries(Sentry.getClient()?.getOptions() ?? {}).filter(([key, value]) => key.startsWith("traces") && value !== undefined) }));
