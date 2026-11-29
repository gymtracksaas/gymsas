import type { ResponseValidator } from "@/lib/api/customer-api";

export interface CashBucket {
  count: number;
  netAmountMinor: string;
  reversedCount: number;
  reversedAmountMinor: string;
}

export interface CashSummary {
  today: CashBucket;
  week: CashBucket;
  month: CashBucket;
  sites: Array<{ siteId: string; siteName: string; today: CashBucket; week: CashBucket; month: CashBucket }>;
  assistants: Array<{ authUserId: string; email: string | null; today: CashBucket; week: CashBucket; month: CashBucket }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MINOR = /^(0|[1-9][0-9]{0,18})$/;

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid cash summary");
  return value as Record<string, unknown>;
}

function bucket(value: unknown): CashBucket {
  const row = record(value);
  if (typeof row.count !== "number" || !Number.isSafeInteger(row.count) || row.count < 0 ||
    typeof row.netAmountMinor !== "string" || !MINOR.test(row.netAmountMinor) ||
    typeof row.reversedCount !== "number" || !Number.isSafeInteger(row.reversedCount) || row.reversedCount < 0 ||
    typeof row.reversedAmountMinor !== "string" || !MINOR.test(row.reversedAmountMinor)) {
    throw new Error("Invalid cash bucket");
  }
  return {
    count: row.count,
    netAmountMinor: row.netAmountMinor,
    reversedCount: row.reversedCount,
    reversedAmountMinor: row.reversedAmountMinor,
  };
}

function buckets(value: unknown): { today: CashBucket; week: CashBucket; month: CashBucket } {
  const row = record(value);
  return { today: bucket(row.today), week: bucket(row.week), month: bucket(row.month) };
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
  return { ...buckets(row), sites, assistants };
};
