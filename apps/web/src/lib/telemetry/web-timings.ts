import { channel } from "node:diagnostics_channel";
import { ServerResponse } from "node:http";

let subscribed = false;

export function subscribeWebTimings() {
  if (subscribed) return;
  channel("http.server.request.start").subscribe((message) => {
    if (!message || typeof message !== "object" || !("response" in message)) return;
    const { response } = message;
    if (!(response instanceof ServerResponse)) return;
    const timestamp = Date.now();
    const start = performance.now();
    response.once("finish", () => {
      try {
        const requestId = response.getHeader("x-gymtrack-web-id");
        if (typeof requestId !== "string" || !/^[a-f0-9-]{36}$/.test(requestId)) return;
        process.stdout.write(JSON.stringify({
          event: "gymtrack.web.response", requestId, timestamp, status: response.statusCode,
          durationMs: performance.now() - start,
        }) + "\n");
      } catch {}
    });
  });
  channel("gymtrack.web.api").subscribe((message) => {
    try {
      if (!message || typeof message !== "object") return;
      const { requestId, traceId, spanId, caller, timestamp, status, durationMs, phase, outcome } = message as Record<string, unknown>;
      if (phase !== "headers" && phase !== "body" && phase !== "stream" && phase !== "render") return;
      if (typeof traceId !== "string" || !/^[a-f0-9]{32}$/.test(traceId) ||
          (phase !== "render" && (typeof spanId !== "string" || !/^[a-f0-9]{16}$/.test(spanId))) ||
          typeof caller !== "string" || !/^web\.(context|dashboard|members|memberships|plans|deadlines|payments|staff|roles|sites|admin|action)$/.test(caller) ||
          !Number.isFinite(timestamp) || !Number.isFinite(durationMs)) return;
      process.stdout.write(JSON.stringify({
        event: phase === "render" ? "gymtrack.web.render" : `gymtrack.web.api.${phase}`,
        requestId: typeof requestId === "string" && /^[0-9a-f-]{36}$/.test(requestId) ? requestId : undefined,
        traceId, spanId: phase === "render" ? undefined : spanId, caller, timestamp, durationMs,
        outcome: outcome === "ok" || outcome === "failed" || outcome === "cancelled" ? outcome : undefined,
        status: Number.isInteger(status) ? status : undefined,
      }) + "\n");
    } catch {
      return;
    }
  });
  channel("gymtrack.web.dashboard").subscribe((message) => {
    try {
      if (!message || typeof message !== "object") return;
      const { requestId, section, outcome, durationMs } = message as Record<string, unknown>;
      if ((section !== "upcoming" && section !== "expired" && section !== "summary") ||
          (outcome !== "ok" && outcome !== "degraded" && outcome !== "invalid" && outcome !== "missing") ||
          typeof durationMs !== "number" || !Number.isFinite(durationMs)) return;
      process.stdout.write(JSON.stringify({
        event: "gymtrack.web.dashboard.section",
        requestId: typeof requestId === "string" && /^[0-9a-f-]{36}$/.test(requestId) ? requestId : undefined,
        section, outcome, durationMs,
      }) + "\n");
    } catch {
      return;
    }
  });
  channel("gymtrack.web.auth").subscribe((message) => {
    try {
      if (!message || typeof message !== "object") return;
      const { issuer, shared, outcome, durationMs, pid } = message as Record<string, unknown>;
      if (typeof issuer !== "string" || !/^https?:\/\/[^/?#@\s]+$/.test(issuer) || typeof shared !== "boolean" ||
          (outcome !== "ok" && outcome !== "failed") || typeof durationMs !== "number" || !Number.isFinite(durationMs) ||
          !Number.isInteger(pid)) return;
      process.stdout.write(JSON.stringify({ event: "gymtrack.web.auth.jwks", issuer, shared, outcome, durationMs, pid }) + "\n");
    } catch {
      return;
    }
  });
  subscribed = true;
}
