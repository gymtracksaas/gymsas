import {
  contractObject,
  contractText,
  contractTimestamp,
  contractArray,
  contractFail,
  type AdminRequestDependencies,
  requestAdminApi,
  adminOrganizationPath,
  requiredText,
} from "./admin-client.ts";

export interface OwnerInvitation {
  readonly id: string;
  readonly targetEmail: string;
  readonly targetRole: string;
  readonly expiresAt: string;
  readonly createdAt: string;
}

export interface CreatedOwnerInvitation extends OwnerInvitation {
  readonly token: string;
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

export function normalizeCreatedOwnerInvitation(
  value: unknown,
): CreatedOwnerInvitation {
  const context = "created owner invitation";
  const record = contractObject(value, context);
  const token = contractText(record, "token", context);
  if (!/^[A-Za-z0-9_-]+$/.test(token)) {
    contractFail("created owner invitation has a non-base64url token.");
  }
  return { ...normalizeOwnerInvitation(record), token };
}

export function buildOwnerInvitationBody(email: string): { email: string } {
  return { email: requiredText(email, "Owner email") };
}

export async function issueOwnerInvitation(
  organizationId: string,
  email: string,
  deps: AdminRequestDependencies = {},
): Promise<CreatedOwnerInvitation> {
  return normalizeCreatedOwnerInvitation(
    await requestAdminApi<unknown>(
      `${adminOrganizationPath(organizationId)}/owner-invitations`,
      { ...deps, method: "POST", body: buildOwnerInvitationBody(email) },
    ),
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
