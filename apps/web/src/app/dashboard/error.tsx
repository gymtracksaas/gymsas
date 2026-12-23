"use client";

import WorkspaceError from "@/components/workspace-error";
import { WorkspaceScopeFailed } from "./_components/dashboard-shell";

export default function DashboardError(props: { error: Error; retry: () => void }) {
  return (
    <>
      <WorkspaceScopeFailed />
      <WorkspaceError {...props} boundary="dashboard" />
    </>
  );
}
