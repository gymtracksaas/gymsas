export const phoneRows = {
  frame: "gap-0 overflow-x-auto rounded-2xl p-0 max-sm:overflow-visible max-sm:bg-transparent max-sm:ring-0",
  table: "w-full text-left text-sm max-sm:block",
  head: "border-b border-border bg-muted/50 text-muted-foreground max-sm:sr-only",
  body: "max-sm:flex max-sm:flex-col max-sm:gap-3 sm:divide-y sm:divide-border",
  row: "max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-x-3 max-sm:gap-y-1 max-sm:rounded-2xl max-sm:border max-sm:border-border max-sm:bg-card max-sm:p-4 max-sm:break-words max-sm:*:min-w-0",
  cell: "sm:px-4 sm:py-3",
  wide: "max-sm:col-span-2",
  actions: "max-sm:col-span-2 max-sm:pt-3 max-sm:empty:hidden max-sm:[&_:is(a,button)]:h-auto max-sm:[&_:is(a,button)]:min-h-11 max-sm:[&_:is(a,button)]:shrink max-sm:[&_:is(a,button)]:whitespace-normal",
  pinned: "sm:sticky sm:right-0 sm:bg-card sm:max-xl:shadow-[-1px_0_0_var(--border)]",
  pinnedHead: "sm:sticky sm:right-0 sm:bg-muted sm:max-xl:shadow-[-1px_0_0_var(--border)]",
  label: "text-muted-foreground sm:hidden",
} as const;
