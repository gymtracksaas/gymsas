import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";

import type { MeContextOrganization, SelectedWorkspace } from "@/lib/api/me-context";
import { allowedWorkspacePages } from "../_lib/page-access";
import { WorkspaceScope } from "./dashboard-shell";
import { workspaceSiteLabel, type WorkspaceBreadcrumbItem } from "./workspace-header-model";

export async function WorkspaceShell({
  organization,
  workspace,
  trail,
  children,
}: {
  organization: MeContextOrganization;
  workspace?: Pick<SelectedWorkspace, "organizationCount" | "user" | "announcementSummary" | "accessFingerprint">;
  trail: readonly WorkspaceBreadcrumbItem[];
  children: ReactNode;
}) {
  const siteLabel = workspaceSiteLabel(organization);

  return (
    <WorkspaceScope
      sessionRevision={(await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null}
      siteScope={organization.sites.map(site => site.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(",")}
      organizationId={organization.id}
      organizationName={organization.name}
      role={organization.role}
      customRoleName={organization.customRole?.name}
      signedInEmail={workspace?.user.email ?? null}
      ownPhotoVersion={workspace?.user.photoVersion}
      organizationCount={workspace?.organizationCount ?? 1}
      showSwitchOrganization={workspace ? workspace.organizationCount > 1 : true}
      announcementSummary={workspace?.announcementSummary}
      accessFingerprint={workspace?.accessFingerprint}
      allowedPages={allowedWorkspacePages(organization)}
      trail={trail}
      siteLabel={siteLabel}
    >
      <main className="min-w-0">
        <div className="max-w-[90rem]">
          <div className="flex flex-col gap-4 px-4 pt-6 pb-10 sm:px-6 lg:px-8">
            {children}
          </div>
        </div>
      </main>
    </WorkspaceScope>
  );
}
