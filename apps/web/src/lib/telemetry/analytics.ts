"use client";

import { telemetryConfig } from "./config.ts";
import { parseProductEvent, type ProductEvent } from "./policy.ts";
import { currentSessionRevision } from "../auth/session-revision.ts";

const POSTHOG_CAPTURE_URL = "https://eu.i.posthog.com/i/v0/e/";
const CONSENT_KEY = "gymtrack.analytics-permission.v1";
const SDK_CONSENT_KEY = "gymtrack.analytics-sdk-permission.v1";
const AUTH_STORAGE_KEY = /^sb-.+-auth-token$/;
const CHANGE_EVENT = "gymtrack:analytics-permission";
let scope: string | null = null;
let generation = 0;
let anonymousId: string | null = null;
let lastView: string | null = null;
let transportController: AbortController | null = null;
let knownPermission: string | null = null;
let sessionRevision: string | null = null;

function storedPermission(): string {
  try { return localStorage.getItem(CONSENT_KEY) ?? "denied"; }
  catch { return "denied"; }
}

export function analyticsPermission(): string {
  const value = storedPermission();
  return value === "granted" || /^granted:[a-f0-9-]{36}$/.test(value) ? "granted" : "denied";
}

function syncPermission() {
  const next = storedPermission();
  const previous = knownPermission;
  knownPermission = next;
  if (previous === next) return;
  stopAnalytics();
}

function storedAccount(value: string | null): string | null {
  try {
    const session: unknown = JSON.parse(value ?? "null");
    if (session && typeof session === "object" && "user" in session && session.user &&
      typeof session.user === "object" && "id" in session.user && typeof session.user.id === "string") return session.user.id;
  } catch {}
  return null;
}

export function subscribePermission(listener: () => void) {
  const invalidateScope = () => { setAnalyticsScope(null); listener(); };
  let authChannel: BroadcastChannel | undefined;
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (url && typeof BroadcastChannel !== "undefined") {
      authChannel = new BroadcastChannel(`sb-${new URL(url).hostname.split(".")[0]}-auth-token`);
      authChannel.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (data && typeof data === "object" && "event" in data && (data.event === "SIGNED_IN" || data.event === "SIGNED_OUT")) invalidateScope();
      };
    }
  } catch {}
  const changed = (event: Event) => {
    if (event instanceof StorageEvent) {
      if (event.key === SDK_CONSENT_KEY) return;
      if (event.key === CONSENT_KEY && event.oldValue !== event.newValue) stopAnalytics();
      if (event.key !== CONSENT_KEY) {
        const isClear = event.key === null;
        const account = storedAccount(event.oldValue);
        const isAccountChange = event.key !== null && AUTH_STORAGE_KEY.test(event.key) &&
          (account === null || account !== storedAccount(event.newValue));
        if (!isClear && !isAccountChange) return;
        setAnalyticsScope(null);
        if (isClear) syncPermission();
        listener();
        return;
      }
    }
    syncPermission();
    listener();
  };
  window.addEventListener("storage", changed);
  window.addEventListener(CHANGE_EVENT, changed);
  return () => {
    window.removeEventListener("storage", changed);
    window.removeEventListener(CHANGE_EVENT, changed);
    authChannel?.close();
  };
}

export function setAnalyticsPermission(granted: boolean) {
  try { localStorage.setItem(CONSENT_KEY, granted ? `granted:${crypto.randomUUID()}` : "denied"); }
  catch { knownPermission = "denied"; stopAnalytics(); return; }
  syncPermission();
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function teardownTransport() {
  generation++;
  transportController?.abort();
  transportController = null;
  anonymousId = null;
}

function stopAnalytics() {
  teardownTransport();
  lastView = null;
}

export function suspendAnalytics() {
  teardownTransport();
}

export function setAnalyticsScope(next: string | null, verifiedRevision: string | null = null) {
  syncPermission();
  if (next !== null && verifiedRevision !== currentSessionRevision()) next = null;
  if (scope !== next || sessionRevision !== verifiedRevision) {
    stopAnalytics();
    scope = next;
    sessionRevision = verifiedRevision;
  }
}

function allowed() {
  syncPermission();
  if (scope !== null && sessionRevision !== currentSessionRevision()) setAnalyticsScope(null);
  return scope !== null && document.visibilityState === "visible" && telemetryConfig().analytics && analyticsPermission() === "granted" &&
    !navigator.doNotTrack?.includes("1") && !("globalPrivacyControl" in navigator && navigator.globalPrivacyControl);
}

export function analyticsEpoch(): number {
  allowed();
  return generation;
}

export function captureProductEvent(event: ProductEvent, epoch: number = generation) {
  if (epoch !== generation || !allowed()) return;
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) return;
  const parsed = parseProductEvent(event.event, event);
  if (!parsed) return;
  if (!transportController || transportController.signal.aborted) {
    transportController = new AbortController();
  }
  if (!anonymousId) {
    anonymousId = crypto.randomUUID();
  }
  const config = telemetryConfig();
  const { event: name, ...properties } = parsed;
  void fetch(POSTHOG_CAPTURE_URL, {
    method: "POST",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    keepalive: false,
    signal: transportController.signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: key,
      event: name,
      distinct_id: anonymousId,
      properties: {
        ...properties,
        $process_person_profile: false,
        $geoip_disable: true,
        schema_version: 1,
        environment: config.environment,
        release: config.release,
      },
    }),
  }).catch(() => {});
}

export function captureScreen(event: Extract<ProductEvent, { event: "screen_viewed" }>, visit: string) {
  if (lastView === visit || !allowed()) return;
  lastView = visit;
  captureProductEvent(event);
}
