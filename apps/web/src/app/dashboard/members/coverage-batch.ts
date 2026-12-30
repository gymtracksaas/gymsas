import type { CustomerFailure, ResponseValidator } from "@/lib/api/customer-api";
import { validCalendarDate } from "../../../lib/api/timestamp.ts";
import { formatSiteDate } from "../../../lib/format.ts";
import { parseMemberCode } from "../../../lib/member-code.ts";

export const MAX_COVERAGE_BATCH = 500;
export const COVERAGE_SELECTION_LIMIT_MESSAGE = "Vous pouvez sélectionner au maximum 500 membres.";
export const COVERAGE_UNCERTAIN_MESSAGE =
  "Nous n’avons pas pu confirmer la demande. Choisissez « Vérifier le résultat » : la même demande n’est enregistrée qu’une seule fois.";
export const COVERAGE_CHANGED_MESSAGE = "La liste a changé. Vérifiez avant de confirmer.";
export const COVERAGE_DISCLAIMER =
  "Ces membres seront marqués comme déjà payés en dehors de GymTrack. Aucun paiement ni impayé n’est créé.";

export interface CoverageBatchFilter {
  q?: string;
  siteId?: string;
  status?: "active" | "inactive";
  coverage?: "none";
}

interface CoverageProtectedMember {
  id: string;
  memberCode: string;
  fullName: string;
  siteId: string;
  reason: "archived" | "inactive" | "covered";
  coveredUntil: string | null;
}

export interface CoveragePreview {
  selected: number;
  change: string[];
  protected: CoverageProtectedMember[];
  missing: number;
  plan: { id: string; name: string };
  endDate: string;
}

export type CoverageAssignResult =
  | { state: "assigned"; count: number }
  | { state: "changed"; change: string[]; protected: CoverageProtectedMember[]; missing: number };

export type CoveragePreviewActionResult =
  | { ok: true; preview: CoveragePreview }
  | { ok: false; message: string; code?: string };

export type CoverageAssignActionResult =
  | { ok: true; result: CoverageAssignResult }
  | { ok: false; message: string; outcomeUnknown?: true; code?: string };

export type CoverageSelectionRequest =
  | { memberIds: string[] }
  | { filter: CoverageBatchFilter };

export type CoverageSelection =
  | { kind: "members"; members: Map<string, string> }
  | { kind: "filter"; filter: CoverageBatchFilter };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_FULL_NAME = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(): never {
  throw new Error("Invalid coverage batch response");
}

function integerInRange(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) invalid();
  return value;
}

function uuidList(value: unknown, maximum: number): string[] {
  if (!Array.isArray(value) || value.length > maximum) invalid();
  const ids = value.map((entry) => {
    if (typeof entry !== "string" || !UUID.test(entry)) invalid();
    return entry;
  });
  if (new Set(ids).size !== ids.length) invalid();
  return ids;
}

function protectedMember(value: unknown): CoverageProtectedMember {
  if (!isRecord(value)) invalid();
  const id = value.id;
  if (typeof id !== "string" || !UUID.test(id)) invalid();
  const memberCode = parseMemberCode(value.memberCode);
  if (memberCode === null) invalid();
  const fullName = value.fullName;
  if (typeof fullName !== "string" || !fullName.trim() || fullName.length > MAX_FULL_NAME) invalid();
  const siteId = value.siteId;
  if (typeof siteId !== "string" || !UUID.test(siteId)) invalid();
  const reason = value.reason;
  if (reason !== "archived" && reason !== "inactive" && reason !== "covered") invalid();
  const coveredUntil = value.coveredUntil;
  if (coveredUntil !== null && !validCalendarDate(coveredUntil)) invalid();
  return { id, memberCode, fullName, siteId, reason, coveredUntil };
}

function protectedList(value: unknown): CoverageProtectedMember[] {
  if (!Array.isArray(value) || value.length > MAX_COVERAGE_BATCH) invalid();
  return value.map(protectedMember);
}

