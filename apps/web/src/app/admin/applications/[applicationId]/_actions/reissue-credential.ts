"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { adminApiErrorMessage, isAdminSessionFailure, reissueAdminApplicationCredential } from "@/lib/api/admin";

export interface ReissueCredentialState {
  readonly error: string | null;
  readonly completed: boolean;
}

export async function reissueCredentialAction(
  _previous: ReissueCredentialState,
  formData: FormData,
): Promise<ReissueCredentialState> {
  const id = String(formData.get("id") ?? "");
  if (!id) return { error: "The application identifier is missing.", completed: false };
  try {
    await reissueAdminApplicationCredential(id);
  } catch (error) {
    if (isAdminSessionFailure(error)) redirect("/login");
    revalidatePath(`/admin/applications/${id}`);
    return { error: adminApiErrorMessage(error), completed: false };
  }
  revalidatePath(`/admin/applications/${id}`);
  return { error: null, completed: true };
}
