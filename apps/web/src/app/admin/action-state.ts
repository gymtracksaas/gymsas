export interface AdminActionState {
  readonly error: string | null;
}

export const initialAdminActionState: AdminActionState = { error: null };
