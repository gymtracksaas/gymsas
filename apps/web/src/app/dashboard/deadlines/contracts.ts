export const views = [
  { key: "today", label: "Aujourd’hui" },
  { key: "upcoming", label: "7 prochains jours" },
  { key: "overdue", label: "Paiements en retard" },
] as const;

export type DeadlineView = typeof views[number]["key"];

export const paymentLabels = {
  paid: "Payé",
  unpaid: "À payer",
  overdue: "En retard",
  exempt: "Exonéré",
  review: "À vérifier",
} as const;

type Deadline = {
  membershipId: string;
  periodId: string | null;
  name: string;
  memberNumber: string;
  site: string;
  plan: string;
  date: string;
  paymentState: keyof typeof paymentLabels;
};

export function deadlinePage(value: unknown): { items: Deadline[]; hasMore: boolean } {
  if (!value || typeof value !== "object") throw new Error("Invalid deadline page");
  const { items, hasMore } = value as Record<string, unknown>;
  if (!Array.isArray(items) || typeof hasMore !== "boolean") throw new Error("Invalid deadline page");
  return { items: items.map(deadline), hasMore };
}

function deadline(value: unknown): Deadline {
  if (!value || typeof value !== "object") throw new Error("Invalid deadline");
  const { membershipId, periodId, name, memberNumber, site, plan, date, paymentState } = value as Record<string, unknown>;
  if (typeof membershipId !== "string" || !(periodId === null || typeof periodId === "string") ||
    typeof name !== "string" || typeof memberNumber !== "string" || !/^GT-\d{6,}$/.test(memberNumber) ||
    typeof site !== "string" || typeof plan !== "string" ||
    typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    typeof paymentState !== "string" || !Object.hasOwn(paymentLabels, paymentState)) {
    throw new Error("Invalid deadline");
  }
  return { membershipId, periodId, name, memberNumber, site, plan, date, paymentState: paymentState as keyof typeof paymentLabels };
}

export function deadlineExport(value: unknown): string {
  if (!value || typeof value !== "object" || !("csv" in value) || typeof value.csv !== "string") {
    throw new Error("Invalid deadline export");
  }
  return value.csv;
}
