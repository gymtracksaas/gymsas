"use client";

import WorkspaceError from "@/components/workspace-error";

export default function AdminError(props: { error: Error; retry: () => void }) {
  return <WorkspaceError {...props} boundary="admin" />;
}
