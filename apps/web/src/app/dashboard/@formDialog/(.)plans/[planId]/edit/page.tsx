import type { ComponentProps } from "react";
import { DashboardFormDialog } from "@/app/dashboard/_components/dashboard-form-dialog";
import { EditPlanScreen } from "@/app/dashboard/plans/[planId]/edit/screen";

export default function EditPlanPage(props: Omit<ComponentProps<typeof EditPlanScreen>, "inDialog">) {
  return (
    <DashboardFormDialog title="Modifier la formule">
      <EditPlanScreen {...props} inDialog />
    </DashboardFormDialog>
  );
}
