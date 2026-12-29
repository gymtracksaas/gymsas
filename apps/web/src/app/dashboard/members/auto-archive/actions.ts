"use server";

import { revalidatePath } from "next/cache";

import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { validUuid } from "../contracts.ts";
import {
  AUTO_ARCHIVE_CONFLICT_MESSAGE,
  AUTO_ARCHIVE_PATH,
  AUTO_ARCHIVE_UNCERTAIN_MESSAGE,
  autoArchiveKeepValidator,
  keepFailureMessage,
  type AutoArchiveKeepResponse,
  type KeepAutoArchiveMemberResult,
} from "./contracts.ts";

export async function keepAutoArchiveMemberAction(
  organizationId: string,
  memberId: string,
): Promise<KeepAutoArchiveMemberResult> {
  if (
    typeof organizationId !== "string" || typeof memberId !== "string" ||
    !validUuid(organizationId) || !validUuid(memberId)
  ) {
    return { ok: false, message: keepFailureMessage("validation") };
  }

  const result = await createCustomerApiRequester().mutate<AutoArchiveKeepResponse>({
    path: `/members/${memberId}/auto-archive/keep`,
    organizationId,
    method: "POST",
    body: {},
    validateResponse: autoArchiveKeepValidator(memberId),
  });
  if (!result.ok) {
    if (result.failure === "uncertain-mutation") {
      return { ok: false, message: AUTO_ARCHIVE_UNCERTAIN_MESSAGE, outcomeUnknown: true };
    }
    if (result.failure === "conflict") {
      return { ok: false, message: AUTO_ARCHIVE_CONFLICT_MESSAGE, conflict: true };
    }
    return { ok: false, message: keepFailureMessage(result.failure, result.code) };
  }

  revalidatePath(AUTO_ARCHIVE_PATH);
  return { ok: true, keptUntil: result.data.keptUntil };
}
