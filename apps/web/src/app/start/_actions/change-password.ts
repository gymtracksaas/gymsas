"use server";

import { submitPasswordChange, type PasswordChangeActionResult } from "@/lib/api/credential-onboarding";

export async function changePasswordAction(formData: FormData): Promise<PasswordChangeActionResult> {
  return submitPasswordChange("change", formData.get("newPassword"));
}

export async function resumePasswordChangeAction(): Promise<PasswordChangeActionResult> {
  return submitPasswordChange("resume");
}
