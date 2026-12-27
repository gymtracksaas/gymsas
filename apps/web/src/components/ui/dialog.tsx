"use client";

import { X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Dialog as Primitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const overlayClass = "fixed inset-0 z-40 bg-black/50 transition-none motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150";
export const dialogClass = "fixed inset-x-0 bottom-0 z-50 transition-none max-h-[calc(100dvh-1rem)] scroll-pt-24 overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-card p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-foreground shadow-2xl sm:inset-auto sm:top-1/2 sm:left-1/2 sm:max-h-[calc(100dvh-2rem)] sm:w-[calc(100%-2rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:p-6 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-3 motion-safe:duration-150 motion-safe:ease-out sm:motion-safe:slide-in-from-bottom-0 sm:motion-safe:zoom-in-98";

export const Dialog = Primitive.Root;
export const DialogTrigger = Primitive.Trigger;
export const DialogClose = Primitive.Close;
export const DialogTitle = Primitive.Title;
export const DialogDescription = Primitive.Description;

export function firstField(container: Element | null | undefined) {
  return container?.querySelector<HTMLElement>("input:not([type='hidden'], :disabled), select:not(:disabled)");
}

export function focusFirstField(event: Event) {
  const field = firstField(event.target as Element);
  if (!field) return;
  event.preventDefault();
  field.focus();
}

export function DialogContent({ className, size = "default", nested = false, onEscapeKeyDown, ...props }: ComponentProps<typeof Primitive.Content> & {
  size?: "default" | "wide";
  nested?: boolean;
}) {
  return (
    <Primitive.Portal>
      <Primitive.Overlay className={nested ? cn(overlayClass, "z-50") : overlayClass} />
      <Primitive.Content
        className={cn(
          dialogClass,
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

export function DialogHeader({ title, description, icon, closeLabel = "Fermer la fenêtre", closeDisabled }: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  closeLabel?: string | null;
  closeDisabled?: boolean;
}) {
  return (
    <div className="sticky -top-5 z-10 -mx-5 -mt-5 flex items-start gap-3 bg-card px-5 pt-5 pb-3 sm:-top-6 sm:-mx-6 sm:-mt-6 sm:px-6 sm:pt-6">
      {icon ? (
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-success text-success-foreground [&_svg]:size-5">{icon}</span>
      ) : null}
      <div className={cn("min-w-0 flex-1", icon && "pt-1")}>
        <DialogTitle tabIndex={-1} className="outline-none text-xl leading-snug font-semibold tracking-[-0.025em] break-words">{title}</DialogTitle>
        {description ? (
          <DialogDescription className="mt-1 text-sm leading-relaxed break-words text-muted-foreground">{description}</DialogDescription>
        ) : null}
      </div>
      {closeLabel ? (
        <DialogClose asChild>
          <Button aria-label={closeLabel} className="-mt-1.5 -mr-2 shrink-0" disabled={closeDisabled} size="icon-operational" type="button" variant="ghost">
            <X aria-hidden="true" />
          </Button>
        </DialogClose>
      ) : null}
    </div>
  );
}

export function DialogActions({ children }: { children: ReactNode }) {
  return <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end [&_:is(a,button)]:min-h-11 sm:[&_:is(a,button)]:px-5">{children}</div>;
}
