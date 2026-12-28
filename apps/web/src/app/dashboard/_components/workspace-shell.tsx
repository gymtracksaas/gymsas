import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";

import type { MeContextOrganization, SelectedWorkspace } from "@/lib/api/me-context";
import { allowedWorkspacePages } from "../_lib/page-access";
import { WorkspaceScope } from "./dashboard-shell";
import { messageScope } from "./member-message/organization-scope";
import { checkoutCapabilities } from "../deadlines/checkout-capabilities";
import { MessageScopeProvider } from "./member-message/message-scope";
import { BackLink } from "@/components/page-header";
import { workspaceSiteSummary } from "./workspace-header-model";

export async function WorkspaceShell({
  organization,
  workspace,
  back,
  children,
}: {
  organization: MeContextOrganization;
  workspace?: Pick<SelectedWorkspace, "organizationCount" | "user" | "announcementSummary" | "accessFingerprint">;
  back?: { href: string; label: string; fullPage?: boolean };
  children: ReactNode;
}) {
  return (
    <WorkspaceScope
      sessionRevision={(await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null}
      siteScope={organization.sites.map(site => site.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(",")}
      organizationId={organization.id}
      organizationLogoVersion={organization.logoVersion}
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
      checkoutCapabilities={checkoutCapabilities(organization)}
      messageScope={messageScope(organization)}
      siteSummary={workspaceSiteSummary(organization)}
    >
      <main className="min-w-0">
        <div className="mx-auto max-w-[100rem]">
          <div className="flex flex-col gap-4 px-4 pt-6 pb-10 sm:px-6 lg:px-8">
            {back ? <BackLink {...back} /> : null}
            <MessageScopeProvider scope={messageScope(organization)}>{children}</MessageScopeProvider>
          </div>
        </div>
      </main>
    </WorkspaceScope>
  );
}
