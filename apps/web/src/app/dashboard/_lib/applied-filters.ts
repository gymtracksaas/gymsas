const FILTER_NAMES = [
  "q", "siteId", "status", "coverage", "insurance", "memberId", "memberQ", "reversal", "recordedByAuthUserId", "receivedFrom", "receivedTo",
  "actorAuthUserId", "category", "from", "to", "member",
] as const;

type FilterValues = { [Name in (typeof FILTER_NAMES)[number]]?: string | string[] };

export function hasAppliedFilter(params: FilterValues): boolean {
  return FILTER_NAMES.some((name) => [params[name] ?? []].flat().some((value) => value.trim() !== ""));
}
