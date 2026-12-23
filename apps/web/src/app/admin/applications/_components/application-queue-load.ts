import {
  AdminApiError,
  adminApiErrorMessage,
  isAdminSessionFailure,
  listAdminApplications,
} from "@/lib/api/admin";

import type {
  ApplicationQueueRow,
  ApplicationStatus,
  ApplicationStatusFilter,
} from "./application-queue.ts";

/**
 * Server-side load of the application review queue (GYM-77).
 *
 * The load owns the one distinction that must never be blurred: an application
 * that does not exist yet is not the same as a queue that could not be loaded.
 * A service failure stays a service failure, and an access denial stays an
 * access denial; neither is presented as an empty queue.
 */
export type ApplicationQueueLoad =
  | {
      readonly kind: "loaded";
      readonly rows: readonly ApplicationQueueRow[];
      readonly total: number;
      readonly status: ApplicationStatusFilter;
    }
  | { readonly kind: "unauthenticated"; readonly code?: string }
  | { readonly kind: "denied"; readonly message: string }
  | { readonly kind: "unavailable"; readonly message: string };

function toRow(application: {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  gymName: string;
  status: ApplicationStatus;
  decisionVersion: number;
  submittedAt: string;
  decidedAt: string | null;
  decidedByAuthUserId: string | null;
}): ApplicationQueueRow {
  return {
    id: application.id,
    fullName: application.fullName,
    email: application.email,
    phone: application.phone,
    gymName: application.gymName,
    status: application.status,
    decisionVersion: application.decisionVersion,
    submittedAt: application.submittedAt,
    decidedAt: application.decidedAt,
    decidedByAuthUserId: application.decidedByAuthUserId,
  };
}

export async function loadApplicationQueue(
  status: ApplicationStatusFilter,
  limit: number,
  offset: number,
): Promise<ApplicationQueueLoad> {
  let page: { applications: readonly ApplicationQueueRow[]; total: number };
  try {
    const loaded = await listAdminApplications(status, limit, offset);
    page = { applications: loaded.applications, total: loaded.total };
  } catch (error) {
    if (isAdminSessionFailure(error)) {
      const code = error instanceof AdminApiError ? error.code : undefined;
      return { kind: "unauthenticated", ...(code ? { code } : {}) };
    }
    return { kind: "unavailable", message: adminApiErrorMessage(error) };
  }
  return {
    kind: "loaded",
    rows: page.applications.map(toRow),
    total: page.total,
    status,
  };
}
