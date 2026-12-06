import {
  contractObject,
  contractText,
  contractTimestamp,
  contractArray,
  type AdminRequestDependencies,
  requestAdminApi,
} from "./admin-client.ts";

export interface OwnerInvitation {
  readonly id: string;
  readonly targetEmail: string;
  readonly targetRole: string;
  readonly expiresAt: string;
  readonly createdAt: string;
}

function normalizeOwnerInvitation(value: unknown): OwnerInvitation {
  const context = "owner invitation";
  const record = contractObject(value, context);
  return {
    id: contractText(record, "id", context),
    targetEmail: contractText(record, "targetEmail", context),
    targetRole: contractText(record, "targetRole", context),
    expiresAt: contractTimestamp(record, "expiresAt", context),
    createdAt: contractTimestamp(record, "createdAt", context),
  };
}

export function normalizeOwnerInvitations(value: unknown): OwnerInvitation[] {
  return contractArray(value, "owner invitations").map((item) =>
    normalizeOwnerInvitation(item),
  );
}

export async function revokeOwnerInvitation(
  invitationId: string,
  deps: AdminRequestDependencies = {},
): Promise<void> {
  await requestAdminApi<unknown>(
    `/v1/admin/owner-invitations/${encodeURIComponent(invitationId)}/revoke`,
    { ...deps, method: "POST" },
  );
}
