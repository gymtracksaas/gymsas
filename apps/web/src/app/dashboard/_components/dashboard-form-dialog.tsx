"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { MeContextOrganization, SelectedWorkspace } from "@/lib/api/me-context";
import { Dialog, DialogClose, DialogContent, DialogTitle, focusFirstField } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DiscardChangesDialog, UnsavedChangesProvider, useSurroundingUnsavedChanges, useUnsavedChanges } from "@/components/unsaved-changes";
import { FormOutcome } from "./form-outcome";
import { DeferredFormDialog } from "./deferred-form-dialog";
import { messageScope } from "./member-message/organization-scope";
import { MessageScopeProvider } from "./member-message/message-scope";
import { createFormHistory } from "@/lib/form-history";
import { claimFormHistorySettle } from "@/lib/form-history-settle";

const DismissContext = createContext<(() => void) | null>(null);

export function FormCancelLink({ href, fullPage, ...props }: Omit<ComponentProps<typeof Link>, "href"> & { href: string; fullPage?: boolean }) {
  const dismiss = useContext(DismissContext);
  const guard = useSurroundingUnsavedChanges();
  const router = useRouter();
  return <Link prefetch={false} {...props} href={href} onNavigate={(event) => {
    if (dismiss) {
      event.preventDefault();
      dismiss();
    } else if (fullPage) {
      event.preventDefault();
      const leave = () => window.location.assign(href);
      if (guard) guard.run(leave);
      else leave();
    } else if (guard?.isChanged()) {
      event.preventDefault();
      guard.run(() => router.push(href));
    }
  }} />;
}

export function useDialogDismiss() {
  return useContext(DismissContext);
}

export function FormDialogBody({ children, organization }: {
  children: ReactNode;
  organization?: MeContextOrganization;
  workspace?: Pick<SelectedWorkspace, "organizationCount" | "user" | "announcementSummary" | "accessFingerprint">;
  back?: { href: string; label: string; fullPage?: boolean };
}) {
  return <div className="space-y-4 [&_[data-slot=card]]:max-w-none [&_[data-slot=card]]:overflow-visible [&_[data-slot=card]]:rounded-none [&_[data-slot=card]]:p-0 [&_[data-slot=card]]:ring-0 [&_h1]:pr-10 [&_h1]:text-lg sm:[&_h1]:text-xl">
    {organization ? <MessageScopeProvider scope={messageScope(organization)}>{children}</MessageScopeProvider> : children}
  </div>;
}

function recordOpener(focused: Element | null): HTMLElement | null {
  const link = Array.from(document.links).find(item => item.pathname === window.location.pathname && !item.closest('[role="dialog"]'));
  if (link) return link;
  return focused instanceof HTMLElement && focused !== document.body && !focused.closest('[role="dialog"]') ? focused : null;
}

export function DashboardFormDialog({ title, wide, record = false, children }: {
  title: string;
  wide?: boolean;
  record?: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const opener = useRef<HTMLElement | null>(null);
  const changes = useUnsavedChanges({ beforeUnload: true });
  const { isChanged, run, saved: forgetChanges } = changes;
  const [{ history, disposeSettle }] = useState(() => {
    const pending: {
      settleCleanup: (() => void) | null;
      history: ReturnType<typeof createFormHistory> | null;
    } = { settleCleanup: null, history: null };
    const created = createFormHistory({
      push: () => window.history.pushState(window.history.state, "", window.location.href),
      go: (delta, reason) => {
        if (reason === "settle") {
          pending.settleCleanup?.();
          return new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              pending.settleCleanup = null;
              pending.history?.traversed(true);
              resolve();
            };
            const release = claimFormHistorySettle(window.location.href, finish, () => {
              pending.settleCleanup = null;
              resolve();
            });
            pending.settleCleanup = () => {
              release();
              finish();
            };
            window.history.go(-1);
          });
        }
        if (delta === -1) router.back();
        else window.history.go(delta);
        return undefined;
      },
      isChanged,
      ask: run,
    });
    pending.history = created;
    return {
      history: created,
      disposeSettle: () => {
        pending.settleCleanup?.();
        pending.settleCleanup = null;
      },
    };
  });
  const saved = useCallback(async () => {
    forgetChanges();
    await new Promise<void>((resolve) => {
      window.setTimeout(() => {
        void Promise.resolve(history.settle()).then(resolve, resolve);
      }, 0);
    });
  }, [forgetChanges, history]);
  const guard = useMemo(() => ({ ...changes, saved }), [changes, saved]);

  useEffect(() => {
    const { pathname } = window.location;
    const onEdit = () => history.edited();
    const onPopState = () => history.traversed(window.location.pathname === pathname);
    document.addEventListener("input", onEdit);
    document.addEventListener("change", onEdit);
    window.addEventListener("popstate", onPopState);
    return () => {
      document.removeEventListener("input", onEdit);
      document.removeEventListener("change", onEdit);
      window.removeEventListener("popstate", onPopState);
      disposeSettle();
    };
  }, [disposeSettle, history]);

  function dismiss() {
    if (!history.isLeaving()) guard.run(history.leave);
  }

  return (
    <DismissContext.Provider value={dismiss}>
      <UnsavedChangesProvider guard={guard}>
        <FormOutcome dismiss={dismiss}>{confirmation => (
          <DeferredFormDialog pendingLabel={record ? "Chargement de la fiche" : undefined} onDismiss={dismiss} renderDialog={(open, content) => (
            <Dialog open={open} onOpenChange={(open) => { if (!open) dismiss(); }}>
              <DialogContent
                aria-describedby={undefined}
                className={cn(wide && "max-sm:h-dvh max-sm:max-h-dvh max-sm:rounded-none", record && "data-[aria-hidden=true]:invisible")}
                size={wide ? "wide" : "default"}
                onOpenAutoFocus={(event) => {
                  const focusedElement = document.activeElement;
                  const destination = window.location.href;
                  opener.current = focusedElement instanceof HTMLAnchorElement && focusedElement.href === destination
                    ? focusedElement
                    : Array.from(document.links).find(link => link.href === destination && !link.closest('[role="dialog"]')) ?? (record ? recordOpener(focusedElement) : null);
                  if (!record) focusFirstField(event);
                }}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  if (history.isLeaving() && opener.current?.isConnected) opener.current.focus({ preventScroll: true });
                }}
                onPointerDownOutside={(event) => event.preventDefault()}
              >
                {confirmation ?? <>
                  <DialogTitle asChild><span className="sr-only">{title}</span></DialogTitle>
                  <div className="sticky top-0 z-20 flex h-0 justify-end">
                    <DialogClose asChild>
                      <Button aria-label="Fermer la fenêtre" className="-mt-1.5 -mr-2 shrink-0 bg-card" size="icon-operational" type="button" variant="ghost">
                        <X aria-hidden="true" />
                      </Button>
                    </DialogClose>
                  </div>
                  {content}
                </>}
                <DiscardChangesDialog guard={guard} />
              </DialogContent>
            </Dialog>
          )}>{confirmation ? null : children}</DeferredFormDialog>
        )}</FormOutcome>
      </UnsavedChangesProvider>
    </DismissContext.Provider>
  );
}