function parseCoveragePreview(value: unknown): CoveragePreview {
  if (!isRecord(value)) invalid();
  const selected = integerInRange(value.selected, 1, MAX_COVERAGE_BATCH);
  const change = uuidList(value.change, MAX_COVERAGE_BATCH);
  const protectedMembers = protectedList(value.protected);
  const missing = integerInRange(value.missing, 0, MAX_COVERAGE_BATCH);
  if (change.length + protectedMembers.length + missing !== selected) invalid();
  if (!isRecord(value.plan)) invalid();
  const planId = value.plan.id;
  const planName = value.plan.name;
  if (typeof planId !== "string" || !UUID.test(planId) || typeof planName !== "string" || !planName.trim()) invalid();
  if (!validCalendarDate(value.endDate)) invalid();
  return {
    selected,
    change,
    protected: protectedMembers,
    missing,
    plan: { id: planId, name: planName },
    endDate: value.endDate,
  };
}

function parseCoverageAssignResult(value: unknown): CoverageAssignResult {
  if (!isRecord(value)) invalid();
  if (value.state === "assigned") {
    return { state: "assigned", count: integerInRange(value.count, 1, MAX_COVERAGE_BATCH) };
  }
  if (value.state === "changed") {
    const change = uuidList(value.change, MAX_COVERAGE_BATCH);
    const protectedMembers = protectedList(value.protected);
    const missing = integerInRange(value.missing, 0, MAX_COVERAGE_BATCH);
    return { state: "changed", change, protected: protectedMembers, missing };
  }
  return invalid();
}

export const coveragePreviewValidator: ResponseValidator<CoveragePreview> = parseCoveragePreview;
export const coverageAssignValidator: ResponseValidator<CoverageAssignResult> = parseCoverageAssignResult;

function parseCoverageFilter(value: unknown): CoverageBatchFilter | null {
  if (!isRecord(value)) return null;
  if (Object.keys(value).some((key) => !["q", "siteId", "status", "coverage"].includes(key))) return null;
  const filter: CoverageBatchFilter = {};
  if (value.q !== undefined) {
    if (typeof value.q !== "string") return null;
    const q = value.q.trim();
    if (q.length > 100) return null;
    if (q.length > 0) {
      if ([...q.normalize("NFC")].length === 1) return null;
      filter.q = q;
    }
  }
  if (value.siteId !== undefined) {
    if (typeof value.siteId !== "string" || !UUID.test(value.siteId)) return null;
    filter.siteId = value.siteId.toLowerCase();
  }
  if (value.status !== undefined) {
    if (value.status !== "active" && value.status !== "inactive") return null;
    filter.status = value.status;
  }
  if (value.coverage !== undefined) {
    if (value.coverage !== "none") return null;
    filter.coverage = value.coverage;
  }
  return filter;
}

export function parseCoverageSelectionRequest(value: unknown): CoverageSelectionRequest | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 1) return null;
  if (keys[0] === "memberIds") {
    try {
      if (!Array.isArray(value.memberIds) || value.memberIds.length < 1) return null;
      return { memberIds: uuidList(value.memberIds, MAX_COVERAGE_BATCH) };
    } catch {
      return null;
    }
  }
  if (keys[0] === "filter") {
    const filter = parseCoverageFilter(value.filter);
    return filter ? { filter } : null;
  }
  return null;
}

export function emptyCoverageSelection(): CoverageSelection {
  return { kind: "members", members: new Map() };
}

function coverageFilterSnapshot(filter: CoverageBatchFilter): CoverageBatchFilter {
  const q = filter.q?.trim();
  return {
    ...(q ? { q } : {}),
    ...(filter.siteId ? { siteId: filter.siteId.toLowerCase() } : {}),
    ...(filter.status ? { status: filter.status } : {}),
    ...(filter.coverage ? { coverage: filter.coverage } : {}),
  };
}

export function coverageFilterSearchTooShort(filter: CoverageBatchFilter): boolean {
  const q = filter.q?.trim() ?? "";
  return [...q.normalize("NFC")].length === 1;
}

