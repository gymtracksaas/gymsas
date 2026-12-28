export const IMPORT_TARGET_FIELDS = [
  "fullName",
  "firstName",
  "lastName",
  "phone",
  "email",
  "planName",
  "endDate",
] as const;

export type ImportTargetField = (typeof IMPORT_TARGET_FIELDS)[number];
export type ImportFileType = "csv" | "xlsx" | "xls";
export type ImportCellErrorCode = "NAME_TOO_LONG" | "INVALID_PHONE" | "INVALID_EMAIL" | "UNCLEAR_DATE";

export interface ImportCellError {
  field: ImportTargetField;
  code: ImportCellErrorCode;
}

export interface ImportPreviewRow {
  rowNumber: number;
  cells: string[];
  normalized: {
    fullName: string | null;
    phone: string | null;
    email: string | null;
    planName: string | null;
    endDate: string | null;
  };
  errors: ImportCellError[];
  hasFormula: boolean;
}

export interface MemberImportInspectResult {
  siteId: string;
  fileType: ImportFileType;
  sheets: string[];
  selectedSheet: string;
  headers: string[];
  suggestedMapping: Array<ImportTargetField | null>;
  totalRows: number;
  skippedEmptyRows: number;
  formulaCellCount: number;
  previewRows: ImportPreviewRow[];
}

export const IMPORT_FIELD_LABELS: Record<ImportTargetField, string> = {
  fullName: "Nom complet",
  firstName: "Prénom",
  lastName: "Nom",
  phone: "Téléphone",
  email: "E-mail",
  planName: "Formule",
  endDate: "Date de fin",
};

export const IMPORT_CELL_ERROR_LABELS: Record<ImportCellErrorCode, string> = {
  NAME_TOO_LONG: "Nom trop long (200 caractères max)",
  INVALID_PHONE: "Téléphone invalide",
  INVALID_EMAIL: "E-mail invalide",
  UNCLEAR_DATE: "Date ambiguë ou invalide",
};

const IMPORT_ERROR_MESSAGES: Record<string, string> = {
  IMPORT_FILE_TOO_LARGE: "Ce fichier dépasse la limite de 5 Mo. Réduisez sa taille ou découpez-le.",
  IMPORT_FILE_EMPTY: "Ce fichier est vide ou ne contient aucune ligne de membres.",
  IMPORT_FILE_UNSUPPORTED_TYPE: "Format non pris en charge. Utilisez un fichier CSV, XLSX ou XLS.",
  IMPORT_FILE_DAMAGED: "Ce fichier est endommagé ou illisible. Enregistrez-le de nouveau depuis Excel puis réessayez.",
  IMPORT_FILE_PASSWORD_PROTECTED: "Ce fichier est protégé par un mot de passe. Retirez le mot de passe avant de l’importer.",
  IMPORT_FILE_UNPACKED_TOO_LARGE: "Ce fichier est trop volumineux une fois ouvert et a été refusé par sécurité.",
  IMPORT_FILE_TOO_MANY_ROWS: "Ce fichier dépasse la limite de 2 000 lignes. Découpez-le en plusieurs fichiers.",
  IMPORT_FILE_TIMEOUT: "La lecture de ce fichier a pris trop de temps. Essayez avec un fichier plus léger.",
  ORGANIZATION_NOT_ACTIVE: "Cette salle n’est pas active et ne peut pas importer de membres.",
  FORBIDDEN: "Seul le propriétaire de la salle peut importer des membres.",
  NOT_FOUND: "Le site sélectionné est introuvable pour cette salle.",
};

export function importErrorMessage(code: string | undefined): string {
  if (code && Object.hasOwn(IMPORT_ERROR_MESSAGES, code)) {
    return IMPORT_ERROR_MESSAGES[code] ?? "Impossible de lire ce fichier pour le moment.";
  }
  return "Impossible de lire ce fichier pour le moment. Vérifiez le format et réessayez.";
}

const VALID_FIELD_SET = new Set<string>(IMPORT_TARGET_FIELDS);
const VALID_FILE_TYPES = new Set<string>(["csv", "xlsx", "xls"]);
const VALID_CELL_ERRORS = new Set<string>(["NAME_TOO_LONG", "INVALID_PHONE", "INVALID_EMAIL", "UNCLEAR_DATE"]);

