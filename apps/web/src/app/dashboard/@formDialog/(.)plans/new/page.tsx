import type { ComponentProps } from "react";
import { DashboardFormDialog } from "@/app/dashboard/_components/dashboard-form-dialog";
import { NewPlanScreen } from "@/app/dashboard/plans/new/screen";

export default function NewPlanPage(props: Omit<ComponentProps<typeof NewPlanScreen>, "inDialog">) {
  return (
    <DashboardFormDialog title="Ajouter une formule">
      <NewPlanScreen {...props} inDialog />
    </DashboardFormDialog>
  );
}
