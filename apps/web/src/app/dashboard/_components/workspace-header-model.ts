import type { MeContextOrganization } from "@/lib/api/me-context";
import { formatCount } from "@/lib/ui/presentation";

export type WorkspaceHeaderState = "checking" | "verified" | "cleared";

export function workspaceSiteSummary(
  organization: Pick<MeContextOrganization, "sites" | "status" | "role">,
): string | null {
  const { role, sites, status } = organization;
  if (status === "provisioning" || (status === "suspended" && role !== "owner")) return null;
  if (sites.length === 0) return null;
  return sites.length === 1 ? sites[0].name : formatCount(sites.length, "site");
}

export function accountInitials(signedInEmail: string | null): string {
  const trimmed = signedInEmail?.trim();
  if (!trimmed) return "GT";
  return trimmed.slice(0, 2).toUpperCase();
}
