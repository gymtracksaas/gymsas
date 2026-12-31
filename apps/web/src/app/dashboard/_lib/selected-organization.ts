import { redirect } from "next/navigation";

import type { CustomerApiRequester, CustomerApiResult, CustomerFailure } from "@/lib/api/customer-api";
import { getMeContext, type MeContext, type MeContextOrganization, type SelectedWorkspace } from "@/lib/api/me-context";
import { SESSION_INVALIDATED_REAUTH_PATH } from "@/lib/api/workspace-bootstrap";

type ContextReader = Pick<CustomerApiRequester, "getContext">;
type SelectionFailure = {
  failure: CustomerFailure;
  organization?: MeContextOrganization;
  workspace?: Pick<SelectedWorkspace, "organizationCount" | "user" | "announcementSummary" | "accessFingerprint">;
};

export function redirectUnauthenticated(code?: string): never {
  redirect(code === "SESSION_INVALIDATED" ? SESSION_INVALIDATED_REAUTH_PATH : "/login");
}

async function readContext(request?: ContextReader): Promise<MeContext | undefined> {
  const result = await (request ? request.getContext() : getMeContext());
  if (result.ok) return result.context;
  if (result.reason === "unauthenticated") redirectUnauthenticated(result.code);
  if (result.reason === "forbidden") redirect("/no-access");
}

async function readOrganizations(request?: ContextReader): Promise<MeContextOrganization[] | undefined> {
  return (await readContext(request))?.organizations;
}

function redirectToSelection(path: string, organizations: MeContextOrganization[]): never {
  const [organization] = organizations;
  if (!organization) redirect("/no-access");
  if (organizations.length > 1) redirect("/select-organization");
  redirect(`${path}?organization=${encodeURIComponent(organization.id)}`);
}

function findOrganization(organizations: MeContextOrganization[], organizationId: string) {
  const normalizedId = organizationId.toLowerCase();
  return organizations.find((organization) => organization.id.toLowerCase() === normalizedId);
}

export async function selectedOrganization(
  organization: string | string[] | undefined,
  path: string,
  request?: ContextReader,
): Promise<{ organizationId: string | string[] } | SelectionFailure> {
  if (organization !== undefined) return { organizationId: organization };
  const organizations = await readOrganizations(request);
  if (!organizations) return { failure: "unavailable" };
  redirectToSelection(path, organizations);
}

export async function resolveSelectedOrganization(
  organizationId: string,
  request?: ContextReader,
): Promise<{ organization: MeContextOrganization } | SelectionFailure> {
  const organizations = await readOrganizations(request);
  if (!organizations) return { failure: "unavailable" };
  const organization = findOrganization(organizations, organizationId);
  return organization ? { organization } : { failure: "forbidden" };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function selectedOwnerRead<T>(
  organization: string | string[] | undefined,
  path: string,
  request: ContextReader,
  read: (organizationId: string) => Promise<CustomerApiResult<T>>,
): Promise<{
  organizationId: string;
  organization: MeContextOrganization;
  result: Extract<CustomerApiResult<T>, { ok: true }>;
} | SelectionFailure> {
  if (typeof organization !== "string") {
    const organizations = await readOrganizations(request);
    if (!organizations) return { failure: "unavailable" };
    redirectToSelection(path, organizations);
  }
  if (!UUID_PATTERN.test(organization)) return { failure: "forbidden" };
  const result = await read(organization.toLowerCase());
  if (!result.ok) {
    if (result.failure === "unauthenticated") redirectUnauthenticated(result.code);
    return {
      failure: result.failure,
      ...(result.organization ? { organization: result.organization } : {}),
      ...(result.workspace ? { workspace: result.workspace } : {}),
    };
  }
  if (result.organization.role !== "owner") {
    return {
      failure: "forbidden",
      organization: result.organization,
      ...(result.workspace ? { workspace: result.workspace } : {}),
    };
  }
  return { organizationId: result.organization.id, organization: result.organization, result };
}

export async function selectedOwnerContext(
  organization: string | string[] | undefined,
  path: string,
  request: ContextReader,
): Promise<{
  organizationId: string;
  organization: MeContextOrganization;
  workspace: { user: MeContext["user"]; organizationCount: number };
} | SelectionFailure> {
  const context = await readContext(request);
  if (!context) return { failure: "unavailable" };
  if (typeof organization !== "string") redirectToSelection(path, context.organizations);
  if (!UUID_PATTERN.test(organization)) return { failure: "forbidden" };
  const found = findOrganization(context.organizations, organization);
  if (!found) return { failure: "forbidden" };
  if (found.role !== "owner") {
    return {
      failure: "forbidden",
      organization: found,
      workspace: { user: context.user, organizationCount: context.organizations.length },
    };
  }
  return {
    organizationId: found.id,
    organization: found,
    workspace: { user: context.user, organizationCount: context.organizations.length },
  };
}
