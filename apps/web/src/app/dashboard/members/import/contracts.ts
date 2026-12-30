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
  NOT_FOUND: "Le site ou le brouillon est introuvable pour cette salle.",
  IMPORT_DRAFT_EXPIRED: "Ce brouillon a expiré. Le fichier et ses lignes ont été supprimés. Importez de nouveau votre fichier.",
  IMPORT_DRAFT_CANCELLED: "Ce brouillon a été annulé et supprimé. Aucun membre n’a été enregistré.",
  IMPORT_DRAFT_NOT_EDITABLE: "Ce brouillon n’est plus modifiable : un import a déjà commencé ou il a été annulé.",
  IMPORT_SELECTION_EMPTY: "Sélectionnez au moins une ligne prête à importer.",
  IMPORT_SELECTION_LIMIT_REACHED: "Trop de lignes sélectionnées : choisissez au plus autant de lignes que de places disponibles.",
  IMPORT_UNDO_EXPIRED: "Le délai de 24 heures pour annuler cet import est dépassé.",
  BUSINESS_CONFLICT: "L’opération est impossible pour le moment. Actualisez le résultat puis réessayez.",
  INVALID_MEMBER_PHONE: "Téléphone invalide. Saisissez un numéro marocain ou international valide.",
  INVALID_MEMBER_EMAIL: "E-mail invalide. Vérifiez l’adresse saisie.",
  VALIDATION_ERROR: "Certaines valeurs sont invalides. Vérifiez la ligne puis réessayez.",
};

export function importErrorMessage(code: string | undefined): string {
  if (code && Object.hasOwn(IMPORT_ERROR_MESSAGES, code)) {
    return IMPORT_ERROR_MESSAGES[code] ?? "Impossible de lire ce fichier pour le moment.";
  }
  return "Impossible de lire ce fichier pour le moment. Vérifiez le format et réessayez.";
}

export function importDraftErrorMessage(code: string | undefined): string {
  if (code && Object.hasOwn(IMPORT_ERROR_MESSAGES, code)) {
    return IMPORT_ERROR_MESSAGES[code] ?? "Impossible de traiter le brouillon pour le moment.";
  }
  if (code === "SERVICE_UNAVAILABLE") {
    return "Le service est momentanément indisponible. Réessayez dans quelques instants.";
  }
  return "Impossible de traiter le brouillon pour le moment. Vérifiez la connexion puis réessayez.";
}

