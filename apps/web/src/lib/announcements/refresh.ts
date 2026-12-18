"use client";

const ANNOUNCEMENTS_CHANGE_EVENT = "gymtrack:announcements-changed";
const HINT_CHANNEL = "gymtrack-announcement-hints";
const HINT_TYPE = "announcements.changed";
const HINT_COALESCE_MS = 250;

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
  channel.onmessage = ({ data }) => {
    if (pending !== undefined || hintOrganization(data) !== expected) return;
    pending = window.setTimeout(() => {
      pending = undefined;
      invalidate();
    }, HINT_COALESCE_MS);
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
