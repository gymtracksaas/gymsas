interface Reading {
  readonly id: string;
  readonly read: boolean | null;
}

interface Readable {
  readonly summary: { readonly total: number; readonly unread: number; readonly important: Reading | null } | null | undefined;
  readonly feed?: { readonly items: readonly Reading[] } | null;
}

export function withReading<Known extends Readable>(known: Known, id: string, read: boolean): Known {
  const mark = <Item extends Reading>(item: Item): Item => item.id === id ? { ...item, read } : item;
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
