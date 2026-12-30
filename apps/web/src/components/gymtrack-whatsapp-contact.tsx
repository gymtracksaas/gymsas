"use client";

import { useId, useState } from "react";
import { Check, Copy, ExternalLink, MessageCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogActions, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { FieldLabel, operationalFieldClass } from "@/components/ui/field";
import {
  GYMTRACK_WHATSAPP_LABEL,
  buildGymtrackWhatsappHref,
  buildGymtrackWhatsappMessage,
  isGymtrackWhatsappMessageTooLong,
  resolveGymtrackWhatsappContact,
  type GymtrackContactContext,
  type GymtrackWhatsappContact,
} from "@/lib/gymtrack-contact";
import { cn } from "@/lib/utils";

type CopyTarget = "phone" | "message" | null;

export function GymtrackWhatsappContact({
  context,
  gymName,
  planName,
  lead,
  compact = false,
  showUnavailableNotice = false,
  contactOverride,
  className,
}: {
  context: GymtrackContactContext;
  gymName?: string | null;
  planName?: string | null;
  lead?: string;
  compact?: boolean;
  showUnavailableNotice?: boolean;
  contactOverride?: GymtrackWhatsappContact | null;
  className?: string;
}) {
  const contact = contactOverride !== undefined ? contactOverride : resolveGymtrackWhatsappContact();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState<CopyTarget>(null);
  const [copyError, setCopyError] = useState(false);
  const messageId = useId();
  const hintId = useId();

  if (!contact) {
    if (context === "suspension") {
      return (
        <p className={cn("text-sm leading-relaxed text-muted-foreground", className)}>
          Contactez l’équipe GymTrack.
        </p>
      );
    }
    if (!showUnavailableNotice) return null;
    return (
      <p className={cn("text-xs leading-relaxed text-muted-foreground", className)}>
        Contact WhatsApp momentanément indisponible.
      </p>
    );
  }

  function handleOpen() {
    setMessage(buildGymtrackWhatsappMessage({ context, gymName, planName }));
    setCopied(null);
    setCopyError(false);
    setOpen(true);
  }

  async function handleCopy(target: Exclude<CopyTarget, null>, value: string) {
    if (!value.trim()) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(target);
      setCopyError(false);
    } catch {
      setCopied(null);
      setCopyError(true);
    }
  }

  const trimmed = message.trim();
  const tooLong = trimmed.length > 0 && isGymtrackWhatsappMessageTooLong(contact, trimmed);
  const href = trimmed.length > 0 && !tooLong ? buildGymtrackWhatsappHref(contact, trimmed) : "";

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {lead ? (
        <p className={cn("text-sm leading-relaxed", compact ? "text-current" : "text-muted-foreground")}>
          {lead}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          className="min-h-11 max-w-full whitespace-normal text-left"
          onClick={handleOpen}
          size="operational"
          type="button"
          variant="outline"
        >
          <MessageCircle aria-hidden="true" className="size-4 shrink-0" />
          <span>{GYMTRACK_WHATSAPP_LABEL}</span>
        </Button>
        <span className="text-sm text-muted-foreground">
          WhatsApp :{" "}
          <span className="font-mono text-foreground tabular-nums select-all">
            {contact.displayPhone}
          </span>
        </span>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader
            description="Vérifiez ou modifiez votre message avant d’ouvrir WhatsApp."
            title={GYMTRACK_WHATSAPP_LABEL}
          />
          <div className="mt-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/30 p-3">
              <dl className="min-w-0 space-y-0.5 text-sm">
                <dt className="text-xs text-muted-foreground">Équipe GymTrack</dt>
                <dd className="font-mono text-sm font-medium text-foreground tabular-nums select-all">
                  {contact.displayPhone}
                </dd>
              </dl>
              <Button
                className="min-h-11 shrink-0"
                onClick={() => {
                  void handleCopy("phone", contact.displayPhone);
                }}
                size="compact"
                type="button"
                variant="outline"
              >
                {copied === "phone" ? (
                  <>
                    <Check aria-hidden="true" className="size-4" />
                    <span>Numéro copié</span>
                  </>
                ) : (
                  <>
                    <Copy aria-hidden="true" className="size-4" />
                    <span>Copier le numéro</span>
                  </>
                )}
              </Button>
            </div>

            <div>
              <FieldLabel htmlFor={messageId}>Message WhatsApp</FieldLabel>
              <textarea
                aria-describedby={hintId}
                className={cn(operationalFieldClass, "mt-1.5 h-auto min-h-28 py-2.5")}
                id={messageId}
                onChange={(event) => {
                  setMessage(event.target.value);
                  setCopied(null);
                  setCopyError(false);
                }}
                rows={4}
                value={message}
              />
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground" id={hintId}>
                Vous envoyez ce message depuis votre propre WhatsApp. Vos coordonnées ne sont pas ajoutées automatiquement.
              </p>
            </div>

            {trimmed.length === 0 ? (
              <p className="text-sm text-warning-foreground" role="status">
                Écrivez un message avant d’ouvrir WhatsApp.
              </p>
            ) : null}

            {tooLong ? (
              <p className="text-sm text-warning-foreground" role="status">
                Ce message est trop long pour un lien WhatsApp. Raccourcissez-le ou copiez-le.
              </p>
            ) : null}

            {copyError ? (
              <p className="text-sm text-danger-foreground" role="alert">
                Impossible de copier automatiquement. Sélectionnez le numéro ou le message manuellement.
              </p>
            ) : null}
            <p aria-live="polite" className="sr-only" role="status">
              {copied === "phone"
                ? "Numéro WhatsApp copié dans le presse-papiers."
                : copied === "message"
                  ? "Message WhatsApp copié dans le presse-papiers."
                  : ""}
            </p>
          </div>

          <DialogActions>
            <Button onClick={() => setOpen(false)} size="operational" type="button" variant="outline">
              Fermer
            </Button>
            <Button
              disabled={trimmed.length === 0}
              onClick={() => {
                void handleCopy("message", message);
              }}
              size="operational"
              type="button"
              variant="outline"
            >
              {copied === "message" ? "Message copié" : "Copier le message"}
            </Button>
            {href ? (
              <Button asChild size="operational">
                <a href={href} rel="noopener noreferrer" target="_blank">
                  <span>Ouvrir WhatsApp</span>
                  <ExternalLink aria-hidden="true" className="size-4" />
                </a>
              </Button>
            ) : (
              <Button disabled size="operational" type="button">
                Ouvrir WhatsApp
              </Button>
            )}
          </DialogActions>
        </DialogContent>
      </Dialog>
    </div>
  );
}
