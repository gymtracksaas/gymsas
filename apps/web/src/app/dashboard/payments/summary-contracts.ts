import type { ResponseValidator } from "@/lib/api/customer-api";

export interface CashBucket {
  count: number;
  netAmountMinor: string;
  reversedCount: number;
  reversedAmountMinor: string;
}

export type CollectorSummary =
  | {
      kind: "staff";
      collectorId: string;
      displayName: string | null;
      email: string | null;
      role: "owner" | "manager" | null;
      deactivated: boolean;
      today: CashBucket;
      week: CashBucket;
      month: CashBucket;
    }
  | {
      kind: "unknown";
      collectorId: string;
      today: CashBucket;
      week: CashBucket;
      month: CashBucket;
    }
  | {
      kind: "viewer";
      today: CashBucket;
      week: CashBucket;
      month: CashBucket;
    }
  | {
      kind: "others";
      today: CashBucket;
      week: CashBucket;
      month: CashBucket;
    };

export interface CashSummary {
  today: CashBucket;
  week: CashBucket;
  month: CashBucket;
  sites: Array<{ siteId: string; siteName: string; today: CashBucket; week: CashBucket; month: CashBucket }>;
  collectors: CollectorSummary[] | null;
  assistants: Array<{ authUserId: string; email: string | null; today: CashBucket; week: CashBucket; month: CashBucket }>;
}

export interface CollectorBreakdownRow {
  key: string;
  label: string;
  today: CashBucket;
  week: CashBucket;
  month: CashBucket;
  emphasized?: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MINOR = /^(0|[1-9][0-9]{0,18})$/;
const NEGATIVE_MINOR = /^-[1-9][0-9]{0,18}$/;

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid cash summary");
  return value as Record<string, unknown>;
}

function bucket(value: unknown): CashBucket {
  const row = record(value);
  const negativeNet = row.signedNetAmountMinor;
  if (typeof row.count !== "number" || !Number.isSafeInteger(row.count) || row.count < 0 ||
    typeof row.netAmountMinor !== "string" || !MINOR.test(row.netAmountMinor) ||
    typeof row.reversedCount !== "number" || !Number.isSafeInteger(row.reversedCount) || row.reversedCount < 0 ||
    typeof row.reversedAmountMinor !== "string" || !MINOR.test(row.reversedAmountMinor) ||
    !(negativeNet === undefined || (typeof negativeNet === "string" && NEGATIVE_MINOR.test(negativeNet)))) {
    throw new Error("Invalid cash bucket");
  }
  return {
    count: row.count,
    netAmountMinor: negativeNet ?? row.netAmountMinor,
    reversedCount: row.reversedCount,
    reversedAmountMinor: row.reversedAmountMinor,
  };
}

function buckets(value: unknown): { today: CashBucket; week: CashBucket; month: CashBucket } {
  const row = record(value);
  return { today: bucket(row.today), week: bucket(row.week), month: bucket(row.month) };
}

function parseCollector(value: unknown): CollectorSummary {
  const entry = record(value);
  if (entry.kind === "viewer" || entry.kind === "others") {
    return { kind: entry.kind, ...buckets(entry) };
  }
  if (entry.kind === "unknown") {
    if (typeof entry.collectorId !== "string" || !UUID.test(entry.collectorId)) {
      throw new Error("Invalid cash summary collector");
    }
    return { kind: "unknown", collectorId: entry.collectorId, ...buckets(entry) };
  }
  if (entry.kind === "staff") {
    if (typeof entry.collectorId !== "string" || !UUID.test(entry.collectorId) ||
      !(entry.displayName === null || typeof entry.displayName === "string") ||
      !(entry.email === null || typeof entry.email === "string") ||
      !(entry.role === null || entry.role === "owner" || entry.role === "manager") ||
      typeof entry.deactivated !== "boolean") {
      throw new Error("Invalid cash summary collector");
    }
    return {
      kind: "staff",
      collectorId: entry.collectorId,
      displayName: entry.displayName,
      email: entry.email,
      role: entry.role,
      deactivated: entry.deactivated,
      ...buckets(entry),
    };
  }
  throw new Error("Invalid cash summary collector");
}

