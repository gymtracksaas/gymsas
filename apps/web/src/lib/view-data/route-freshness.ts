let changedAt: number | null = null;
let clock = 0;
const refreshedAt = new Map<string, number>();

function tick() {
  clock += 1;
  return clock;
}

export function markDashboardDataChanged() {
  changedAt = tick();
}

export function claimDashboardHistoryRefresh(pathname: string): boolean {
  if (changedAt === null || (refreshedAt.get(pathname) ?? 0) > changedAt) return false;
  refreshedAt.set(pathname, tick());
  return true;
}

export function resetDashboardDataChanges() {
  changedAt = null;
  refreshedAt.clear();
}