export function validateImportInspectResponse(value: unknown): MemberImportInspectResult | null {
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (typeof obj.siteId !== "string" || typeof obj.selectedSheet !== "string") return null;
  if (typeof obj.fileType !== "string" || !VALID_FILE_TYPES.has(obj.fileType)) return null;
  if (!Array.isArray(obj.sheets) || !obj.sheets.every((s) => typeof s === "string")) return null;
  if (!Array.isArray(obj.headers) || !obj.headers.every((h) => typeof h === "string")) return null;
  if (!Array.isArray(obj.suggestedMapping) || obj.suggestedMapping.length !== obj.headers.length) return null;
  for (const item of obj.suggestedMapping) {
    if (item !== null && (typeof item !== "string" || !VALID_FIELD_SET.has(item))) return null;
  }
  if (
    typeof obj.totalRows !== "number" ||
    typeof obj.skippedEmptyRows !== "number" ||
    typeof obj.formulaCellCount !== "number"
  ) {
    return null;
  }
  if (!Array.isArray(obj.previewRows)) return null;
  for (const row of obj.previewRows) {
    if (!row || typeof row !== "object") return null;
    const r = row as Record<string, unknown>;
    if (typeof r.rowNumber !== "number" || typeof r.hasFormula !== "boolean") return null;
    if (!Array.isArray(r.cells) || !r.cells.every((c) => typeof c === "string")) return null;
    if (!r.normalized || typeof r.normalized !== "object") return null;
    if (!Array.isArray(r.errors)) return null;
    for (const err of r.errors) {
      if (!err || typeof err !== "object") return null;
      const e = err as Record<string, unknown>;
      if (
        typeof e.field !== "string" ||
        !VALID_FIELD_SET.has(e.field) ||
        typeof e.code !== "string" ||
        !VALID_CELL_ERRORS.has(e.code)
      ) {
        return null;
      }
    }
  }
  return obj as unknown as MemberImportInspectResult;
}

export function normalizeClientPhone(value: string): string | null {
  const text = value.trim().replace(/[ \u00a0\u202f.-]/g, "");
  const compact = text.replace(/[()]/g, "");
  if (!/^\+?[0-9]+$/.test(compact) || /^00[5-7][0-9]{8}$/.test(compact)) return null;
  const num = compact.replace(/^00/, "+").replace(/^\+(3[123]|4[149])0/, "+$1");
  const moroccan = /^(?:\+?2120?|0)?([5-7][0-9]{8})$/.exec(num);
  if (moroccan) return `+212${moroccan[1]}`;
  if (text.includes("(0)") && !/^\+(?:3[123]|4[149])/.test(num)) return null;
  return /^\+(?!212|(?:3[123]|4[149])0)[1-9][0-9]{7,14}$/.test(num) ? num : null;
}

function isValidIsoDate(iso: string): boolean {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(iso) || iso.startsWith("0000")) return false;
  const parsed = new Date(`${iso}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso;
}

export function normalizeClientDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(trimmed)) {
    return isValidIsoDate(trimmed) ? trimmed : null;
  }
  const fr = /^([0-9]{1,2})\/([0-9]{1,2})\/([0-9]{4})$/.exec(trimmed);
  if (fr) {
    const iso = `${fr[3] ?? ""}-${(fr[2] ?? "").padStart(2, "0")}-${(fr[1] ?? "").padStart(2, "0")}`;
    return isValidIsoDate(iso) ? iso : null;
  }
  return null;
}

function isValidClientEmail(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 255 || !/^[\x21-\x7e]+$/.test(trimmed)) return null;
  const parts = trimmed.split("@");
  if (parts.length !== 2) return null;
  const [local = "", domain = ""] = parts;
  if (!local || local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    return null;
  }
  const labels = domain.split(".");
  if (labels.length < 2 || labels.some((l) => !l || l.length > 63 || !/^[a-zA-Z0-9-]+$/.test(l) || l.startsWith("-") || l.endsWith("-"))) {
    return null;
  }
  return `${local}@${domain.toLowerCase()}`;
}

export function buildMappedPreviewRows(
  rows: readonly ImportPreviewRow[],
  mapping: ReadonlyArray<ImportTargetField | null>,
): ImportPreviewRow[] {
  return rows.map((row) => {
    const values: Partial<Record<ImportTargetField, string>> = {};
    const errors: ImportCellError[] = [];
    row.cells.forEach((cell, idx) => {
      const field = mapping[idx];
      if (!field || !cell.trim()) return;
      if (values[field] === undefined) values[field] = cell.trim();
    });

    const fullName = values.fullName
      ? values.fullName
      : [values.firstName, values.lastName].filter(Boolean).join(" ") || null;
    if (fullName && fullName.length > 200) {
      errors.push({ field: "fullName", code: "NAME_TOO_LONG" });
    }

    let phone: string | null = null;
    if (values.phone) {
      const parsed = normalizeClientPhone(values.phone);
      if (parsed) phone = parsed;
      else errors.push({ field: "phone", code: "INVALID_PHONE" });
    }

    let email: string | null = null;
    if (values.email) {
      const parsed = isValidClientEmail(values.email);
      if (parsed) email = parsed;
      else errors.push({ field: "email", code: "INVALID_EMAIL" });
    }

    let endDate: string | null = null;
    if (values.endDate) {
      const parsed = normalizeClientDate(values.endDate);
      if (parsed) endDate = parsed;
      else errors.push({ field: "endDate", code: "UNCLEAR_DATE" });
    }

    return {
      rowNumber: row.rowNumber,
      cells: row.cells,
      normalized: {
        fullName,
        phone,
        email,
        planName: values.planName ?? null,
        endDate,
      },
      errors,
      hasFormula: row.hasFormula,
    };
  });
}

export function hasRequiredNameMapping(mapping: ReadonlyArray<ImportTargetField | null>): boolean {
  return mapping.includes("fullName") || (mapping.includes("firstName") && mapping.includes("lastName"));
}
