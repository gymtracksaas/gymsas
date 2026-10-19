"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

import { rejectAdminApplication, isAdminSessionFailure } from "@/lib/api/admin";

export async function rejectApplicationAction(formData: FormData) {
  const id = String(formData.get("id") ?? "");
  const version = Number(formData.get("version"));
  try {
    await rejectAdminApplication(id, Number.isFinite(version) ? version : undefined);
  } catch (error) {
    if (isAdminSessionFailure(error)) redirect("/login");
    throw error;
  }
  revalidatePath("/admin/applications");
  redirect("/admin/applications");
}
