import type { StaffRoleDefinition, StaffRoleEditPreview } from "./contracts";

export type RoleEditState = {
  selected: string[];
  preview: StaffRoleEditPreview | null;
  unknown: boolean;
  message: string | null;
};

export function cancelRoleEdit(state: RoleEditState): RoleEditState {
  return { ...state, preview: null };
}

export function canConfirmRoleEdit(state: RoleEditState): boolean {
  return state.preview !== null && !state.unknown;
}

export function applyRoleEditConfirmation(
  state: RoleEditState,
  result: { ok: true; unknown: false; message: string; role: StaffRoleDefinition } | { ok: false; unknown: boolean; message: string; role: null },
): RoleEditState {
  if (result.ok) return { selected: result.role.permissions, preview: null, unknown: false, message: result.message };
  return { ...state, preview: result.unknown ? state.preview : null, unknown: result.unknown, message: result.message };
}
