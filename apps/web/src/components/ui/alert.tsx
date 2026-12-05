import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

export function Alert({ className, role = "alert", ...props }: ComponentProps<"p">) {
  return <p role={role} className={cn("rounded-lg border px-3 py-2.5 text-sm leading-relaxed", className)} {...props} />;
}
