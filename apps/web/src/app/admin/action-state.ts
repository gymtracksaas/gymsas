export interface AdminActionState {
  readonly error: string | null;
  readonly timezoneError?: string;
}

export const initialAdminActionState: AdminActionState = { error: null };
