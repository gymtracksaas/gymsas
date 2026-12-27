"use client";

import type { ReactNode } from "react";

import { SessionExpiryGuard, type SessionExpiryCopy } from "@/components/session-expiry-guard";

const ENGLISH_COPY: SessionExpiryCopy = {
  language: "en",
  idleTitle: "Are you still there?",
  idleDetail: (time) => `Without an answer, your session will close at ${time}.`,
  absoluteTitle: "Your session ends soon",
  absoluteDetail: (time) => `It will close at ${time}, after 8 hours. Save your work, then sign in again.`,
  stay: "Stay signed in",
  staying: "Extending…",
  understood: "Got it",
  logout: "Log out",
  failed: "The session could not be extended. Check your connection, then try again.",
  endedTitle: "Your session has ended",
  endedDetail: "Sign in again to continue.",
  signIn: "Sign in again",
  unavailableTitle: "Your session could not be checked",
  unavailableDetail: "Check your connection, then try again. Your page stays hidden until then.",
  retry: "Try again",
  retrying: "Checking…",
};

export function AdminSessionGuard({ children }: { children: ReactNode }) {
  return <SessionExpiryGuard copy={ENGLISH_COPY} reloadOnSessionChange>{children}</SessionExpiryGuard>;
}
