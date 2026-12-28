export const MEMBER_LIMIT_REACHED = "MEMBER_LIMIT_REACHED";

export interface MemberLimitCandidate {
  id: string;
  siteId: string;
  siteName: string;
  memberCode: number;
  firstName: string;
  lastName: string;
  lastPaymentDate: string | null;
  dueAmountMinor: string | null;
  hasRunningMembership: boolean;
}

export interface MemberLimitCandidatesData {
  planName: string | null;
  memberLimit: number | null;
  membersUsed: number;
  candidates: MemberLimitCandidate[];
}

export type MemberLimitCandidatesResult =
  | { ok: true; data: MemberLimitCandidatesData }
  | { ok: false; message: string; forbidden?: true };

export type ArchiveMembersBatchResult =
  | { ok: true; archivedCount: number; membersUsed: number; memberLimit: number | null }
  | { ok: false; message: string };

export type MemberLimitAlertResult =
  | { ok: true; status: "notified" | "already_notified" }
  | { ok: false; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid ${field}`);
  }
  return value;
}

function asString(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`Invalid ${field}`);
  return value;
}

function asNullableString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new Error(`Invalid ${field}`);
  return value;
}

function asInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid ${field}`);
  }
  return value;
}

function asNullableInt(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  return asInt(value, field);
}

export function validateMemberLimitCandidates(value: unknown): MemberLimitCandidatesData {
  if (!isRecord(value)) throw new Error("Invalid limit candidates payload");
  const rawCandidates = value.candidates;
  if (!Array.isArray(rawCandidates)) throw new Error("Invalid candidates list");
  const candidates: MemberLimitCandidate[] = rawCandidates.map((entry) => {
    if (!isRecord(entry)) throw new Error("Invalid candidate item");
    return {
      id: asNonEmptyString(entry.id, "candidate.id"),
      siteId: asNonEmptyString(entry.siteId, "candidate.siteId"),
      siteName: asNonEmptyString(entry.siteName, "candidate.siteName"),
      memberCode: asInt(entry.memberCode, "candidate.memberCode"),
      firstName: asNonEmptyString(entry.firstName, "candidate.firstName"),
      lastName: asString(entry.lastName, "candidate.lastName"),
      lastPaymentDate: asNullableString(entry.lastPaymentDate, "candidate.lastPaymentDate"),
      dueAmountMinor: asNullableString(entry.dueAmountMinor, "candidate.dueAmountMinor"),
      hasRunningMembership: Boolean(entry.hasRunningMembership),
    };
  });
  return {
    planName: asNullableString(value.planName, "planName"),
    memberLimit: asNullableInt(value.memberLimit, "memberLimit"),
    membersUsed: asInt(value.membersUsed, "membersUsed"),
    candidates,
  };
}

export function validateArchiveMembersBatch(value: unknown): {
  archivedCount: number;
  membersUsed: number;
  memberLimit: number | null;
} {
  if (!isRecord(value)) throw new Error("Invalid batch archive payload");
  return {
    archivedCount: asInt(value.archivedCount, "archivedCount"),
    membersUsed: asInt(value.membersUsed, "membersUsed"),
    memberLimit: asNullableInt(value.memberLimit, "memberLimit"),
  };
}

export function validateMemberLimitAlert(value: unknown): {
  status: "notified" | "already_notified";
} {
  if (!isRecord(value)) throw new Error("Invalid limit alert payload");
  if (value.status !== "notified" && value.status !== "already_notified") {
    throw new Error("Invalid limit alert status");
  }
  return { status: value.status };
}

export type MemberUsageSeverity = "normal" | "warning" | "high" | "reached" | "exceeded";

export function classifyMemberUsage(
  membersUsed: number,
  memberLimit: number | null,
): { severity: MemberUsageSeverity; percent: number | null; placesFree: number | null } {
  if (memberLimit === null || memberLimit <= 0) {
    return { severity: "normal", percent: null, placesFree: null };
  }
  const percent = Math.min(100, Math.round((membersUsed / memberLimit) * 100));
  const placesFree = Math.max(0, memberLimit - membersUsed);
  if (membersUsed > memberLimit) return { severity: "exceeded", percent: 100, placesFree: 0 };
  if (membersUsed === memberLimit) return { severity: "reached", percent: 100, placesFree: 0 };
  if (membersUsed * 10 >= memberLimit * 9) return { severity: "high", percent, placesFree };
  if (membersUsed * 10 >= memberLimit * 8) return { severity: "warning", percent, placesFree };
  return { severity: "normal", percent, placesFree };
}

export function memberUsageHint(membersUsed: number, memberLimit: number | null): string {
  const { severity, percent, placesFree } = classifyMemberUsage(membersUsed, memberLimit);
  if (memberLimit === null || percent === null) return "Sans limite de membres";
  if (severity === "exceeded") {
    return `Limite dépassée (${membersUsed} / ${memberLimit}). Les membres existants restent actifs, mais les ajouts sont bloqués jusqu’à libération de places.`;
  }
  if (severity === "reached") {
    return `Limite atteinte (${membersUsed} / ${memberLimit}). Archivez des membres ou contactez GymTrack pour augmenter votre formule.`;
  }
  if (severity === "high") {
    const label = placesFree === 1 ? "1 place restante" : `${placesFree} places restantes`;
    return `${percent} % de la limite atteinte (${label}). Pensez à archiver les membres inactifs ou à changer de formule.`;
  }
  if (severity === "warning") {
    const label = placesFree === 1 ? "1 place restante" : `${placesFree} places restantes`;
    return `${percent} % de la limite utilisée (${label}).`;
  }
  return `${percent} % de la limite de votre formule`;
}
