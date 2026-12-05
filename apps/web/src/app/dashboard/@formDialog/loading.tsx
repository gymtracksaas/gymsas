import { DashboardFormDialog, FormDialogBody } from "../_components/dashboard-form-dialog";
import { FormFieldsSkeleton, Skeleton } from "../_components/loading-skeletons";

export default function FormDialogLoading() {
  return <DashboardFormDialog title="Loading form">
    <FormDialogBody>
      <div aria-busy="true">
        <p className="sr-only" role="status">Loading form</p>
        <Skeleton className="mb-4 h-7 w-56 max-w-full" />
        <FormFieldsSkeleton fields={4} />
      </div>
    </FormDialogBody>
  </DashboardFormDialog>;
}
