import type { ReactNode } from "react";

import type { MeContextOrganization, SelectedWorkspace } from "@/lib/api/me-context";
import { WorkspaceShell } from "../../_components/workspace-shell";

/** Members-screen wrapper around the shared staff workspace chrome. */
export function MembersWorkspace({
  organization,
  workspace,
  trail,
  children,
}: {
  organization: MeContextOrganization;
  workspace?: SelectedWorkspace;
  trail?: readonly { label: string; href?: string }[];
  children: ReactNode;
}) {
  return (
    <WorkspaceShell
      organization={organization}
      workspace={workspace}
      trail={trail ?? [{ label: "Members" }]}
    >
      {children}
    </WorkspaceShell>
  );
}
