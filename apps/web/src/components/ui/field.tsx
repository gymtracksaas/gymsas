import type { ComponentProps } from "react";

export const operationalFieldClass = "h-11 w-full rounded-lg border border-border bg-background px-3 text-base text-foreground focus:border-primary focus:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 sm:text-sm";

export function FieldLabel({ className = "block text-sm font-medium text-foreground", htmlFor, ...props }: ComponentProps<"label"> & { htmlFor: string }) {
  return <label className={className} htmlFor={htmlFor} {...props} />;
}
