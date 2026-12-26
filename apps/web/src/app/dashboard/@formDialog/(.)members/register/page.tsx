import { DashboardFormDialog } from "@/app/dashboard/_components/dashboard-form-dialog";
import { RegisterCollectScreen } from "@/app/dashboard/members/register/screen";
import { REGISTER_COLLECT_LABEL } from "@/app/dashboard/members/register-contract";

export default function RegistrationDialog({ searchParams }: { searchParams: Promise<{ organization?: string | string[] }> }) {
  return (
    <DashboardFormDialog title={REGISTER_COLLECT_LABEL} wide>
      <RegisterCollectScreen searchParams={searchParams} inDialog />
    </DashboardFormDialog>
  );
}
