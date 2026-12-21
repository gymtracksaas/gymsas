"use client";

const ANNOUNCEMENTS_CHANGE_EVENT = "gymtrack:announcements-changed";
const HINT_CHANNEL = "gymtrack-announcement-hints";
const HINT_TYPE = "announcements.changed";
const HINT_COALESCE_MS = 250;
const HINT_MIN_INTERVAL_MS = 3_000;

let senderId: string | undefined;

function sender() {
  return senderId ??= Math.random().toString(36).slice(2);
}

function hintOrganization(data: unknown) {
  if (!data || typeof data !== "object") return null;
  const hint = data as Record<string, unknown>;
  if (hint.type !== HINT_TYPE || typeof hint.organizationId !== "string" || typeof hint.sender !== "string") return null;
  return hint.sender === sender() ? null : hint.organizationId.toLowerCase();
}

function observeHints(organizationId: string, invalidate: () => void) {
  if (typeof BroadcastChannel === "undefined") return () => {};
  let channel: BroadcastChannel;
  try {
    channel = new BroadcastChannel(HINT_CHANNEL);
  } catch {
    return () => {};
  }
  const expected = organizationId.toLowerCase();
  let pending: number | undefined;
  let lastNotifiedAt = -HINT_MIN_INTERVAL_MS;
  channel.onmessage = ({ data }) => {
    if (pending !== undefined || hintOrganization(data) !== expected) return;
    const delay = Math.max(HINT_COALESCE_MS, lastNotifiedAt + HINT_MIN_INTERVAL_MS - Date.now());
    pending = window.setTimeout(() => {
      pending = undefined;
      lastNotifiedAt = Date.now();
      invalidate();
    }, delay);
  };
  return () => {
    window.clearTimeout(pending);
    channel.close();
  };
}

export function subscribeAnnouncementChanges(organizationId: string, listener: () => void) {
  window.addEventListener(ANNOUNCEMENTS_CHANGE_EVENT, listener);
  const stopHints = observeHints(organizationId, listener);
  return () => {
    window.removeEventListener(ANNOUNCEMENTS_CHANGE_EVENT, listener);
    stopHints();
  };
}

export function notifyAnnouncementChange(organizationId: string) {
  window.dispatchEvent(new Event(ANNOUNCEMENTS_CHANGE_EVENT));
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const channel = new BroadcastChannel(HINT_CHANNEL);
    channel.postMessage({ type: HINT_TYPE, organizationId, sender: sender() });
    channel.close();
  } catch {
  }
}
