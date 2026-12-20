import {
  AdminApiError,
  adminApiErrorMessage,
  adminApiErrorStatus,
  getAdminApplicationProvisioning,
  isAdminSessionFailure,
} from "@/lib/api/admin";
import type { AdminApplication, AdminProvisioningState } from "@/lib/api/admin";

/**
 * Server-side load of one application (GYM-77, GYM-78).
 *
 * The four outcomes stay apart: a genuinely missing application, a denied
 * request and a service failure are different facts, and only the first one
 * may render as "not found".
 *
 * The load carries the persisted provisioning state as well: the approval
 * progress is server-owned, and the browser never keeps a copy of it.
 */
export type ApplicationDetailLoad =
  | {
      readonly kind: "loaded";
      readonly application: AdminApplication;
      readonly provisioning: AdminProvisioningState | null;
    }
  | { readonly kind: "missing" }
  | { readonly kind: "unauthenticated"; readonly code?: string }
  | { readonly kind: "denied"; readonly message: string }
  | { readonly kind: "unavailable"; readonly message: string };

export async function loadApplicationDetail(
  id: string,
): Promise<ApplicationDetailLoad> {
  try {
    const view = await getAdminApplicationProvisioning(id);
    return {
      kind: "loaded",
      application: view.application,
      provisioning: view.provisioning,
    };
  } catch (error) {
    const status = adminApiErrorStatus(error);
    if (status === 404) return { kind: "missing" };
    if (isAdminSessionFailure(error)) {
      const code = error instanceof AdminApiError ? error.code : undefined;
      return { kind: "unauthenticated", ...(code ? { code } : {}) };
    }
    if (status === 403) {
      return { kind: "denied", message: adminApiErrorMessage(error) };
    }
    return { kind: "unavailable", message: adminApiErrorMessage(error) };
  }
}
