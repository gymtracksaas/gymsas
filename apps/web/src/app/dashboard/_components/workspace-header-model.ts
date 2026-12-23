import type { MeContextOrganization } from "@/lib/api/me-context";
import { formatCount } from "@/lib/ui/presentation";

export interface WorkspaceBreadcrumbItem {
  readonly label: string;
  readonly href?: string;
}

export type WorkspaceSiteLabel =
  | {
      readonly kind: "single";
      readonly name: string;
      readonly timezone: string;
    }
  | {
      readonly kind: "count";
      readonly summary: string;
    };

export interface WorkspaceHeaderMeta {
  readonly pathname: string;
  readonly trail: readonly WorkspaceBreadcrumbItem[];
  readonly siteLabel: WorkspaceSiteLabel | null;
}

export type WorkspaceHeaderState = "checking" | "verified" | "cleared";

export function workspaceSiteLabel(
  organization: Pick<MeContextOrganization, "sites" | "status" | "role">,
): WorkspaceSiteLabel | null {
  if (organization.status === "provisioning") return null;
  if (organization.status === "suspended" && organization.role !== "owner") return null;
  if (organization.sites.length === 0) return null;
  if (organization.sites.length === 1) {
    const [site] = organization.sites;
    return { kind: "single", name: site.name, timezone: site.timezone };
  }
  return { kind: "count", summary: formatCount(organization.sites.length, "site") };
}

export function headerMetaForPath(
  headerMeta: WorkspaceHeaderMeta | null,
  pathname: string,
): WorkspaceHeaderMeta | null {
  if (!headerMeta || headerMeta.pathname === pathname) return headerMeta;
  return { ...headerMeta, pathname, trail: [] };
}

export function accountInitials(signedInEmail: string | null): string {
  const trimmed = signedInEmail?.trim();
  if (!trimmed) return "GT";
  return trimmed.slice(0, 2).toUpperCase();
}

function sameSiteLabel(
  previous: WorkspaceSiteLabel | null,
  next: WorkspaceSiteLabel | null,
): boolean {
  if (previous === next) return true;
  if (!previous || !next || previous.kind !== next.kind) return false;
  if (previous.kind === "single" && next.kind === "single") {
    return previous.name === next.name && previous.timezone === next.timezone;
  }
  if (previous.kind === "count" && next.kind === "count") {
    return previous.summary === next.summary;
  }
  return false;
}

export function sameWorkspaceHeaderMeta(
  previous: WorkspaceHeaderMeta | null,
  next: WorkspaceHeaderMeta,
): boolean {
  if (!previous || previous.pathname !== next.pathname) return false;
  if (!sameSiteLabel(previous.siteLabel, next.siteLabel)) return false;
  if (previous.trail.length !== next.trail.length) return false;
  return previous.trail.every(
    (item, index) =>
      item.label === next.trail[index]?.label && item.href === next.trail[index]?.href,
  );
}
