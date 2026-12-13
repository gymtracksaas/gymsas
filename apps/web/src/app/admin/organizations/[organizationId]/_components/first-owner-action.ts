"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { adminApiErrorMessage, isAdminSessionFailure } from "@/lib/api/admin-client";
import { getFirstOwner, type FirstOwnerStatus } from "./first-owner-data";

export async function submitFirstOwner(
  organizationId: string,
  previous: { result: FirstOwnerStatus; error: string | null },
  form: FormData,
) {
  const command = form.get("command");
  if (command !== "create" && command !== "retry" && command !== "reissue") {
    return { ...previous, error: "Choose an Owner provisioning action." };
  }
  const name = form.get("name");
  const email = form.get("email");
  if (command === "create" && (typeof name !== "string" || typeof email !== "string" || !name.trim() || !email.trim())) {
    return { ...previous, error: "Enter a name and email address." };
  }
  try {
    const result = await getFirstOwner(organizationId, command,
      command === "create" && typeof name === "string" && typeof email === "string" ? { name, email } : undefined);
    revalidatePath(`/admin/organizations/${organizationId}`);
    return { result, error: null };
  } catch (error) {
    if (isAdminSessionFailure(error)) redirect("/login");
    return { ...previous, error: adminApiErrorMessage(error) };
  }
}
