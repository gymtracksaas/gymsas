"use server";

import { requestGymtrackApi, GymtrackApiError } from "@/lib/api/server-api";
import { PASSWORD_CHANGE_PATH } from "@/lib/api/credential-onboarding";

export type PasswordChangeActionResult = "changed" | "expired" | "rejected" | "unavailable";

export async function changePasswordAction(formData: FormData): Promise<PasswordChangeActionResult> {
  const newPassword = formData.get("newPassword");
  if (typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 72) {
    return "rejected";
  }
  try {
    await requestGymtrackApi(PASSWORD_CHANGE_PATH, {
      method: "POST",
      body: { newPassword },
    });
    return "changed";
  } catch (error) {
    if (error instanceof GymtrackApiError && error.code === "PASSWORD_CHANGE_EXPIRED") {
      return "expired";
    }
    if (error instanceof GymtrackApiError && error.status === 400) return "rejected";
    return "unavailable";
  }
}
