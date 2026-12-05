import {
  type CustomerApiRequester,
  type CustomerApiResult,
  type CustomerFailure,
} from "@/lib/api/customer-api";
import {
  validateStaffRolePermissionCatalog,
  type StaffRolePermissionCatalog,
} from "./contracts";

export async function loadRoleCatalog(
  organizationId: string,
  request: CustomerApiRequester,
): Promise<CustomerApiResult<StaffRolePermissionCatalog>> {
  return request<StaffRolePermissionCatalog>({
    path: "/staff-roles/permissions",
    organizationId,
    validateResponse: validateStaffRolePermissionCatalog,
  });
}
