"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { adminApiErrorMessage, adminApiErrorStatus, isAdminSessionFailure } from "@/lib/api/admin";
import { closePreparedImport } from "@/lib/api/admin-prepared-imports";
import type { AdminActionState } from "./action-state";
import { preparedImportHref } from "./organizations/_components/organization-directory.ts";

async function close(
  organizationId: string, draftId: string, action: "withdraw" | "source-deleted",
): Promise<AdminActionState> {
  try {
    await closePreparedImport(organizationId, draftId, action);
  } catch (error) {
    if (isAdminSessionFailure(error)) redirect("/login");
    if (adminApiErrorStatus(error) !== 409) return { error: adminApiErrorMessage(error) };
    revalidatePath(preparedImportHref(organizationId));
    return { error: "This import changed in the meantime. Its current state is shown now." };
  }
  revalidatePath(preparedImportHref(organizationId));
  return { error: null };
}

export async function withdrawPreparedImportAction(organizationId: string, draftId: string): Promise<AdminActionState> {
  return close(organizationId, draftId, "withdraw");
}

export async function confirmSourceDeletedAction(organizationId: string, draftId: string): Promise<AdminActionState> {
  return close(organizationId, draftId, "source-deleted");
}
