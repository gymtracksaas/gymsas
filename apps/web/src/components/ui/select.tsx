import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

const selectClass = "h-11 w-full rounded-lg border border-border bg-background pr-9 pl-3 text-sm text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

export function NativeSelect({ className, ...props }: ComponentProps<"select">) {
  return <select className={cn(selectClass, className)} {...props} />;
}