export function sameCoverageFilter(left: CoverageBatchFilter, right: CoverageBatchFilter): boolean {
  const leftFilter = coverageFilterSnapshot(left);
  const rightFilter = coverageFilterSnapshot(right);
  return leftFilter.q === rightFilter.q
    && leftFilter.siteId === rightFilter.siteId
    && leftFilter.status === rightFilter.status
    && leftFilter.coverage === rightFilter.coverage;
}

export function selectCoverageFilter(filter: CoverageBatchFilter): CoverageSelection {
  return { kind: "filter", filter: coverageFilterSnapshot(filter) };
}

export function toggleCoverageMember(
  selection: CoverageSelection,
  member: { id: string; fullName: string },
  checked: boolean,
): { selection: CoverageSelection; limitReached: boolean } {
  if (selection.kind === "filter") return { selection, limitReached: false };
  const members = new Map(selection.members);
  if (checked) {
    if (!members.has(member.id) && members.size >= MAX_COVERAGE_BATCH) return { selection, limitReached: true };
    members.set(member.id, member.fullName);
  } else {
    members.delete(member.id);
  }
  return { selection: { kind: "members", members }, limitReached: false };
}

export function coverageSelectionRequest(selection: CoverageSelection): CoverageSelectionRequest {
  return selection.kind === "filter"
    ? { filter: coverageFilterSnapshot(selection.filter) }
    : { memberIds: [...selection.members.keys()] };
}

export function coverageSelectionLabel(selection: CoverageSelection): string {
  if (selection.kind === "filter") return "Tous les membres du filtre sont sélectionnés";
  const count = selection.members.size;
  return `${count} ${count > 1 ? "membres sélectionnés" : "membre sélectionné"}`;
}

export function coveragePreviewSummary(preview: Pick<CoveragePreview, "change" | "protected" | "plan" | "endDate">): string {
  const change = preview.change.length;
  const protectedCount = preview.protected.length;
  const receiving = change === 0
    ? `Aucun membre ne recevra`
    : change === 1 ? `1 membre recevra` : `${change} membres recevront`;
  const protectedText = protectedCount === 0
    ? "Aucun membre n’est protégé"
    : protectedCount === 1 ? "1 est protégé" : `${protectedCount} sont protégés`;
  return `${receiving} ${preview.plan.name} jusqu’au ${formatSiteDate(preview.endDate)}. ${protectedText}.`;
}

export function coverageAssignedSummary(count: number, planName: string, endDate: string): string {
  const subject = count > 1 ? `${count} membres ont reçu` : `${count} membre a reçu`;
  return `${subject} ${planName} jusqu’au ${formatSiteDate(endDate)}.`;
}

export function coverageConfirmLabel(count: number): string {
  return count > 1 ? `Donner la formule à ${count} membres` : `Donner la formule à ${count} membre`;
}

export function coverageProtectedReason(member: Pick<CoverageProtectedMember, "reason" | "coveredUntil">): string {
  if (member.reason === "archived") return "Archivé";
  if (member.reason === "inactive") return "Inactif";
  return member.coveredUntil ? `Déjà couvert jusqu’au ${formatSiteDate(member.coveredUntil)}` : "Déjà couvert";
}

export function coverageFailureMessage(failure: CustomerFailure, code?: string): string {
  if (code === "COVERAGE_BATCH_TOO_LARGE") return "Plus de 500 membres";
  if (code === "BUSINESS_CONFLICT") return "Cette formule est archivée. Choisissez une formule active.";
  switch (failure) {
    case "unauthenticated": return "Votre session est terminée. Reconnectez-vous.";
    case "forbidden": return "Vous n’avez pas le droit de donner une formule à plusieurs membres.";
    case "not-found": return "Cette formule n’est pas disponible dans cette salle.";
    case "organization-inactive": return "Cette salle est en lecture seule tant qu’elle n’est pas active.";
    case "validation": return "Vérifiez la formule, la date de fin et les membres sélectionnés.";
    case "conflict": return "Cette modification est en conflit avec les abonnements actuels.";
    case "uncertain-mutation": return COVERAGE_UNCERTAIN_MESSAGE;
    case "contract-error": return "Le service a renvoyé une réponse inattendue pour cette demande.";
    default: return "La formule n’a pas pu être donnée. Réessayez dans un instant.";
  }
}