export function importDraftErrorCode(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const code = (payload as Record<string, unknown>).code;
  return typeof code === "string" ? code : undefined;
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

export type ImportDraftRowErrorCode =
  | ImportCellErrorCode
  | "NAME_REQUIRED"
  | "PLAN_NAME_TOO_LONG" | "PLAN_REQUIRED";

export interface ImportDraftRowError {
  field: ImportTargetField;
  code: ImportDraftRowErrorCode;
}

const IMPORT_DRAFT_ROW_ERROR_LABELS: Record<ImportDraftRowErrorCode, string> = {
  NAME_TOO_LONG: "Nom trop long (200 caractères max)",
  INVALID_PHONE: "Téléphone invalide",
  INVALID_EMAIL: "E-mail invalide",
  UNCLEAR_DATE: "Date ambiguë ou invalide",
  NAME_REQUIRED: "Nom manquant",
  PLAN_NAME_TOO_LONG: "Formule trop longue (150 caractères max)",
  PLAN_REQUIRED: "Indiquez une formule active unique ou retirez la date de fin.",
};

export function importDraftRowErrorLabel(error: ImportDraftRowError): string {
  return `${IMPORT_FIELD_LABELS[error.field]} : ${IMPORT_DRAFT_ROW_ERROR_LABELS[error.code]}`;
}

export type ImportDraftRowState = "ready" | "duplicate" | "error" | "skipped";
export type ImportDraftStatus = "draft" | "importing" | "imported" | "cancelled" | "expired";

export interface ImportDraftMemberMatch {
  kind: "member";
  id: string;
  memberCode: string;
  fullName: string;
  firstName: string;
  lastName: string;
  siteId: string;
  siteName: string;
  samePhone: boolean;
  sameName: boolean;
  archived: boolean;
  membershipEndDate: string | null;
}

export interface ImportDraftRowMatch {
  kind: "row";
  rowNumber: number;
  fullName: string | null;
  phone: string | null;
  samePhone: boolean;
  sameName: boolean;
}

export type ImportDraftDuplicateMatch = ImportDraftMemberMatch | ImportDraftRowMatch;

export interface ImportDraftRow {
  rowNumber: number;
  fullName: string | null;
  phone: string | null;
  unreadablePhone: string | null;
  email: string | null;
  unreadableEmail: string | null;
  planName: string | null;
  endDate: string | null;
  unreadableEndDate: string | null;
  state: ImportDraftRowState;
  errorCodes: ImportDraftRowError[];
  duplicateMatches: ImportDraftDuplicateMatch[];
  selected: boolean;
  wasCorrected: boolean;
}

export interface ImportDraftCounts {
  total: number;
  ready: number;
  duplicate: number;
  error: number;
  skipped: number;
  corrected: number;
  selected: number;
}

export interface ImportDraftFreePlaces {
  memberLimit: number | null;
  membersUsed: number;
  freePlaces: number | null;
}

export interface ImportDraftSummary {
  id: string;
  siteId: string;
  siteName: string;
  status: ImportDraftStatus;
  totalRows: number;
  counts: ImportDraftCounts;
  savedOnPurpose: boolean;
  prepared: boolean;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ImportDraftList {
  items: ImportDraftSummary[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  teamCanPrepare: boolean;
}

export interface ImportDraftPage {
  items: ImportDraftRow[];
  page: number;
  pageSize: number;
  totalFiltered: number;
  totalPages: number;
  hasMore: boolean;
}

export interface ImportDraftDetail extends ImportDraftSummary {
  freePlaces: ImportDraftFreePlaces;
  selectedRowNumbers: number[];
  rows: ImportDraftPage;
}

export interface ImportDraftCreated extends ImportDraftSummary {
  freePlaces: ImportDraftFreePlaces;
  allReadySelected: boolean;
}

export interface ImportDraftRowPatchResult {
  row: ImportDraftRow;
  affected: ImportDraftRow[];
  counts: ImportDraftCounts;
  freePlaces: ImportDraftFreePlaces;
  newlyReadyUnselected: number[];
}

export interface ImportDraftSelectionResult {
  counts: ImportDraftCounts;
  freePlaces: ImportDraftFreePlaces;
  selectedRowNumbers: number[];
}

export interface ImportDraftSaved extends ImportDraftSummary {
  freePlaces: ImportDraftFreePlaces;
}

export interface ImportDraftCancelResult {
  draftId: string;
  counts: ImportDraftCounts;
}

export type MemberImportResultStatus = "importing" | "imported";
export type MemberImportBlockedReason =
  | "ORGANIZATION_NOT_ACTIVE"
  | "MEMBER_LIMIT_REACHED"
  | "IMPORT_EXPIRED";

export interface MemberImportResultCounts {
  imported: number;
  refused: number;
  skipped: number;
  waiting: number;
}

export type MemberImportUndoState = "none" | "available" | "started" | "done";
export type MemberImportUndoReason = "payment" | "archive" | "move" | "message" | "group" | "edit";

export const MEMBER_IMPORT_UNDO_REASON_LABELS: Record<MemberImportUndoReason, string> = {
  payment: "Paiement ou abonnement ajouté",
  archive: "Archivé",
  move: "Changé de site",
  message: "Message envoyé",
  group: "Modifié par une action de groupe",
  edit: "Modifié",
};

const MEMBER_IMPORT_UNDO_REASONS = Object.keys(MEMBER_IMPORT_UNDO_REASON_LABELS) as MemberImportUndoReason[];

export interface MemberImportUndo {
  state: MemberImportUndoState;
  availableUntil: string | null;
  removed: number;
  kept: number;
}

export interface MemberImportUndoMember {
  memberCode: number;
  fullName: string;
  savedAt: string;
  reason: MemberImportUndoReason | null;
}

export interface MemberImportUndoPreview {
  state: "available" | "started" | "done";
  removable: number;
  kept: number;
  keptByReason: Record<MemberImportUndoReason, number>;
  members: MemberImportUndoMember[];
  hasMore: boolean;
}

export interface MemberImportResult {
  draftId: string;
  siteId: string;
  siteName: string;
  status: MemberImportResultStatus;
  running: boolean;
  canContinue: boolean;
  blockedReason: MemberImportBlockedReason | null;
  undo?: MemberImportUndo;
  confirmedAt: string;
  expiresAt: string;
  expired: boolean;
  previewCounts: ImportDraftCounts;
  counts: MemberImportResultCounts;
  freePlaces: ImportDraftFreePlaces;
  refusedCsvAvailable: boolean;
}

export interface ImportDraftRowPatch {
  fullName?: string | null;
  phone?: string | null;
  email?: string | null;
  planName?: string | null;
  endDate?: string | null;
  skipped?: boolean;
}

const DRAFT_STATUSES = new Set<string>(["draft", "importing", "imported", "cancelled", "expired"]);
const IMPORT_RESULT_STATUSES = new Set<string>(["importing", "imported"]);
const IMPORT_BLOCKED_REASONS = new Set<string>([
  "ORGANIZATION_NOT_ACTIVE",
  "MEMBER_LIMIT_REACHED",
  "IMPORT_EXPIRED",
]);
const ROW_STATES = new Set<string>(["ready", "duplicate", "error", "skipped"]);
const ROW_ERROR_CODES = new Set<string>(Object.keys(IMPORT_DRAFT_ROW_ERROR_LABELS));
const DRAFT_ROW_ERROR_FIELDS = new Set<string>(IMPORT_TARGET_FIELDS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isText(value: unknown): value is string {
  return typeof value === "string";
}

function isNullableText(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isIsoInstant(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value);
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isDraftStatus(value: unknown): value is ImportDraftStatus {
  return typeof value === "string" && DRAFT_STATUSES.has(value);
}

function isDraftRowState(value: unknown): value is ImportDraftRowState {
  return typeof value === "string" && ROW_STATES.has(value);
}

function isDraftRowErrorField(value: unknown): value is ImportTargetField {
  return typeof value === "string" && DRAFT_ROW_ERROR_FIELDS.has(value);
}

function isDraftRowErrorCode(value: unknown): value is ImportDraftRowErrorCode {
  return typeof value === "string" && ROW_ERROR_CODES.has(value);
}

function parseDraftCounts(value: unknown): ImportDraftCounts | null {
  if (!isRecord(value)) return null;
  const { total, ready, duplicate, error, skipped, corrected, selected } = value;
  if (!isCount(total) || !isCount(ready) || !isCount(duplicate) || !isCount(error)
    || !isCount(skipped) || !isCount(corrected) || !isCount(selected)) return null;
  return { total, ready, duplicate, error, skipped, corrected, selected };
}

function parseDraftFreePlaces(value: unknown): ImportDraftFreePlaces | null {
  if (!isRecord(value)) return null;
  const { memberLimit, membersUsed, freePlaces } = value;
  if (memberLimit !== null && !isCount(memberLimit)) return null;
  if (!isCount(membersUsed)) return null;
  if (freePlaces !== null && !isCount(freePlaces)) return null;
  return { memberLimit, membersUsed, freePlaces };
}

const UNDO_STATES = new Set<string>(["none", "available", "started", "done"]);
const UNDO_PREVIEW_STATES = new Set<string>(["available", "started", "done"]);
const UNDO_REASON_SET = new Set<string>(MEMBER_IMPORT_UNDO_REASONS);

function isUndoReason(value: unknown): value is MemberImportUndoReason {
  return typeof value === "string" && UNDO_REASON_SET.has(value);
}

function parseUndo(value: unknown): MemberImportUndo | null {
  if (!isRecord(value)) return null;
  const { state, availableUntil, removed, kept } = value;
  if (typeof state !== "string" || !UNDO_STATES.has(state)) return null;
  if (availableUntil !== null && !isIsoInstant(availableUntil)) return null;
  if (!isCount(removed) || !isCount(kept) || removed > 2000 || kept > 2000) return null;
  if (state === "available" && availableUntil === null) return null;
  if ((state === "none" || state === "done") && availableUntil !== null) return null;
  return {
    state: state as MemberImportUndoState,
    availableUntil,
    removed,
    kept,
  };
}

function parseUndoMember(value: unknown): MemberImportUndoMember | null {
  if (!isRecord(value)) return null;
  const { memberCode, fullName, savedAt, reason } = value;
  if (!isCount(memberCode) || memberCode < 1 || !isText(fullName) || !fullName.trim()
    || !isIsoInstant(savedAt) || (reason !== null && !isUndoReason(reason))) return null;
  return { memberCode, fullName, savedAt, reason };
}

export function validateMemberImportUndoPreview(value: unknown): MemberImportUndoPreview | null {
  if (!isRecord(value)) return null;
  const { state, removable, kept, keptByReason, members, hasMore } = value;
  if (typeof state !== "string" || !UNDO_PREVIEW_STATES.has(state)) return null;
  if (!isCount(removable) || !isCount(kept) || removable > 2000 || kept > 2000) return null;
  if (!isRecord(keptByReason)
    || Object.keys(keptByReason).length !== MEMBER_IMPORT_UNDO_REASONS.length) return null;
  const counts = {} as Record<MemberImportUndoReason, number>;
  for (const reason of MEMBER_IMPORT_UNDO_REASONS) {
    const count = keptByReason[reason];
    if (!isCount(count) || count > 2000) return null;
    counts[reason] = count;
  }
  if (!Array.isArray(members) || members.length > 50 || typeof hasMore !== "boolean") return null;
  const parsedMembers: MemberImportUndoMember[] = [];
  for (const member of members) {
    const parsed = parseUndoMember(member);
    if (!parsed) return null;
    parsedMembers.push(parsed);
  }
  return {
    state: state as MemberImportUndoPreview["state"],
    removable,
    kept,
    keptByReason: counts,
    members: parsedMembers,
    hasMore,
  };
}

export function validateMemberImportResult(value: unknown): MemberImportResult | null {
  if (!isRecord(value)) return null;
  const {
    draftId, siteId, siteName, status, running, canContinue, blockedReason,
    confirmedAt, expiresAt, expired, refusedCsvAvailable,
  } = value;
  if (!isUuid(draftId) || !isUuid(siteId) || !isText(siteName)) return null;
  if (typeof status !== "string" || !IMPORT_RESULT_STATUSES.has(status)) return null;
  if (typeof running !== "boolean" || typeof canContinue !== "boolean"
    || typeof expired !== "boolean" || typeof refusedCsvAvailable !== "boolean") return null;
  if (blockedReason !== null && (typeof blockedReason !== "string" || !IMPORT_BLOCKED_REASONS.has(blockedReason))) return null;
  let undo: MemberImportUndo | undefined;
  if (value.undo !== undefined) {
    const parsed = parseUndo(value.undo);
    if (!parsed) return null;
    undo = parsed;
  }
  if (!isIsoInstant(confirmedAt) || !isIsoInstant(expiresAt)) return null;
  const previewCounts = parseDraftCounts(value.previewCounts);
  const freePlaces = parseDraftFreePlaces(value.freePlaces);
  if (!previewCounts || !freePlaces) return null;
  if (!isRecord(value.counts)) return null;
  const { imported, refused, skipped, waiting } = value.counts;
  if (!isCount(imported) || !isCount(refused) || !isCount(skipped) || !isCount(waiting)) return null;
  if (imported > 2000 || refused > 2000 || skipped > 2000 || waiting > 2000) return null;
  return {
    draftId,
    siteId,
    siteName,
    status: status as MemberImportResultStatus,
    running,
    canContinue,
    blockedReason: blockedReason as MemberImportBlockedReason | null,
    ...(undo ? { undo } : {}),
    confirmedAt,
    expiresAt,
    expired,
    previewCounts,
    counts: { imported, refused, skipped, waiting },
    freePlaces,
    refusedCsvAvailable,
  };
}

function parseDraftSummary(value: unknown): ImportDraftSummary | null {
  if (!isRecord(value)) return null;
  const { id, siteId, siteName, status, totalRows, savedOnPurpose, expiresAt, createdAt, updatedAt } = value;
  if (!isUuid(id) || !isUuid(siteId) || !isText(siteName)) return null;
  if (!isDraftStatus(status)) return null;
  if (!isCount(totalRows) || totalRows < 1 || totalRows > 2000) return null;
  const counts = parseDraftCounts(value.counts);
  if (!counts || typeof savedOnPurpose !== "boolean") return null;
  if (!isIsoInstant(expiresAt) || !isIsoInstant(createdAt) || !isIsoInstant(updatedAt)) return null;
  return {
    id, siteId, siteName, status, totalRows, counts, savedOnPurpose, prepared: value.prepared === true, expiresAt, createdAt, updatedAt,
  };
}

function parseRowErrors(value: unknown): ImportDraftRowError[] | null {
  if (!Array.isArray(value)) return null;
  const errors: ImportDraftRowError[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || !isDraftRowErrorField(entry.field) || !isDraftRowErrorCode(entry.code)) return null;
    errors.push({ field: entry.field, code: entry.code });
  }
  return errors;
}

function parseDuplicateMatches(value: unknown): ImportDraftDuplicateMatch[] | null {
  if (!Array.isArray(value)) return null;
  const matches: ImportDraftDuplicateMatch[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    if (entry.kind === "member") {
      if (!isUuid(entry.id) || !isText(entry.memberCode) || !isText(entry.fullName) || !isText(entry.firstName)
        || !isText(entry.lastName) || !isUuid(entry.siteId) || !isText(entry.siteName)
        || typeof entry.samePhone !== "boolean" || typeof entry.sameName !== "boolean" || typeof entry.archived !== "boolean"
        || !isNullableText(entry.membershipEndDate)) return null;
      matches.push({
        kind: "member", id: entry.id, memberCode: entry.memberCode, fullName: entry.fullName,
        firstName: entry.firstName, lastName: entry.lastName, siteId: entry.siteId, siteName: entry.siteName,
        samePhone: entry.samePhone, sameName: entry.sameName, archived: entry.archived,
        membershipEndDate: entry.membershipEndDate,
      });
    } else if (entry.kind === "row") {
      if (!isCount(entry.rowNumber) || entry.rowNumber < 2 || !isNullableText(entry.fullName)
        || !isNullableText(entry.phone) || typeof entry.samePhone !== "boolean" || typeof entry.sameName !== "boolean") return null;
      matches.push({
        kind: "row", rowNumber: entry.rowNumber, fullName: entry.fullName, phone: entry.phone,
        samePhone: entry.samePhone, sameName: entry.sameName,
      });
    } else return null;
  }
  return matches;
}

function parseRowNumberList(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const rows: number[] = [];
  for (const rowNumber of value) {
    if (!isCount(rowNumber) || rowNumber < 2) return null;
    rows.push(rowNumber);
  }
  return rows;
}

function parseDraftRow(value: unknown): ImportDraftRow | null {
  if (!isRecord(value)) return null;
  if (!isCount(value.rowNumber) || value.rowNumber < 2) return null;
  if (!isNullableText(value.fullName) || !isNullableText(value.phone) || !isNullableText(value.email)
    || !isNullableText(value.unreadablePhone) || !isNullableText(value.unreadableEmail)
    || !isNullableText(value.planName) || !isNullableText(value.endDate)
    || !isNullableText(value.unreadableEndDate)) return null;
  if (!isDraftRowState(value.state)) return null;
  const errorCodes = parseRowErrors(value.errorCodes);
  const duplicateMatches = parseDuplicateMatches(value.duplicateMatches);
  if (!errorCodes || !duplicateMatches || typeof value.selected !== "boolean" || typeof value.wasCorrected !== "boolean") return null;
  return {
    rowNumber: value.rowNumber,
    fullName: value.fullName,
    phone: value.phone,
    unreadablePhone: value.unreadablePhone,
    email: value.email,
    unreadableEmail: value.unreadableEmail,
    planName: value.planName,
    endDate: value.endDate,
    unreadableEndDate: value.unreadableEndDate,
    state: value.state,
    errorCodes,
    duplicateMatches,
    selected: value.selected,
    wasCorrected: value.wasCorrected,
  };
}

function parseDraftRows(value: unknown): ImportDraftRow[] | null {
  if (!Array.isArray(value)) return null;
  const rows: ImportDraftRow[] = [];
  for (const entry of value) {
    const row = parseDraftRow(entry);
    if (!row) return null;
    rows.push(row);
  }
  return rows;
}

export function validateImportDraftList(value: unknown): ImportDraftList | null {
  if (!isRecord(value)) return null;
  if (!Array.isArray(value.items) || !isCount(value.page) || value.page < 1
    || !isCount(value.pageSize) || value.pageSize < 1 || !isCount(value.total) || typeof value.hasMore !== "boolean") return null;
  const items: ImportDraftSummary[] = [];
  for (const entry of value.items) {
    const summary = parseDraftSummary(entry);
    if (!summary) return null;
    items.push(summary);
  }
  return {
    items, page: value.page, pageSize: value.pageSize, total: value.total, hasMore: value.hasMore,
    teamCanPrepare: value.teamCanPrepare === true,
  };
}

export function validateImportDraftDetail(value: unknown): ImportDraftDetail | null {
  const summary = parseDraftSummary(value);
  if (!summary || !isRecord(value)) return null;
  const freePlaces = parseDraftFreePlaces(value.freePlaces);
  if (!freePlaces || !isRecord(value.rows) || !Array.isArray(value.selectedRowNumbers)) return null;
  const rows = value.rows;
  const items = parseDraftRows(rows.items);
  if (!items || !isCount(rows.page) || rows.page < 1 || !isCount(rows.pageSize) || rows.pageSize < 1
    || !isCount(rows.totalFiltered) || !isCount(rows.totalPages) || typeof rows.hasMore !== "boolean") return null;
  const selectedRowNumbers = parseRowNumberList(value.selectedRowNumbers);
  if (!selectedRowNumbers) return null;
  return {
    ...summary,
    freePlaces,
    selectedRowNumbers,
    rows: {
      items,
      page: rows.page,
      pageSize: rows.pageSize,
      totalFiltered: rows.totalFiltered,
      totalPages: rows.totalPages,
      hasMore: rows.hasMore,
    },
  };
}

export function validateImportDraftCreated(value: unknown): ImportDraftCreated | null {
  const summary = parseDraftSummary(value);
  if (!summary || !isRecord(value)) return null;
  const freePlaces = parseDraftFreePlaces(value.freePlaces);
  if (!freePlaces || typeof value.allReadySelected !== "boolean") return null;
  return { ...summary, freePlaces, allReadySelected: value.allReadySelected };
}

export function validateImportDraftRowPatchResult(value: unknown): ImportDraftRowPatchResult | null {
  if (!isRecord(value)) return null;
  const row = parseDraftRow(value.row);
  const affected = parseDraftRows(value.affected);
  const counts = parseDraftCounts(value.counts);
  const freePlaces = parseDraftFreePlaces(value.freePlaces);
  const newlyReadyUnselected = parseRowNumberList(value.newlyReadyUnselected);
  if (!row || !affected || !counts || !freePlaces || !newlyReadyUnselected) return null;
  return { row, affected, counts, freePlaces, newlyReadyUnselected };
}

export function validateImportDraftSelectionResult(value: unknown): ImportDraftSelectionResult | null {
  if (!isRecord(value)) return null;
  const counts = parseDraftCounts(value.counts);
  const freePlaces = parseDraftFreePlaces(value.freePlaces);
  const selectedRowNumbers = parseRowNumberList(value.selectedRowNumbers);
  if (!counts || !freePlaces || !selectedRowNumbers) return null;
  return { counts, freePlaces, selectedRowNumbers };
}

export function validateImportDraftSaved(value: unknown): ImportDraftSaved | null {
  const summary = parseDraftSummary(value);
  if (!summary || !isRecord(value)) return null;
  const freePlaces = parseDraftFreePlaces(value.freePlaces);
  if (!freePlaces) return null;
  return { ...summary, freePlaces };
}

export function validateImportDraftCancelResult(value: unknown): ImportDraftCancelResult | null {
  if (!isRecord(value) || !isUuid(value.draftId)) return null;
  const counts = parseDraftCounts(value.counts);
  if (!counts) return null;
  return { draftId: value.draftId, counts };
}

export const IMPORT_DRAFT_ROW_STATE_LABELS: Record<ImportDraftRowState, string> = {
  ready: "Prête",
  duplicate: "Doublon possible",
  error: "À corriger",
  skipped: "Ignorée",
};

export function importDraftSelectionMessage(detail: Pick<ImportDraftDetail, "freePlaces" | "counts">): string {
  const { freePlaces, counts } = detail;
  if (freePlaces.freePlaces === null) {
    return "Votre formule n’a pas de limite de places : toutes les lignes prêtes sont sélectionnées.";
  }
  if (counts.ready <= freePlaces.freePlaces) {
    return `Il reste ${freePlaces.freePlaces} place${freePlaces.freePlaces > 1 ? "s" : ""} disponible${freePlaces.freePlaces > 1 ? "s" : ""} : toutes les lignes prêtes sont sélectionnées.`;
  }
  return `Il reste ${freePlaces.freePlaces} place${freePlaces.freePlaces > 1 ? "s" : ""} pour ${counts.ready} lignes prêtes. Choisissez au plus ${freePlaces.freePlaces} ligne${freePlaces.freePlaces > 1 ? "s" : ""} à importer : les autres resteront dans le brouillon et ne seront pas coupées automatiquement.`;
}
