"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DialogActions, DialogClose, DialogHeader, firstField } from "@/components/ui/dialog";
import { useSurroundingUnsavedChanges } from "@/components/unsaved-changes";

type Creation = { title: string; another: string; view: string; href: string };
const Complete = createContext<((result: Creation | string, siteId: string, refreshOnClose: boolean) => void | Promise<void>) | null>(null);
const KeptSite = createContext("");
const CloseForRecord = createContext<(() => void) | undefined>(undefined);
const Notify = createContext<(message: string) => void>(() => undefined);

export function SaveFeedback({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 3500);
    return () => window.clearTimeout(timer);
  }, [message]);
  return <Notify.Provider value={setMessage}>
    {children}
    <div aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-6 z-50 flex justify-center">
      {message && <span className="rounded-full border border-success-border bg-card px-5 py-3 text-sm font-medium text-foreground shadow-lg motion-safe:animate-in motion-safe:fade-in">{message}</span>}
    </div>
  </Notify.Provider>;
}

export function useSaveFeedback() {
  return useContext(Notify);
}

export function useKeptSite() {
  return useContext(KeptSite);
}

export function useCloseForRecord() {
  return useContext(CloseForRecord);
}

export function useDialogAction<State extends { savedHref?: string; refreshOnClose?: boolean; message: string | null }>(
  action: (state: State, data: FormData) => Promise<State>,
  outcome: Omit<Creation, "href"> | string,
) {
  const complete = useContext(Complete);
  if (!complete) return action;
  return async (state: State, data: FormData) => {
    data.set("inDialog", "true");
    const result = await action(state, data);
    const siteId = data.get("siteId");
    if (result.savedHref) await complete(typeof outcome === "string" ? outcome : { ...outcome, href: result.savedHref }, typeof siteId === "string" ? siteId : "", result.refreshOnClose === true);
    return result;
  };
}

export function FormOutcome({ children, dismiss, onView }: { children: (confirmation: ReactNode) => ReactNode; dismiss: () => void; onView?: () => void }) {
  const [keptSite, setKeptSite] = useState("");
  const [created, setCreated] = useState<Creation | null>(null);
  const guard = useSurroundingUnsavedChanges();
  const notify = useSaveFeedback();
  const heading = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const refreshPending = useRef(false);

  useEffect(() => () => {
    if (!refreshPending.current) return;
    refreshPending.current = false;
    router.refresh();
  }, [router]);

  async function complete(result: Creation | string, siteId: string, refreshOnClose: boolean) {
    if (refreshOnClose) refreshPending.current = true;
    if (typeof result === "string") {
      void guard?.saved();
      notify(result);
      dismiss();
      return;
    }
    await guard?.saved();
    setKeptSite(siteId);
    setCreated(result);
  }

  useEffect(() => {
    const root = heading.current;
    if (created) {
      root?.closest('[role="dialog"]')?.scrollTo(0, 0);
      root?.querySelector("h2")?.focus();
    }
  }, [created]);

  const confirmation = created ? (
    <div ref={heading} className="motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150">
      <DialogHeader icon={<Check />} title={created.title} />
      <DialogActions>
        <DialogClose asChild><Button variant="ghost" type="button">Fermer</Button></DialogClose>
        <Button asChild variant="outline"><Link href={created.href} onNavigate={onView} prefetch={false} scroll={onView ? false : undefined}>{created.view}</Link></Button>
        <Button type="button" onClick={() => {
          const dialog = heading.current?.closest('[role="dialog"]');
          setCreated(null);
          requestAnimationFrame(() => firstField(dialog)?.focus());
        }}>{created.another}</Button>
      </DialogActions>
    </div>
  ) : null;

  return <Complete.Provider value={complete}><KeptSite.Provider value={keptSite}><CloseForRecord.Provider value={onView}>{children(confirmation)}</CloseForRecord.Provider></KeptSite.Provider></Complete.Provider>;
}
