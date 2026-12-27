import type { MeContextOrganization } from "@/lib/api/me-context";
import { canEditMemberSite } from "../../members/contracts.ts";
import type { MessageScope } from "./message-scope";

export function messageScope(organization: MeContextOrganization): MessageScope {
  return {
    organizationId: organization.id,
    organizationName: organization.name,
    editableSiteIds: organization.sites
      .filter((site) => canEditMemberSite(organization, site.id))
      .map((site) => site.id.toLowerCase()),
  };
}
