import type { Page, Request, TestInfo } from "@playwright/test";
import { LOCAL_WEB_URL } from "./local-harness.ts";

const network = {
  offline: false,
  latency: 80,
  downloadThroughput: 10_000_000 / 8,
  uploadThroughput: 2_000_000 / 8,
};

export async function profilePage(
  page: Page,
  use: (page: Page) => Promise<void>,
  info: TestInfo,
  label: "primary" | "secondary",
) {
  const session = await page.context().newCDPSession(page);
  await session.send("Network.enable");
  await session.send("Network.emulateNetworkConditions", network);
  const events: Record<string, unknown>[] = [];
  const pending = new Set<Promise<void>>();
  const inFlight = new Set<Request>();
  let wake: (() => void) | undefined;
  let dropped = 0;
  let failed = 0;
  const emit = (event: Record<string, unknown>) => {
    if (events.length < 5000) events.push(event);
    else dropped++;
  };
  const metrics = new Set(["ttfb", "fcp", "lcp", "clickToPaint", "receipt", "firstWidget", "allWidgets",
    "modalVisible", "modalContent", "submitFeedback", "submitComplete", "navigation", "reload", "filter", "retry", "refresh", "submit"]);
  await page.exposeBinding("reportJourneyTiming", ({ frame }, name: unknown, at: unknown, ms: unknown) => {
    if (frame === page.mainFrame() && typeof name === "string" && metrics.has(name) &&
        typeof at === "number" && Number.isFinite(at) && typeof ms === "number" && Number.isFinite(ms)) {
      emit({ name, at, ms });
    }
  });
  await page.addInitScript((origin) => {
    if (location.origin !== origin || window.top !== window) return;
    const report = (window as Window & {
      reportJourneyTiming?: (name: string, at: number, ms: number) => Promise<void>;
    }).reportJourneyTiming;
    if (!report) return;
    let navigation = 0;
    let click = 0;
    let dialog: Element | null = null;
    let openedAt = 0;
    let contentReady = false;
    let first = false;
    let complete = false;
    let submission: { form: HTMLFormElement; start: number; feedback: boolean } | undefined;
    const mark = (name: string, start: number) => {
      void report(name, performance.timeOrigin + start, performance.now() - start);
    };
    document.addEventListener("click", (event) => {
      if (!(event.target instanceof Element)) return;
      click = performance.now();
      const link = event.target.closest("a");
      const button = event.target.closest("button");
      if (link) {
        navigation = click;
        mark("navigation", click);
      } else if (button && /retry|try again|réessayer/i.test(button.textContent ?? "")) mark("retry", click);
      else if (button && /refresh|actualiser/i.test(button.textContent ?? "")) mark("refresh", click);
    }, true);
    document.addEventListener("input", (event) => {
      const field = event.target;
      if (field instanceof Element && field.matches('input[type="search"],select,input[name="q"],input[name="query"]')) {
        mark("filter", performance.now());
      }
    }, true);
    document.addEventListener("submit", (event) => {
      if (!(event.target instanceof HTMLFormElement)) return;
      submission = { form: event.target, start: performance.now(), feedback: false };
      mark("submit", submission.start);
      navigation = submission.start;
    }, true);
    const visible = (node: Element | null) => Boolean(node?.getClientRects().length);
    const inspect = () => {
      const widgets = ["cash-overview-heading", "expiring-deadlines-heading", "expired-deadlines-heading"]
        .filter((id) => visible(document.getElementById(id)));
      if (!widgets.length) first = complete = false;
      if (widgets.length && !first) {
        first = true;
        mark("firstWidget", navigation);
      }
      if (widgets.length === 3 && !complete) {
        complete = true;
        mark("allWidgets", navigation);
      }
      const current = document.querySelector('[role="dialog"],dialog[open]');
      if (!current || !visible(current)) {
        dialog = null;
      } else {
        if (current !== dialog) {
          dialog = current;
          openedAt = click;
          contentReady = false;
          mark("modalVisible", openedAt);
        }
        if (!contentReady && visible(current.querySelector("form input:not([type=hidden]),form select,form textarea"))) {
          contentReady = true;
          mark("modalContent", openedAt);
        }
      }
      if (!submission) return;
      const { form, start, feedback } = submission;
      const busy = form.hasAttribute("aria-busy") ? form.matches('[aria-busy="true"]')
        : Boolean(form.querySelector('button[type="submit"]:disabled'));
      if (form.isConnected && busy && !feedback) {
        submission.feedback = true;
        mark("submitFeedback", start);
      } else if (!form.isConnected || (feedback && !busy)) {
        mark("submitComplete", start);
        submission = undefined;
      }
    };
    let scheduled = false;
    new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        inspect();
      });
    }).observe(document, { subtree: true, childList: true, attributes: true,
      attributeFilter: ["aria-busy", "disabled", "hidden", "open", "data-state", "style"] });
    for (const type of ["navigation", "paint", "largest-contentful-paint", "event", "measure"]) {
      if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const at = performance.timeOrigin + entry.startTime;
          if (type === "navigation") {
            const documentTiming = entry as PerformanceNavigationTiming;
            void report("ttfb", at, documentTiming.responseStart);
            if (documentTiming.type === "reload") void report("reload", at, documentTiming.duration);
          }
          if (type === "paint" && entry.name === "first-contentful-paint") void report("fcp", at, entry.startTime);
          if (type === "largest-contentful-paint") void report("lcp", at, entry.startTime);
          if (type === "event" && entry.name === "click") void report("clickToPaint", at, entry.duration);
          if (type === "measure" && entry.name === "gymtrack.registration.receipt") void report("receipt", at, entry.duration);
        }
      }).observe({ type, buffered: true, ...(type === "event" ? { durationThreshold: 16 } : {}) });
    }
  }, LOCAL_WEB_URL);
  const local = (request: Request) => request.url().startsWith(LOCAL_WEB_URL + "/");
  const capture = async (request: Request) => {
    const headers = request.headers();
    const response = await request.response();
    const id = await response?.headerValue("x-gymtrack-web-id");
    const sizes = await request.sizes();
    const timing = request.timing();
    emit({
      name: "request", at: timing.startTime, ms: timing.responseEnd, ttfb: timing.responseStart,
      streamMs: timing.responseEnd - timing.responseStart, redirected: Boolean(request.redirectedFrom()),
      kind: headers["next-action"] ? "action" : headers.rsc ? "rsc" : request.resourceType(),
      prefetch: Boolean(headers["next-router-prefetch"] || headers["next-router-segment-prefetch"] || headers.purpose === "prefetch"),
      status: response?.status(), requestId: id && /^[a-f0-9-]{36}$/.test(id) ? id : undefined,
      responseBytes: sizes.responseHeadersSize + sizes.responseBodySize,
      requestBytes: sizes.requestHeadersSize + sizes.requestBodySize,
    });
  };
  const started = (request: Request) => {
    if (local(request)) inFlight.add(request);
  };
  const finished = (request: Request) => {
    if (!inFlight.delete(request)) return;
    const task = capture(request).catch(() => { dropped++; });
    pending.add(task);
    void task.then(() => {
      pending.delete(task);
      wake?.();
    });
  };
  const failure = (request: Request) => {
    if (inFlight.delete(request)) failed++;
    wake?.();
  };
  page.on("request", started);
  page.on("requestfinished", finished);
  page.on("requestfailed", failure);
  try {
    await use(page);
  } finally {
    page.off("request", started);
    if (inFlight.size || pending.size) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5000);
        wake = () => {
          if (inFlight.size || pending.size) return;
          clearTimeout(timer);
          resolve();
        };
      });
      wake = undefined;
    }
    page.off("requestfinished", finished);
    page.off("requestfailed", failure);
    const incomplete = inFlight.size + pending.size;
    dropped += incomplete;
    await info.attach("performance-" + label, {
      contentType: "application/json",
      body: Buffer.from(JSON.stringify({ network, failed, dropped, incomplete, project: info.project.name,
        testId: info.testId, retry: info.retry, events: events.sort((a, b) => Number(a.at) - Number(b.at)) })),
    });
    if (!page.isClosed()) await session.detach();
  }
}
