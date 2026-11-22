import type { ComponentProps } from "react";
import { DashboardFormDialog } from "@/app/dashboard/_components/dashboard-form-dialog";
import { NewRoleScreen } from "@/app/dashboard/roles/new/screen";

export default function NewRolePage(props: Omit<ComponentProps<typeof NewRoleScreen>, "inDialog">) {
  return (
    <DashboardFormDialog title="Create a role" wide>
      <NewRoleScreen {...props} inDialog />
    </DashboardFormDialog>
  );
}
