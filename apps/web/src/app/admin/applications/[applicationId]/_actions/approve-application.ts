"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  adminApiErrorMessage,
  adminApprovalConflictReason,
  approveAdminApplication,
  isAdminSessionFailure,
} from "@/lib/api/admin";
import type { AdminApprovalConflictCode } from "@/lib/api/admin";

/**
 * The approval of one Book a Demo application (GYM-78).
 *
 * The action carries the decision version the browser loaded. The API checks
 * it against the stored version and refuses a stale decision, so a second
 * click can never overwrite another Admin's decision.
 *
 * The action never resubmits anything by itself. A conflict re-reads the
 * stored state and asks the Admin to confirm again.
 *
 * This module is a Server Action module, so every runtime export has to be an
 * async function: the browser receives the exports as server references, and a
 * plain value would arrive as a reference proxy instead of the value itself.
 * The initial state therefore lives in the client component, and only the
 * type of the result is shared from here.
 */
export interface ApproveApplicationState {
  readonly error: string | null;
  readonly conflict: AdminApprovalConflictCode | null;
}

export async function approveApplicationAction(
  _previous: ApproveApplicationState,
  formData: FormData,
): Promise<ApproveApplicationState> {
  const id = String(formData.get("id") ?? "");
  const rawVersion = formData.get("decisionVersion");
  const decisionVersion =
    typeof rawVersion === "string" && /^[0-9]+$/.test(rawVersion)
      ? Number(rawVersion)
      : Number.NaN;
  if (!Number.isSafeInteger(decisionVersion) || decisionVersion < 0) {
    return {
      error:
        "This application could not be approved: the loaded decision version is missing.",
      conflict: null,
    };
  }

  try {
    await approveAdminApplication(id, decisionVersion);
  } catch (error) {
    if (isAdminSessionFailure(error)) redirect("/login");
    const conflict = adminApprovalConflictReason(error);
    // The stored state is re-read so the page shows what is really stored now.
    revalidatePath(`/admin/applications/${id}`);
    revalidatePath("/admin/applications");
    return {
      error: adminApiErrorMessage(error),
      conflict,
    };
  }

  revalidatePath(`/admin/applications/${id}`);
  revalidatePath("/admin/applications");
  return { error: null, conflict: null };
}
