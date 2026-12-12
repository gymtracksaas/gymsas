import { redirect } from "next/navigation";

import type { CustomerApiRequester, CustomerApiResult, CustomerFailure } from "@/lib/api/customer-api";
import { getMeContext, type MeContextOrganization } from "@/lib/api/me-context";

type ContextReader = Pick<CustomerApiRequester, "getContext">;
type SelectionFailure = { failure: CustomerFailure };

async function readOrganizations(request?: ContextReader): Promise<MeContextOrganization[] | undefined> {
  const result = await (request ? request.getContext() : getMeContext());
  if (result.ok) return result.context.organizations;
  if (result.reason === "unauthenticated") redirect("/login");
  if (result.reason === "forbidden") redirect("/no-access");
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

export async function selectedOwnerOrganization(
  organization: string | string[] | undefined,
  path: string,
  request: ContextReader,
): Promise<{ organizationId: string; organization: MeContextOrganization } | SelectionFailure> {
  const organizations = await readOrganizations(request);
  if (!organizations) return { failure: "unavailable" };
  if (!organizations.length) redirect("/no-access");
  if (typeof organization !== "string") redirectToSelection(path, organizations);
  const selected = findOrganization(organizations, organization);
  if (selected?.role !== "owner") return { failure: "forbidden" };
  return { organizationId: selected.id, organization: selected };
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
    if (result.failure === "unauthenticated") redirect("/login");
    return { failure: result.failure };
  }
  if (result.organization.role !== "owner") return { failure: "forbidden" };
  return { organizationId: result.organization.id, organization: result.organization, result };
}
