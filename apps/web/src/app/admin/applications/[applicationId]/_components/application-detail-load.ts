import {
  adminApiErrorMessage,
  adminApiErrorStatus,
  getAdminApplication,
  isAdminSessionFailure,
} from "@/lib/api/admin";
import type { AdminApplication } from "@/lib/api/admin";

/**
 * Server-side load of one application (GYM-77).
 *
 * The four outcomes stay apart: a genuinely missing application, a denied
 * request and a service failure are different facts, and only the first one
 * may render as "not found".
 */
export type ApplicationDetailLoad =
  | { readonly kind: "loaded"; readonly application: AdminApplication }
  | { readonly kind: "missing" }
  | { readonly kind: "denied"; readonly message: string }
  | { readonly kind: "unavailable"; readonly message: string };

export async function loadApplicationDetail(
  id: string,
): Promise<ApplicationDetailLoad> {
  try {
    return { kind: "loaded", application: await getAdminApplication(id) };
  } catch (error) {
    const status = adminApiErrorStatus(error);
    if (status === 404) return { kind: "missing" };
    if (isAdminSessionFailure(error) || status === 403) {
      return { kind: "denied", message: adminApiErrorMessage(error) };
    }
    return { kind: "unavailable", message: adminApiErrorMessage(error) };
  }
}
