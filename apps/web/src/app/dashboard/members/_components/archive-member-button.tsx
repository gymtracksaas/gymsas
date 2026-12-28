"use client";

import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { RenewalTarget } from "../../deadlines/checkout-capabilities";
import { RenewButton } from "../../deadlines/checkout-triggers";
import type { ArchiveTarget } from "./archive-member-dialog";

const ArchiveMemberDialog = dynamic(() => import("./archive-member-dialog"), {
  ssr: false,
  loading: () => <p className="fixed right-4 bottom-4 z-50 rounded-lg border border-border bg-card px-4 py-2 shadow-lg" role="status" lang="fr-MA">Chargement…</p>,
});

export function ArchiveMemberButton({ target, renewal }: { target: ArchiveTarget; renewal: RenewalTarget | null }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const savedNotice = useRef("");
  const [opened, setOpened] = useState<ArchiveTarget | null>(null);
  const [notice, setNotice] = useState("");

  return (
    <>
      <Button
        aria-haspopup="dialog"
        onClick={() => {
          savedNotice.current = "";
          setNotice("");
          setOpened(target);
        }}
        ref={trigger}
        size="operational"
        type="button"
        variant="outline"
      >
        {target.archived ? "Réactiver" : "Archiver"}
      </Button>
      <div className="order-last flex w-full flex-wrap items-center gap-3 empty:hidden">
        <p aria-live="polite" className="text-sm text-muted-foreground empty:sr-only" role="status">{notice}</p>
        {notice && renewal && !target.archived ? <RenewButton membership={renewal} /> : null}
      </div>
      {opened ? (
        <ArchiveMemberDialog
          onClose={() => setOpened(null)}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            setNotice(savedNotice.current);
            (trigger.current ?? document.getElementById("member-heading"))?.focus({ preventScroll: true });
          }}
          onSaved={(message) => { savedNotice.current = message; }}
          target={opened}
        />
      ) : null}
    </>
  );
}
