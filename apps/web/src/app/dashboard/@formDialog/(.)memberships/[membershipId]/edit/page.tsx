import type { ComponentProps } from "react";
import { DashboardFormDialog } from "@/app/dashboard/_components/dashboard-form-dialog";
import { EditMembershipScreen } from "@/app/dashboard/memberships/[membershipId]/edit/screen";

export default function EditMembershipPage(props: Omit<ComponentProps<typeof EditMembershipScreen>, "inDialog">) {
  return (
    <DashboardFormDialog title="Modifier l’abonnement" wide>
      <EditMembershipScreen {...props} inDialog />
    </DashboardFormDialog>
  );
}
