"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions, DialogContent, DialogHeader, focusFirstField } from "@/components/ui/dialog";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { MessageBody, type MessageSubject } from "./message-body";
import type { MessageScope } from "./message-scope";
import { newMessageDraft } from "./sent-question";
import { useSavedTexts } from "./use-saved-texts";
import { useSessionEnd } from "./use-session-end";

export default function MessagePopup({ subject, scope, onClose, onCloseAutoFocus, onPhoneChange }: {
  subject: MessageSubject;
  scope: MessageScope;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onPhoneChange: (phone: string | null) => void;
}) {
  const [draft, setDraft] = useState(() => newMessageDraft("fr", () => crypto.randomUUID()));
  const savedTexts = useSavedTexts(scope.organizationId);
  const [denied, setDenied] = useState("");
  const [revision] = useState(currentSessionRevision);
  const accessRefused = useRef(false);
  const router = useRouter();
  useSessionEnd(revision, onClose);

  function close() {
    onClose();
    if (accessRefused.current) router.refresh();
  }

  if (denied) {
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent aria-describedby={undefined} lang="fr-MA" nested onCloseAutoFocus={onCloseAutoFocus}>
          <DialogHeader title="Message WhatsApp" />
          <p className="mt-2 text-sm" role="alert">{denied}</p>
          <div className="mt-5"><DialogActions><Button onClick={close} size="operational" type="button" variant="outline">Fermer</Button></DialogActions></div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent
        lang="fr-MA"
        nested
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={focusFirstField}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader description={subject.name} title="Message WhatsApp" />
        <MessageBody
          draft={draft}
          onAccessRefused={() => { accessRefused.current = true; }}
          onDenied={setDenied}
          onDraft={setDraft}
          onLeave={onClose}
          onPhoneChange={onPhoneChange}
          revision={revision}
          savedTexts={savedTexts}
          scope={scope}
          subject={subject}
        />
      </DialogContent>
    </Dialog>
  );
}
