"use client";

import type { PostHog } from "posthog-js";
import { telemetryConfig } from "./config.ts";
import { parseProductEvent, type ProductEvent } from "./policy.ts";
import { SESSION_REVISION_COOKIE } from "../auth/session-revision.ts";

export const CONSENT_KEY = "gymtrack.analytics-permission.v1";
const SDK_CONSENT_KEY = "gymtrack.analytics-sdk-permission.v1";
const AUTH_STORAGE_KEY = /^sb-.+-auth-token$/;
const CHANGE_EVENT = "gymtrack:analytics-permission";
let client: PostHog | null = null;
let loading: Promise<void> | null = null;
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

function currentSessionRevision(): string | null {
  return document.cookie.split(";").map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(`${SESSION_REVISION_COOKIE}=`))
    ?.slice(SESSION_REVISION_COOKIE.length + 1) ?? null;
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
  const previous = client;
  client = null;
  try {
    previous?.opt_out_capturing();
    void previous?.shutdown().catch(() => {});
  } catch {}
}

export function stopAnalytics() {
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

async function start() {
  if (!allowed()) return;
  if (!client) {
    loading ??= import("posthog-js/no-external").then(({ PostHog }) => {
      if (!allowed()) return;
      const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
      if (!key) return;
      const instance = new PostHog();
      instance.init(key, {
        defaults: "2026-05-30",
        api_host: "https://eu.i.posthog.com",
        persistence: "memory",
        disable_persistence: true,
        consent_persistence_name: SDK_CONSENT_KEY,
        save_referrer: false,
        save_campaign_params: false,
        person_profiles: "never",
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: false,
        capture_dead_clicks: false,
        rageclick: false,
        capture_exceptions: false,
        capture_heatmaps: false,
        capture_performance: false,
        disable_session_recording: true,
        disable_surveys: true,
        disable_external_dependency_loading: true,
        advanced_disable_flags: true,
        advanced_disable_feature_flags: true,
        advanced_disable_toolbar_metrics: true,
        opt_out_capturing_by_default: true,
        opt_out_useragent_filter: process.env.NODE_ENV === "test",
        request_batching: false,
        disable_beacon: true,
        ip: false,
        before_send: (event) => {
          if (!allowed() || !anonymousId) return null;
          const parsed = parseProductEvent(event.event, event.properties);
          if (!parsed) return null;
          const { event: name, ...properties } = parsed;
          const config = telemetryConfig();
          return {
            uuid: event.uuid,
            event: name,
            properties: {
              ...properties,
              token: key,
              distinct_id: anonymousId,
              $process_person_profile: false,
              $geoip_disable: true,
              schema_version: 1,
              environment: config.environment,
              release: config.release,
            },
          };
        },
      });
      client = instance;
    }).finally(() => { loading = null; });
    await loading;
  }
  if (allowed() && client && !anonymousId) {
    const controller = new AbortController();
    transportController = controller;
    const epoch = generation;
    const fetchOptions = {
      cache: "no-store" as const,
      get signal() {
        if (!allowed() || epoch !== generation) controller.abort();
        return controller.signal;
      },
      referrerPolicy: "no-referrer" as const,
      keepalive: false,
    };
    client.set_config({ fetch_options: fetchOptions });
    anonymousId = crypto.randomUUID();
    client.opt_in_capturing({ captureEventName: false });
  }
}

export function analyticsEpoch(): number {
  allowed();
  return generation;
}

export function captureProductEvent(event: ProductEvent, epoch: number = generation) {
  if (epoch !== generation) return;
  void start().then(() => {
    if (!allowed() || epoch !== generation || !client) return;
    const { event: name, ...properties } = event;
    client.capture(name, properties);
  }).catch(() => {});
}

export function captureScreen(event: Extract<ProductEvent, { event: "screen_viewed" }>, visit: string) {
  if (lastView === visit || !allowed()) return;
  lastView = visit;
  captureProductEvent(event);
}
