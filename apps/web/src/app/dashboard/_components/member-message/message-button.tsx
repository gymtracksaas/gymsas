"use client";

import dynamic from "next/dynamic";
import { useCallback, useRef, useState, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import type { MessageSubject } from "./message-body";
import { useMessageScope } from "./message-scope";

const MessagePopup = dynamic(() => import("./message-popup"), {
  ssr: false,
  loading: () => <p className="fixed right-4 bottom-4 z-50 rounded-lg border border-border bg-card px-4 py-2 shadow-lg" role="status" lang="fr-MA">Chargement…</p>,
});

export function MessageButton({ onPhoneChange, subject, ...props }: { onPhoneChange?: (phone: string | null) => void; subject: MessageSubject } & Omit<ComponentProps<typeof Button>, "asChild" | "onClick" | "ref" | "type">) {
  const scope = useMessageScope();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [known, setKnown] = useState<{ received: string | null; phone: string | null } | null>(null);
  const received = subject.phone;
  const phone = known?.received === received ? known.phone : received;
  const close = useCallback(() => setOpen(false), []);
  const rememberPhone = useCallback((next: string | null) => {
    setKnown({ received, phone: next });
    onPhoneChange?.(next);
  }, [onPhoneChange, received]);

  return (
    <>
      <Button {...props} aria-haspopup="dialog" disabled={!scope} onClick={() => setOpen(true)} ref={trigger} type="button" />
      {open && scope ? (
        <MessagePopup
          onClose={close}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus({ preventScroll: true });
          }}
          onPhoneChange={rememberPhone}
          scope={scope}
          subject={{ ...subject, phone }}
        />
      ) : null}
    </>
  );
}
