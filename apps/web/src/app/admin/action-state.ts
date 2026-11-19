import type { CreatedOwnerInvitation } from "@/lib/api/admin";

/**
 * The only field of a just-issued Owner invitation that is sensitive is the
 * raw token. It exists solely long enough to build and copy the one-time
 * manual link, is never persisted, never logged and never placed in a URL
 * query. Everything else here is safe to render.
 */
export interface IssuedOwnerInvitation {
  readonly targetEmail: CreatedOwnerInvitation["targetEmail"];
  readonly expiresAt: CreatedOwnerInvitation["expiresAt"];
  readonly token: CreatedOwnerInvitation["token"];
}

export interface AdminActionState {
  readonly error: string | null;
  readonly issuedInvitation: IssuedOwnerInvitation | null;
}

export const initialAdminActionState: AdminActionState = {
  error: null,
  issuedInvitation: null,
};
