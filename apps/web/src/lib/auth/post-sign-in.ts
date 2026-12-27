import { readPendingInvitationSnapshot } from "../invitations/pending-invitation-browser.ts";
import { AUTH_ENTRY_PATH } from "./auth-flow.ts";
import { recordSessionStart } from "./session-expiry.ts";
import { SESSION_REVISION_COOKIE, publishSessionChange } from "./session-revision.ts";

const MAX_MISSING_SECONDS = 3;

function postSignInDestination(): string {
  return readPendingInvitationSnapshot() === "absent"
    ? "/dashboard?entry=login"
    : AUTH_ENTRY_PATH;
}

export function rotateBrowserSessionRevision(): void {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${SESSION_REVISION_COOKIE}=${crypto.randomUUID()}; Path=/; SameSite=Lax${secure}`;
  publishSessionChange();
}

export function completeBrowserSignIn(options?: { beforeNavigate?: () => void }): void {
  rotateBrowserSessionRevision();
  recordSessionStart();
  options?.beforeNavigate?.();
  window.location.replace(postSignInDestination());
}

export function readJwtIssuedAt(accessToken: unknown): number | null {
  if (typeof accessToken !== "string") return null;
  const parts = accessToken.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padLength = (4 - (normalized.length % 4)) % 4;
    const decoded = atob(normalized + "=".repeat(padLength));
    const payload: unknown = JSON.parse(decoded);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    const iat = (payload as Record<string, unknown>).iat;
    return typeof iat === "number" && Number.isSafeInteger(iat) && iat > 0 ? iat : null;
  } catch {
    return null;
  }
}

export interface PostPasswordChangeAuthClient {
  signInWithPassword(credentials: { email: string; password: string }): Promise<{
    data: { session: { access_token?: string | null } | null };
    error: unknown;
  }>;
  signOutLocal(): Promise<unknown>;
}

export type PostPasswordChangeSignInOutcome =
  | { readonly kind: "signed_in"; readonly attempts: 1 | 2 }
  | { readonly kind: "manual_sign_in"; readonly attempts: 0 | 1 | 2 };

async function dropLocalSession(auth: PostPasswordChangeAuthClient): Promise<void> {
  try {
    await auth.signOutLocal();
  } catch {
    return;
  }
}

export async function signInAfterPasswordChange(params: {
  email: string;
  password: string;
  sessionValidAfter: number | undefined;
  auth: PostPasswordChangeAuthClient;
  waitMs?: (ms: number) => Promise<void>;
}): Promise<PostPasswordChangeSignInOutcome> {
  const { email, password, sessionValidAfter, auth } = params;
  const waitMs =
    params.waitMs ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  if (
    typeof sessionValidAfter !== "number" ||
    !Number.isSafeInteger(sessionValidAfter) ||
    sessionValidAfter <= 0
  ) {
    return { kind: "manual_sign_in", attempts: 0 };
  }

  let attempts: 0 | 1 | 2 = 0;
  for (let retry = 0; retry < 2; retry += 1) {
    attempts = (retry + 1) as 1 | 2;
    let result: Awaited<ReturnType<PostPasswordChangeAuthClient["signInWithPassword"]>>;
    try {
      result = await auth.signInWithPassword({ email, password });
    } catch {
      await dropLocalSession(auth);
      return { kind: "manual_sign_in", attempts };
    }

    if (result.error) {
      await dropLocalSession(auth);
      return { kind: "manual_sign_in", attempts };
    }

    const issuedAt = readJwtIssuedAt(result.data?.session?.access_token);
    if (issuedAt === null) {
      await dropLocalSession(auth);
      return { kind: "manual_sign_in", attempts };
    }

    const missing = sessionValidAfter - issuedAt + 1;
    if (missing <= 0) {
      return { kind: "signed_in", attempts };
    }

    await dropLocalSession(auth);

    if (missing > MAX_MISSING_SECONDS || retry > 0) {
      return { kind: "manual_sign_in", attempts };
    }

    await waitMs(missing * 1000);
  }

  return { kind: "manual_sign_in", attempts };
}
