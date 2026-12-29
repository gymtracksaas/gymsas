import type { ComponentProps } from "react";
import { DashboardFormDialog } from "@/app/dashboard/_components/dashboard-form-dialog";
import { FullPageLoad } from "@/app/dashboard/_components/full-page-load";
import { MemberProfileScreen } from "@/app/dashboard/members/[memberId]/screen";
import { validUuid } from "@/app/dashboard/members/contracts";

export default async function MemberProfileDialog({ params, searchParams }: Omit<ComponentProps<typeof MemberProfileScreen>, "inDialog">) {
  const { memberId } = await params;
  if (!validUuid(memberId)) return <FullPageLoad />;
  return (
    <DashboardFormDialog title="Fiche du membre" record wide>
      <MemberProfileScreen params={params} searchParams={searchParams} inDialog />
    </DashboardFormDialog>
  );
}
