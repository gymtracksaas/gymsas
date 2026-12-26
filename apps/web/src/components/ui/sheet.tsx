"use client";

import type { ComponentProps } from "react";
import { Dialog as Primitive } from "radix-ui";
import { overlayClass } from "./dialog";
import { cn } from "@/lib/utils";

export const Sheet = Primitive.Root;
export const SheetTrigger = Primitive.Trigger;
export const SheetTitle = Primitive.Title;

type SheetContentProps = ComponentProps<typeof Primitive.Content> & {
  onBackdropClick?: () => void;
};

export function SheetContent({ className, onBackdropClick, ...props }: SheetContentProps) {
  return (
    <Primitive.Portal>
      <Primitive.Overlay
        className={overlayClass}
        onClick={onBackdropClick}
      />
      <Primitive.Content
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex h-dvh w-[86%] max-w-xs flex-col overflow-y-auto overscroll-contain border-r border-border bg-sidebar text-foreground shadow-2xl",
          "motion-safe:animate-in motion-safe:slide-in-from-left-full motion-safe:duration-200 motion-safe:ease-out",
          className,
        )}
        {...props}
      />
    </Primitive.Portal>
  );
}
