"use client";

import type { ComponentProps } from "react";
import { Dialog as Primitive } from "radix-ui";
import { cn } from "@/lib/utils";

export const Dialog = Primitive.Root;
export const DialogTrigger = Primitive.Trigger;
export const DialogClose = Primitive.Close;
export const DialogTitle = Primitive.Title;
export const DialogDescription = Primitive.Description;

export function DialogContent({ className, size = "default", onEscapeKeyDown, ...props }: ComponentProps<typeof Primitive.Content> & {
  size?: "default" | "wide";
}) {
  return (
    <Primitive.Portal>
      <Primitive.Overlay className="fixed inset-0 z-40 bg-black/70 motion-safe:animate-in motion-safe:fade-in-0" />
      <Primitive.Content
        className={cn(
          "fixed inset-x-0 bottom-0 z-50 max-h-[calc(100dvh-1rem)] overflow-y-auto overscroll-contain rounded-t-2xl border border-border bg-card p-5 text-foreground shadow-2xl sm:inset-auto sm:top-1/2 sm:left-1/2 sm:max-h-[calc(100dvh-2rem)] sm:w-[calc(100%-2rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:p-6",
          "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-4 motion-safe:duration-150 sm:motion-safe:slide-in-from-bottom-0",
          size === "wide" ? "sm:max-w-3xl" : "sm:max-w-lg",
          className,
        )}
        onEscapeKeyDown={(event) => {
          if (document.querySelector('[role="combobox"][aria-expanded="true"]')) {
            event.preventDefault();
            return;
          }
          onEscapeKeyDown?.(event);
        }}
        {...props}
      />
    </Primitive.Portal>
  );
}
