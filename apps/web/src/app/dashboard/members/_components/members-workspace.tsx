import type { ReactNode } from "react";

import type { MeContextOrganization, SelectedWorkspace } from "@/lib/api/me-context";
import { WorkspaceShell } from "../../_components/workspace-shell";

/** Members-screen wrapper around the shared staff workspace chrome. */
export function MembersWorkspace({
  organization,
  workspace,
  back,
  children,
}: {
  organization: MeContextOrganization;
  workspace?: SelectedWorkspace;
  back?: { href: string; label: string; fullPage?: boolean };
  children: ReactNode;
}) {
  return (
    <WorkspaceShell
      organization={organization}
      workspace={workspace}
      back={back}
    >
      {children}
    </WorkspaceShell>
  );
}
