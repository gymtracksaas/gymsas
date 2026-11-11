"use client";

import { useRef, type ReactNode } from "react";
import { Dialog } from "radix-ui";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background";

/**
 * Add member dialog for the Members list.
 *
 * This is presentation only: the server page supplies the already-authorized
 * consent (canCreateMember), the verified organization id, the authorized site
 * options and the existing Server Action via the MemberForm child. Opening the
 * dialog performs no request. The form fields, names and action are the same
 * implementation used by the direct /dashboard/members/new fallback.
 *
 * Radix Dialog supplies modal focus containment, Escape dismissal, background
 * inertness and focus restoration to the trigger. Outside-click dismissal is
 * disabled so an accidental click cannot discard a partially filled form;
 * Cancel and the close button are explicit.
 */
export function AddMemberDialog({
  organizationName,
  children,
}: {
  organizationName: string;
  children: ReactNode;
}) {
  const contentRef = useRef<HTMLDivElement>(null);

  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <Button
          className={cn(
            "h-11 w-full bg-emerald-500 px-4 text-slate-950 hover:bg-emerald-400 focus-visible:ring-emerald-300 sm:w-auto",
            FOCUS_RING,
          )}
          type="button"
        >
          Add member
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/70" />
        <Dialog.Content
          className="dark fixed inset-x-0 bottom-0 z-50 max-h-[calc(100dvh-1rem)] overflow-y-auto rounded-t-2xl border border-border bg-card p-5 text-foreground shadow-2xl sm:inset-auto sm:top-1/2 sm:left-1/2 sm:max-h-[calc(100dvh-2rem)] sm:w-[calc(100%-2rem)] sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:p-6"
          onFocusOutside={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            contentRef.current
              ?.querySelector<HTMLElement>("select, input:not([type='hidden'])")
              ?.focus();
          }}
          onPointerDownOutside={(event) => event.preventDefault()}
          ref={contentRef}
        >
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <Dialog.Title className="text-xl font-semibold tracking-tight">
                Add member
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm leading-relaxed text-muted-foreground">
                Create a member in {organizationName} at one of your authorized sites.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button aria-label="Close add member dialog" className="size-11" size="icon" type="button" variant="ghost">
                <X aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </div>

          <div className="mt-5">{children}</div>

          <div className="mt-4 flex justify-end">
            <Dialog.Close asChild>
              <Button className="h-11 px-4" type="button" variant="outline">
                Cancel
              </Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
