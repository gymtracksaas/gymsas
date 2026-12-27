import type { ComponentProps } from "react";
import { DashboardFormDialog } from "@/app/dashboard/_components/dashboard-form-dialog";
import { MemberProfileScreen } from "@/app/dashboard/members/[memberId]/screen";

export default function MemberProfileDialog({ params, searchParams }: Omit<ComponentProps<typeof MemberProfileScreen>, "inDialog">) {
  return (
    <DashboardFormDialog title="Fiche du membre" record wide>
      <MemberProfileScreen params={params} searchParams={searchParams} inDialog />
    </DashboardFormDialog>
  );
}
