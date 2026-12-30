const COLUMN_LABELS = {
  fullName: "Full name",
  firstName: "First name",
  lastName: "Last name",
  phone: "Phone",
  email: "Email",
  planName: "Plan",
  endDate: "End date",
} as const;

const ROW_ERROR_LABELS = {
  NAME_REQUIRED: "The name is missing",
  NAME_TOO_LONG: "The name is longer than 200 characters",
  INVALID_PHONE: "The phone number is not valid",
  INVALID_EMAIL: "The email address is not valid",
  UNCLEAR_DATE: "The date is unclear or not valid",
  PLAN_NAME_TOO_LONG: "The plan name is longer than 150 characters",
  PLAN_REQUIRED: "A row with an end date needs the name of one active plan",
} as const;

const REQUEST_ERRORS: Readonly<Record<string, string>> = {
  IMPORT_FILE_TOO_LARGE: "This file is over the 5 MB limit.",
  IMPORT_FILE_EMPTY: "This file has no member rows.",
  IMPORT_FILE_UNSUPPORTED_TYPE: "Use a CSV, XLSX or XLS file.",
  IMPORT_FILE_DAMAGED: "This file cannot be read. Save it again, then try once more.",
  IMPORT_FILE_PASSWORD_PROTECTED: "This file has a password. Remove it first.",
  IMPORT_FILE_UNPACKED_TOO_LARGE: "This file is too large once opened.",
  IMPORT_FILE_TOO_MANY_ROWS: "This file has more than 2,000 rows. Split it.",
  IMPORT_FILE_TIMEOUT: "Reading this file took too long. Try a lighter file.",
  PREPARED_IMPORTS_DISABLED: "Prepared imports are switched off.",
  PREPARED_IMPORT_WAITING: "This gym already has an import waiting for its Owner.",
  ORGANIZATION_NOT_ACTIVE: "This gym is not active or has no Owner.",
  NOT_FOUND: "This gym or site no longer exists. Reload the page.",
  VALIDATION_ERROR: "The file needs a name column. Use the import template.",
};

export type PreparedImportColumn = { readonly header: string; readonly label: string | null };
export type PreparedImportRowError = { readonly rowNumber: number; readonly messages: readonly string[] };

export interface PreparedImportCheck {
  readonly counts: { readonly total: number; readonly ready: number; readonly duplicate: number; readonly error: number };
  readonly freePlaces: number | null;
  readonly errors: readonly PreparedImportRowError[];
  readonly columns: readonly PreparedImportColumn[];
}

export type PreparedImportUpload =
  | { readonly ok: true; readonly check: PreparedImportCheck }
  | { readonly ok: false; readonly message: string; readonly uncertain: boolean; readonly signedOut: boolean };

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function label<T extends Record<string, string>>(labels: T, key: unknown): string | null {
  return typeof key === "string" && Object.hasOwn(labels, key) ? labels[key] ?? null : null;
}

function parseRowError(value: unknown): PreparedImportRowError | null {
  const row = record(value);
  const rowNumber = count(row?.rowNumber);
  if (rowNumber === null || !Array.isArray(row?.codes)) return null;
  const messages = row.codes.map((entry: unknown) => label(ROW_ERROR_LABELS, record(entry)?.code) ?? "This row must be corrected");
  return { rowNumber, messages };
}

function parseColumn(value: unknown): PreparedImportColumn | null {
  const column = record(value);
  if (typeof column?.header !== "string") return null;
  return { header: column.header, label: label(COLUMN_LABELS, column.field) };
}

export function parsePreparedImportCheck(value: unknown): PreparedImportCheck | null {
  const answer = record(value);
  const counts = record(answer?.counts);
  const total = count(counts?.total);
  const ready = count(counts?.ready);
  const duplicate = count(counts?.duplicate);
  const error = count(counts?.error);
  const freePlaces = answer?.freePlaces === null ? null : count(answer?.freePlaces);
  if (total === null || ready === null || duplicate === null || error === null) return null;
  if (freePlaces === null && answer?.freePlaces !== null) return null;
  if (!Array.isArray(answer?.errors) || !Array.isArray(answer.columns)) return null;
  const errors = answer.errors.map(parseRowError);
  const columns = answer.columns.map(parseColumn);
  if (errors.includes(null) || columns.includes(null)) return null;
  return {
    counts: { total, ready, duplicate, error },
    freePlaces,
    errors: errors.filter((entry) => entry !== null),
    columns: columns.filter((entry) => entry !== null),
  };
}

export function preparedImportErrorMessage(code: unknown): string {
  return label(REQUEST_ERRORS, code) ?? "Gymtrack could not finish this. Try again.";
}

const UNCERTAIN: PreparedImportUpload = {
  ok: false,
  uncertain: true,
  signedOut: false,
  message: "Gymtrack did not confirm the result. This page was reloaded: check the list below before sending again.",
};

export async function uploadPreparedImport(
  { organizationId, siteId, file, send }: { organizationId: string; siteId: string; file: File; send: boolean },
  fetcher: typeof fetch = fetch,
): Promise<PreparedImportUpload> {
  const failed = (code?: unknown, status?: number): PreparedImportUpload =>
    ({ ok: false, uncertain: false, signedOut: status === 401, message: preparedImportErrorMessage(code) });
  if (file.size === 0) return failed("IMPORT_FILE_EMPTY");
  if (file.size > 5_242_880) return failed("IMPORT_FILE_TOO_LARGE");
  const query = new URLSearchParams({ siteId, action: send ? "send" : "check" });
  try {
    const response = await fetcher(`/admin/organizations/${encodeURIComponent(organizationId)}/import/file?${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", "x-import-filename": encodeURIComponent(file.name) },
      body: file,
    });
    const payload: unknown = await response.json().catch(() => null);
    if (response.ok) {
      const check = parsePreparedImportCheck(payload);
      if (check) return { ok: true, check };
      return send ? UNCERTAIN : failed();
    }
    if (send && response.status >= 500) return UNCERTAIN;
    return failed(record(payload)?.code, response.status);
  } catch {
    return send ? UNCERTAIN : failed();
  }
}
