import { existsSync } from "node:fs";
import { resolve } from "node:path";

// Native env parsing does not execute shell code. Process variables take precedence.
const localFile = resolve(".env.qa");
if (existsSync(localFile)) {
  try { process.loadEnvFile(localFile); }
  catch { throw new Error("Invalid QA configuration: .env.qa"); }
}

function origin(name: string, fallback: string): string {
  let url: URL;
  try { url = new URL(process.env[name] || fallback); }
  catch { throw new Error(`Invalid QA origin: ${name}`); }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(`Invalid QA origin: ${name}`);
  }
  return url.origin;
}

function timeout(): number {
  const value = Number(process.env.E2E_TIMEOUT_MS || "30000");
  if (!Number.isInteger(value) || value < 5000 || value > 120000) {
    throw new Error("E2E_TIMEOUT_MS must be an integer from 5000 to 120000");
  }
  return value;
}

export const environment = {
  name: process.env.E2E_ENVIRONMENT || "local",
  web: origin("E2E_WEB_BASE_URL", "http://127.0.0.1:3100"),
  api: origin("E2E_API_BASE_URL", "http://127.0.0.1:3101"),
  supabase: process.env.E2E_SUPABASE_URL || "",
  timeout: timeout(),
};

export const roles = [
  "OWNER",
  "MANAGER",
  "ADMIN",
  "PROVISIONING_OWNER",
  "SUSPENDED_OWNER",
] as const;
export type QaRole = (typeof roles)[number];

export function missingAccountConfiguration(): string[] {
  const missing: string[] = [];
  for (const name of [
    "E2E_SUPABASE_URL",
    "E2E_SUPABASE_PUBLISHABLE_KEY",
    "E2E_FOREIGN_ORGANIZATION_ID",
  ]) {
    if (!process.env[name]) missing.push(name);
  }
  for (const role of roles) {
    for (const field of role === "ADMIN"
      ? ["EMAIL", "PASSWORD"]
      : ["EMAIL", "PASSWORD", "ORGANIZATION_ID"]) {
      const name = `E2E_${role}_${field}`;
      if (!process.env[name]) missing.push(name);
    }
  }
  if (process.env.E2E_ALLOW_FIXTURE_AUTH !== "1")
    missing.push("E2E_ALLOW_FIXTURE_AUTH=1");
  if (environment.name !== "qa")
    missing.push("E2E_ENVIRONMENT=qa (dedicated fixtures only)");
  return missing;
}

export function assertSafeTarget(): void {
  if (!["local", "isolated", "qa"].includes(environment.name)) {
    throw new Error(
      "QA requires an explicitly identified local, isolated or dedicated qa environment",
    );
  }
  for (const target of [environment.web, environment.api]) {
    const hostname = new URL(target).hostname;
    if (
      environment.name !== "qa" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(hostname)
    ) {
      throw new Error("Non-QA runs require loopback web and API origins");
    }
  }
}

export function assertManagedOrigins(): void {
  for (const target of [environment.web, environment.api]) {
    const url = new URL(target);
    const port = Number(url.port);
    if (
      url.protocol !== "http:" || url.hostname !== "127.0.0.1" ||
      !Number.isInteger(port) || port < 1 || port > 65535
    ) {
      throw new Error(
        "Managed QA origins require HTTP, IPv4 loopback and explicit non-default ports: E2E_WEB_BASE_URL / E2E_API_BASE_URL",
      );
    }
  }
  if (new URL(environment.web).port === new URL(environment.api).port) {
    throw new Error("Managed QA origins require distinct web and API ports");
  }
}

export function assertAccountSafety(): void {
  let provider: URL;
  try { provider = new URL(environment.supabase); }
  catch { throw new Error("Invalid QA origin: E2E_SUPABASE_URL"); }
  if (
    provider.protocol !== "https:" ||
    provider.username ||
    provider.password ||
    provider.pathname !== "/" ||
    provider.search ||
    provider.hash
  ) {
    throw new Error(
      "BLOCKED: dedicated Auth provider must be a credential-free HTTPS origin",
    );
  }
  const key = process.env.E2E_SUPABASE_PUBLISHABLE_KEY!;
  if (!key.startsWith("sb_publishable_")) {
    let role: unknown;
    try {
      role = JSON.parse(
        Buffer.from(key.split(".")[1], "base64url").toString(),
      ).role;
    } catch {
      throw new Error(
        "BLOCKED: expected a public Supabase publishable/anon key",
      );
    }
    if (role !== "anon")
      throw new Error(
        "BLOCKED: privileged Auth keys are forbidden in QA fixtures",
      );
  }
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  for (const role of roles.filter((entry) => entry !== "ADMIN")) {
    if (!uuid.test(process.env[`E2E_${role}_ORGANIZATION_ID`]!)) {
      throw new Error("BLOCKED: fixture organization identifier is invalid");
    }
  }
  if (
    !uuid.test(process.env.E2E_FOREIGN_ORGANIZATION_ID!) ||
    process.env.E2E_FOREIGN_ORGANIZATION_ID ===
      process.env.E2E_OWNER_ORGANIZATION_ID
  ) {
    throw new Error("BLOCKED: a distinct foreign QA organization is required");
  }
}
