import type { ComponentProps } from "react";
import { DashboardFormDialog } from "@/app/dashboard/_components/dashboard-form-dialog";
import { NewMembershipScreen } from "@/app/dashboard/memberships/new/screen";

export default function NewMembershipPage(props: Omit<ComponentProps<typeof NewMembershipScreen>, "inDialog">) {
  return (
    <DashboardFormDialog title="Créer un abonnement" wide>
      <NewMembershipScreen {...props} inDialog />
    </DashboardFormDialog>
  );
}