function roleLabel(role: "owner" | "manager" | null): string {
  if (role === "owner") return "Propriétaire";
  if (role === "manager") return "Manager";
  return "Personne de l’équipe";
}

function baseStaffLabel(entry: Extract<CollectorSummary, { kind: "staff" }>): {
  core: string;
  base: string;
  email: string | null;
} {
  const name = entry.displayName?.trim() || null;
  const email = entry.email?.trim() || null;
  const core = name ?? email ?? roleLabel(entry.role);
  const base = entry.deactivated ? `${core} (compte désactivé)` : core;
  return { core, base, email };
}

export function collectorBreakdownRows(summary: CashSummary): CollectorBreakdownRow[] {
  if (summary.collectors === null) {
    return summary.assistants.map((assistant) => ({
      key: assistant.authUserId,
      label: assistant.email?.trim() || "Encaisseur inconnu",
      today: assistant.today,
      week: assistant.week,
      month: assistant.month,
    }));
  }

  const viewer = summary.collectors.find((entry) => entry.kind === "viewer");
  const others = summary.collectors.find((entry) => entry.kind === "others");
  if (viewer !== undefined && others !== undefined) {
    return [
      { key: "viewer", label: "Vous", today: viewer.today, week: viewer.week, month: viewer.month },
      { key: "others", label: "Autres encaisseurs", today: others.today, week: others.week, month: others.month },
      { key: "total", label: "Total", today: summary.today, week: summary.week, month: summary.month, emphasized: true },
    ];
  }

  const labeled = summary.collectors
    .filter((entry): entry is Extract<CollectorSummary, { kind: "staff" | "unknown" }> =>
      entry.kind === "staff" || entry.kind === "unknown")
    .map((entry) => {
      if (entry.kind === "unknown") {
        return { entry, core: "Encaisseur inconnu", base: "Encaisseur inconnu", email: null as string | null };
      }
      return { entry, ...baseStaffLabel(entry) };
    });

  const labelCounts = new Map<string, number>();
  for (const item of labeled) {
    labelCounts.set(item.base, (labelCounts.get(item.base) ?? 0) + 1);
  }

  return labeled.map(({ entry, core, base, email }) => {
    const duplicate = (labelCounts.get(base) ?? 0) > 1;
    let label = base;
    if (duplicate && entry.kind === "staff" && email !== null && core !== email) {
      label = entry.deactivated ? `${core} (${email}) (deactivated)` : `${core} (${email})`;
    }
    return {
      key: entry.collectorId,
      label,
      today: entry.today,
      week: entry.week,
      month: entry.month,
    };
  });
}

export const cashSummary: ResponseValidator<CashSummary> = (value) => {
  const row = record(value);
  if (row.currency !== "MAD" || !Array.isArray(row.sites) || !Array.isArray(row.assistants)) {
    throw new Error("Invalid cash summary");
  }
  const sites = row.sites.map((entry) => {
    const site = record(entry);
    if (typeof site.siteId !== "string" || !UUID.test(site.siteId) ||
      typeof site.siteName !== "string" || site.siteName.length === 0) {
      throw new Error("Invalid cash summary site");
    }
    return { siteId: site.siteId, siteName: site.siteName, ...buckets(site) };
  });
  const collectors = row.collectors === undefined
    ? null
    : Array.isArray(row.collectors)
      ? row.collectors.map(parseCollector)
      : (() => { throw new Error("Invalid cash summary collectors"); })();
  const assistants = row.assistants.map((entry) => {
    const assistant = record(entry);
    if (typeof assistant.authUserId !== "string" || !UUID.test(assistant.authUserId) ||
      !((assistant.email === null || typeof assistant.email === "string"))) {
      throw new Error("Invalid cash summary assistant");
    }
    return {
      authUserId: assistant.authUserId,
      email: assistant.email,
      ...buckets(assistant),
    };
  });
  return { ...buckets(row), sites, collectors, assistants };
};
