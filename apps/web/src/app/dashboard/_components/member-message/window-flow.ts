import type { MessageCheckOutcome } from "./check.ts";
import { whatsappHref } from "./link.ts";

export const CHECK_TIMEOUT_MS = 15_000;

export interface MessageWindow {
  opener: unknown;
  readonly closed: boolean;
  close: () => void;
  location: { replace: (url: string) => void };
}

export type OpenResult =
  | { kind: "ignored" }
  | { kind: "opened" }
  | { kind: "closed" }
  | { kind: "blocked"; href: string }
  | { kind: "refused"; outcome: Exclude<MessageCheckOutcome, { result: "ready" }> };

interface OpenRequest {
  message: string;
  openWindow: () => MessageWindow | null;
  check: (signal: AbortSignal) => Promise<MessageCheckOutcome>;
  isCurrent: () => boolean;
}

export function createWhatsappOpener() {
  let running: { controller: AbortController; target: MessageWindow | null } | null = null;

  function cancel() {
    const attempt = running;
    running = null;
    attempt?.controller.abort();
    attempt?.target?.close();
  }

  async function open({ message, openWindow, check, isCurrent }: OpenRequest): Promise<OpenResult> {
    if (running) return { kind: "ignored" };
    let target: MessageWindow | null = null;
    try {
      target = openWindow();
    } catch {
      target = null;
    }
    if (target?.closed) target = null;
    if (target) target.opener = null;
    const attempt = { controller: new AbortController(), target };
    running = attempt;

    const timer = setTimeout(() => attempt.controller.abort(), CHECK_TIMEOUT_MS);
    let outcome: MessageCheckOutcome;
    try {
      outcome = await check(attempt.controller.signal);
    } catch {
      outcome = { result: "unavailable" };
    } finally {
      clearTimeout(timer);
    }
    if (running !== attempt) return { kind: "ignored" };
    running = null;
    if (!isCurrent()) {
      target?.close();
      return { kind: "ignored" };
    }
    if (outcome.result !== "ready") {
      target?.close();
      return { kind: "refused", outcome };
    }
    const href = whatsappHref(outcome.phone, message);
    if (!href) {
      target?.close();
      return { kind: "refused", outcome: { result: "phone-changed", phone: outcome.phone } };
    }
    if (!target) return { kind: "blocked", href };
    if (target.closed) return { kind: "closed" };
    target.location.replace(href);
    return { kind: "opened" };
  }

  return { open, cancel };
}

const POPUP_WIDTH = 1000;
const POPUP_HEIGHT = 760;

export function popupFeatures(view: { left: number; top: number; width: number; height: number }): string {
  const width = Math.min(POPUP_WIDTH, view.width);
  const height = Math.min(POPUP_HEIGHT, view.height);
  const left = Math.round(view.left + (view.width - width) / 2);
  const top = Math.round(view.top + (view.height - height) / 2);
  return `popup=yes,width=${width},height=${height},left=${left},top=${top}`;
}

export function openEmptyWindow(): Window | null {
  if (window.matchMedia("(hover: none) and (pointer: coarse)").matches) return window.open("about:blank", "_blank");
  return window.open("about:blank", "_blank", popupFeatures({
    left: window.screenX,
    top: window.screenY,
    width: window.outerWidth,
    height: window.outerHeight,
  }));
}
