"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useRef, type ComponentProps, type ReactNode } from "react";
import type { MeContextOrganization, SelectedWorkspace } from "@/lib/api/me-context";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DeferredFormDialog } from "./deferred-form-dialog";

const DismissContext = createContext<(() => void) | null>(null);

export function FormCancelLink(props: ComponentProps<typeof Link>) {
  const dismiss = useContext(DismissContext);
  return <Link prefetch={false} {...props} onNavigate={dismiss ? (event) => {
    event.preventDefault();
    dismiss();
  } : undefined} />;
}

export function FormDialogBody({ children }: {
  children: ReactNode;
  organization?: MeContextOrganization;
  workspace?: Pick<SelectedWorkspace, "organizationCount" | "user" | "announcementSummary" | "accessFingerprint">;
  trail?: readonly { label: string; href?: string }[];
}) {
  return <div className="space-y-4 [&_h1]:text-xl sm:[&_h1]:text-2xl">{children}</div>;
}

export function DashboardFormDialog({ title, wide, children }: {
  title: string;
  wide?: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const opener = useRef<HTMLElement | null>(null);
  const dismissRequested = useRef(false);

  function dismiss() {
    if (dismissRequested.current) return;
    dismissRequested.current = true;
    router.back();
  }

  return (
    <DismissContext.Provider value={dismiss}>
      <DeferredFormDialog onDismiss={dismiss} renderDialog={(open, content) => (
        <Dialog open={open} onOpenChange={(open) => { if (!open) dismiss(); }}>
          <DialogContent
            aria-describedby={undefined}
            size={wide ? "wide" : "default"}
            className="p-4 sm:p-6"
            onOpenAutoFocus={() => {
              const focusedElement = document.activeElement;
              const destination = window.location.href;
              opener.current = focusedElement instanceof HTMLAnchorElement && focusedElement.href === destination
                ? focusedElement
                : Array.from(document.links).find(link => link.href === destination && !link.closest('[role="dialog"]')) ?? null;
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (dismissRequested.current && opener.current?.isConnected) opener.current.focus({ preventScroll: true });
            }}
            onPointerDownOutside={(event) => event.preventDefault()}
          >
            <DialogTitle asChild><span className="sr-only">{title}</span></DialogTitle>
            <DialogClose asChild>
              <Button aria-label="Close dialog" className="sticky top-0 z-10 ml-auto flex bg-card" size="icon-operational" type="button" variant="ghost">
                <X aria-hidden="true" />
              </Button>
            </DialogClose>
            {content}
          </DialogContent>
        </Dialog>
      )}>{children}</DeferredFormDialog>
    </DismissContext.Provider>
  );
}
