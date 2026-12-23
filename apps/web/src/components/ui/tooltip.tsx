"use client";

import type { ComponentProps } from "react";
import { Tooltip as Primitive } from "radix-ui";

import { cn } from "@/lib/utils";

export const TooltipProvider = Primitive.Provider;
export const Tooltip = Primitive.Root;
export const TooltipTrigger = Primitive.Trigger;

export function TooltipContent({
  className,
  sideOffset = 22,
  ...props
}: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Content
        className={cn(
          "z-50 rounded-md border border-border bg-popover px-2.5 py-1.5 text-sm font-medium whitespace-nowrap text-popover-foreground shadow-md select-none pointer-events-none",
          className,
        )}
        sideOffset={sideOffset}
        {...props}
      />
    </Primitive.Portal>
  );
}
