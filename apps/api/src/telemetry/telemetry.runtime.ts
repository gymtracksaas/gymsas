export type UnexpectedErrorInput = {
  route: string;
  method: string;
  status: number;
  errorCategory: string;
  errorCode?: string;
  errorName?: string;
  pgCode?: string;
  failureCode?: string;
  operationId?: string;
  fence?: number;
};

export type DatabaseOperationName =
  | 'identity_read'
  | 'identity_write'
  | 'anonymous_read'
  | 'anonymous_write'
  | 'me_context'
  | 'identity_bind'
  | 'organization_mutex'
  | 'credential_onboarding'
  | 'credential_gate'
  | 'customer_scope'
  | 'customer_workspace'
  | 'selected_workspace'
  | 'access_check'
  | 'dashboard_entry'
  | 'dashboard_upcoming'
  | 'dashboard_expired'
  | 'dashboard_expired_overdue'
  | 'dashboard_overdue'
  | 'dashboard_deadlines_pair'
  | 'dashboard_setup_checklist'
  | 'dashboard_subscription' | 'dashboard_cash_summary'
  | 'dashboard_statement_timeout_setup'
  | 'membership_deadline_rows'
  | 'membership_deadline_site'
  | 'membership_message_check'
  | 'closure_message_check'
  | 'membership_reminder_state'
  | 'staff_admin_scope_bind'
  | 'payments_ledger'
  | 'payments_ledger_page'
  | 'payments_ledger_collector_fallback'
  | 'payment_receipt_details'
  | 'payments_summary_rows'
  | 'gym_history_page'
  | 'gym_export_lock'
  | 'gym_export_rows'
  | 'gym_history_actor_fallback'
  | 'dashboard_cash_projection_rows'
  | 'cash_pin_policy'
  | 'cash_gate_selection'
  | 'cash_pin_lock'
  | 'idempotency_replay'
  | 'registration_receipt_lookup'
  | 'member_insert'
  | 'member_reminder_insert'
  | 'member_last_reminder'
  | 'member_recent_reminders'
  | 'message_texts_read'
  | 'gym_details_read'
  | 'setup_checklist_update'
  | 'message_text_save'
  | 'message_text_restore'
  | 'offers_list'
  | 'offer_read'
  | 'plan_offers_read'
  | 'offer_plans_read'
  | 'offer_save'
  | 'offer_state_save'
  | 'offer_delete'
  | 'membership_insert'
  | 'site_closures_list'
  | 'closure_scope'
  | 'period_insert'
  | 'payment_insert'
  | 'settlement_insert';

export type InternalOperationName = 'cash_pin_verify';

export type DatabaseTimingRecorder = (phase: 'admission' | 'acquire' | 'finish', elapsedMs: number) => void;

export type RequestMetricName =
  | 'auth_jwt_ms'
  | 'auth_jwks_refreshes'
  | 'auth_jwks_fetch_errors'
  | 'auth_jwks_fetch_ms'
  | 'dashboard_section_timeouts'
  | 'dashboard_section_failures'
  | 'dashboard_section_recoveries'
  | 'dashboard_sections_skipped'
  | 'dashboard_sections_cancelled'
  | 'dashboard_deadline_exceeded'
  | 'read_deadline_exceeded'
  | 'read_cancelled'
  | 'read_budget_exhausted'
  | 'read_connect_timeouts'
  | 'read_lock_timeouts'
  | 'read_statement_timeouts'
  | 'read_overshoot_ms'
  | 'db_admission_rejections'
  | 'db_connect_ms'
  | 'db_connections_opened'
  | 'db_pool_in_use_max'
  | 'db_pool_waiting_max';

export const skipDatabaseTiming: DatabaseTimingRecorder = () => undefined;

export type TelemetryRuntime = {
  reportUnexpectedError(input: UnexpectedErrorInput): void;
  reportMailFailure?(outcome: 'rejected' | 'unknown' | 'unavailable'): void;
  traceDatabaseOperation<T>(
    operation: DatabaseOperationName,
    work: (recordTiming: DatabaseTimingRecorder) => Promise<T>,
  ): Promise<T>;
  traceInternalOperation?<T>(
    operation: InternalOperationName,
    work: () => Promise<T>,
  ): Promise<T>;
  recordRequestMetric?(name: RequestMetricName, value: number): void;
  countDatabaseStatement?(): void;
  markDatabaseTimeout?(): void;
};

const reportedRequests = new WeakSet<object>();
let activeRuntime: TelemetryRuntime | undefined;

export function setActiveTelemetryRuntime(runtime: TelemetryRuntime | undefined): void {
  activeRuntime = runtime;
}

export function getActiveTelemetryRuntime(): TelemetryRuntime | undefined {
  return activeRuntime;
}

export function markRequestErrorReported(request: object): void {
  reportedRequests.add(request);
}

export function isRequestErrorReported(request: object): boolean {
  return reportedRequests.has(request);
}
