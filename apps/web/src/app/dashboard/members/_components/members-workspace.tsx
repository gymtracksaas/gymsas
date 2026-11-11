import type { ReactNode } from "react";

import type { MeContextOrganization } from "@/lib/api/me-context";
import { WorkspaceShell } from "../../_components/workspace-shell";

/** Members-screen wrapper around the shared staff workspace chrome. */
export function MembersWorkspace({
  organization,
  trail,
  children,
}: {
  organization: MeContextOrganization;
  trail?: readonly { label: string; href?: string }[];
  children: ReactNode;
}) {
  return (
    <WorkspaceShell
      activeKey="members"
      organization={organization}
      trail={trail ?? [{ label: "Members" }]}
    >
      {children}
    </WorkspaceShell>
  );
}
