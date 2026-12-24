import type { ComponentProps } from "react";
import { DashboardFormDialog } from "@/app/dashboard/_components/dashboard-form-dialog";
import { EditMemberScreen } from "@/app/dashboard/members/[memberId]/edit/screen";

export default function EditMemberPage(props: Omit<ComponentProps<typeof EditMemberScreen>, "inDialog">) {
  return (
    <DashboardFormDialog title="Modifier le membre">
      <EditMemberScreen {...props} inDialog />
    </DashboardFormDialog>
  );
}
