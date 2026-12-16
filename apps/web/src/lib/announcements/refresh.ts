"use client";

const ANNOUNCEMENTS_CHANGE_EVENT = "gymtrack:announcements-changed";

export function subscribeAnnouncementChanges(listener: () => void) {
  window.addEventListener(ANNOUNCEMENTS_CHANGE_EVENT, listener);
  return () => window.removeEventListener(ANNOUNCEMENTS_CHANGE_EVENT, listener);
}

export function notifyAnnouncementChange() {
  window.dispatchEvent(new Event(ANNOUNCEMENTS_CHANGE_EVENT));
}
