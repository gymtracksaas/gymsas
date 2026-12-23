export const ANNOUNCEMENT_POLL_INTERVAL_MS = 5 * 60_000;
export const ANNOUNCEMENT_RETRY_INTERVAL_MS = 60_000;

export type AnnouncementSyncState = { at: number; failed: boolean } | null;

export function nextAnnouncementRefreshAt({
  now,
  synced,
  expiresAt,
  live,
}: {
  now: number;
  synced: AnnouncementSyncState;
  expiresAt: number | null;
  live: boolean;
}): number | null {
  if (!synced) return now;
  if (live && !synced.failed) return expiresAt;
  const pollAt = synced.at + (synced.failed ? ANNOUNCEMENT_RETRY_INTERVAL_MS : ANNOUNCEMENT_POLL_INTERVAL_MS);
  return expiresAt === null ? pollAt : Math.min(pollAt, expiresAt);
}
