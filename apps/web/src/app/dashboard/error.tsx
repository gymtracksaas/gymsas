"use client";

import WorkspaceError from "@/components/workspace-error";

export default function DashboardError(props: { error: Error; retry: () => void }) {
  return <WorkspaceError {...props} boundary="dashboard" />;
}
