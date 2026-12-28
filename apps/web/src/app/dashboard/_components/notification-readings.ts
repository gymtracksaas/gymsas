interface Reading {
  readonly id: string;
  readonly read: boolean | null;
}

interface Readable {
  readonly summary: {
    readonly total: number;
    readonly unread: number;
    readonly unreadNotifications?: number;
    readonly important: Reading | null;
  } | null | undefined;
  readonly feed?: {
    readonly items: readonly Reading[];
    readonly notifications?: { readonly items: readonly Reading[] };
  } | null;
}

const marker = (id: string, read: boolean) =>
  <Item extends Reading>(item: Item): Item => item.id === id ? { ...item, read } : item;

export function withReading<Known extends Readable>(known: Known, id: string, read: boolean): Known {
  const mark = marker(id, read);
  const { summary, feed } = known;
  return {
    ...known,
    summary: summary && {
      ...summary,
      unread: Math.min(summary.total, Math.max(0, summary.unread + (read ? -1 : 1))),
      important: summary.important && mark(summary.important),
    },
    feed: feed && { ...feed, items: feed.items.map(mark) },
  };
}

export function withNotificationReading<Known extends Readable>(known: Known, id: string, read: boolean): Known {
  const { summary, feed } = known;
  return {
    ...known,
    summary: summary && {
      ...summary,
      unreadNotifications: Math.max(0, (summary.unreadNotifications ?? 0) + (read ? -1 : 1)),
    },
    feed: feed?.notifications
      ? { ...feed, notifications: { ...feed.notifications, items: feed.notifications.items.map(marker(id, read)) } }
      : feed,
  };
}
