export const ANNOUNCEMENT_POLL_INTERVAL_MS = 60_000;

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
  const pollAt = synced.at + ANNOUNCEMENT_POLL_INTERVAL_MS;
  return expiresAt === null ? pollAt : Math.min(pollAt, expiresAt);
}

export function createAnnouncementRead<T>() {
  let pending: Promise<T> | undefined;

  return {
    reset() {
      pending = undefined;
    },
    read(load: () => Promise<T>) {
      if (pending) return pending;
      const request = load().finally(() => {
        if (pending === request) pending = undefined;
      });
      pending = request;
      return request;
    },
  };
}
