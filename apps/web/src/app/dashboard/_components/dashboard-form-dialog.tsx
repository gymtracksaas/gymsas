"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useRef, type ComponentProps, type ReactNode } from "react";
import { Dialog } from "radix-ui";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const DismissContext = createContext<(() => void) | null>(null);

export function FormCancelLink(props: ComponentProps<typeof Link>) {
  const dismiss = useContext(DismissContext);
  return <Link {...props} onNavigate={dismiss ? (event) => {
    event.preventDefault();
    dismiss();
  } : undefined} />;
}

export function FormDialogBody({ children }: { children: ReactNode }) {
  return <div className="space-y-4 [&_h1]:text-xl sm:[&_h1]:text-2xl">{children}</div>;
}

export function DashboardFormDialog({ title, wide, children }: {
  title: string;
  wide?: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const opener = useRef<HTMLElement | null>(null);

  function dismiss() {
    router.back();
  }

  return (
    <DismissContext.Provider value={dismiss}>
      <Dialog.Root open onOpenChange={(open) => { if (!open) dismiss(); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/70" />
          <Dialog.Content
            aria-describedby={undefined}
            className={cn(
              "fixed inset-x-0 bottom-0 z-50 max-h-[calc(100dvh-1rem)] overflow-y-auto overscroll-contain rounded-t-2xl border border-border bg-card p-4 text-foreground shadow-2xl sm:inset-auto sm:top-1/2 sm:left-1/2 sm:max-h-[calc(100dvh-2rem)] sm:w-[calc(100%-2rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:p-6",
              wide ? "sm:max-w-3xl" : "sm:max-w-lg",
            )}
            onOpenAutoFocus={() => {
              const focusedElement = document.activeElement;
              opener.current = focusedElement instanceof HTMLElement ? focusedElement : null;
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
            }}
            onPointerDownOutside={(event) => event.preventDefault()}
          >
            <Dialog.Title asChild><span className="sr-only">{title}</span></Dialog.Title>
            <Dialog.Close asChild>
              <Button aria-label="Close dialog" className="sticky top-0 z-10 ml-auto flex size-11 bg-card" size="icon" type="button" variant="ghost">
                <X aria-hidden="true" />
              </Button>
            </Dialog.Close>
            {children}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </DismissContext.Provider>
  );
}
