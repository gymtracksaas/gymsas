"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  adminApiErrorMessage,
  adminApprovalConflictReason,
  isAdminSessionFailure,
  retryAdminApplicationProvisioning,
} from "@/lib/api/admin";
import type { AdminApprovalConflictCode } from "@/lib/api/admin";

/**
 * The explicit retry of a stalled provisioning operation (GYM-78).
 *
 * It is an Admin recovery command, never an automatic resubmit: a page
 * refresh, a replayed approve command and a timer never call it. The API
 * re-checks the authorization and the persisted progress, so the button can
 * only resume what the server still finds resumable.
 */
export interface RetryProvisioningState {
  readonly error: string | null;
  readonly conflict: AdminApprovalConflictCode | null;
}

export async function retryProvisioningAction(
  _previous: RetryProvisioningState,
  formData: FormData,
): Promise<RetryProvisioningState> {
  const id = String(formData.get("id") ?? "");
  if (id.length === 0) {
    return {
      error: "This application could not be resumed: the identifier is missing.",
      conflict: null,
    };
  }

  try {
    await retryAdminApplicationProvisioning(id);
  } catch (error) {
    if (isAdminSessionFailure(error)) redirect("/login");
    const conflict = adminApprovalConflictReason(error);
    revalidatePath(`/admin/applications/${id}`);
    revalidatePath("/admin/applications");
    return { error: adminApiErrorMessage(error), conflict };
  }

  revalidatePath(`/admin/applications/${id}`);
  revalidatePath("/admin/applications");
  return { error: null, conflict: null };
}
