"use client";

import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { MoveTarget } from "./move-member-dialog";

const MoveMemberDialog = dynamic(() => import("./move-member-dialog"), {
  ssr: false,
  loading: () => <p className="fixed right-4 bottom-4 z-50 rounded-lg border border-border bg-card px-4 py-2 shadow-lg" role="status" lang="fr-MA">Chargement…</p>,
});

export function MoveMemberButton({ target }: { target: MoveTarget }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const movedNotice = useRef("");
  const [opened, setOpened] = useState<MoveTarget | null>(null);
  const [notice, setNotice] = useState("");

  return (
    <>
      <Button
        aria-haspopup="dialog"
        onClick={() => {
          movedNotice.current = "";
          setNotice("");
          setOpened(target);
        }}
        ref={trigger}
        size="operational"
        type="button"
        variant="outline"
      >
        Changer de site
      </Button>
      <p aria-live="polite" className="order-last w-full text-sm text-muted-foreground empty:sr-only" role="status">{notice}</p>
      {opened ? (
        <MoveMemberDialog
          onClose={() => setOpened(null)}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            setNotice(movedNotice.current);
            (trigger.current ?? document.getElementById("member-heading"))?.focus({ preventScroll: true });
          }}
          onMoved={(message) => { movedNotice.current = message; }}
          target={opened}
        />
      ) : null}
    </>
  );
}
