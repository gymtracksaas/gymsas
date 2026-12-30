export const DEADLINE_VIEWS = ['today', 'upcoming', 'overdue', 'expired', 'unpaid', 'renewal'] as const;
export const LATE_RANGES = ['1-7', '8-30', 'over-30'] as const;
export const RENEWAL_ENDS = ['today', 'soon', 'ended'] as const;

export type DeadlineFilters = {
  view: typeof DEADLINE_VIEWS[number];
  siteId?: string;
  late?: typeof LATE_RANGES[number];
  ends?: typeof RENEWAL_ENDS[number];
};

export function showsUnpaidPeriods(view: DeadlineFilters['view']): boolean {
  return view === 'overdue' || view === 'unpaid';
}
