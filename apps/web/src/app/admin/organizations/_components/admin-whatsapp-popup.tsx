"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { FieldLabel, operationalFieldClass } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/select";
import type { AdminWhatsappTarget } from "@/lib/api/admin-subscriptions";
import { checkAdminWhatsappAction } from "../../subscription-actions";
import {
  ADMIN_WHATSAPP_LANGUAGES,
  buildOwnerWhatsappHref,
  buildOwnerWhatsappMessage,
  hasValidOwnerWhatsappPhone,
  type AdminWhatsappLanguage,
} from "./admin-whatsapp-message";

export function AdminWhatsappButton({
  organizationId,
  organizationName,
  compact = false,
}: {
  organizationId: string;
  organizationName: string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [target, setTarget] = useState<AdminWhatsappTarget | null>(null);
  const [language, setLanguage] = useState<AdminWhatsappLanguage>("fr");
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState(false);
  const languageId = useId();
  const messageId = useId();

  async function openPopup() {
    setOpen(true);
    setLoading(true);
    setError("");
    setCopied(false);
    const result = await checkAdminWhatsappAction(organizationId);
    setLoading(false);
    if (!result.ok) {
      setTarget(null);
      setError(result.message);
      return;
    }
    setTarget(result.target);
    setMessage(buildOwnerWhatsappMessage(result.target, language));
  }

  function changeLanguage(next: AdminWhatsappLanguage) {
    setLanguage(next);
    setCopied(false);
    if (target) setMessage(buildOwnerWhatsappMessage(target, next));
  }

  async function copyMessage() {
    if (!message.trim()) return;
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  function openWhatsapp() {
    if (!target) return;
    const href = buildOwnerWhatsappHref(target.phone, message);
    if (!href) return;
    window.open(href, "_blank", "noopener,noreferrer");
  }

  const phoneValid = target ? hasValidOwnerWhatsappPhone(target.phone) : false;

  return (
    <>
      <Button
        onClick={openPopup}
        size={compact ? "compact" : "operational"}
        type="button"
        variant="outline"
      >
        WhatsApp
      </Button>
      <Dialog open={open} onOpenChange={(next) => { if (!next) setOpen(false); }}>
        <DialogContent>
          <DialogHeader description={organizationName} title="WhatsApp owner message" />
          {loading ? (
            <p className="mt-4 text-sm text-muted-foreground" role="status">
              Checking admin access and loading the current gym phone...
            </p>
          ) : error ? (
            <p className="mt-4 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : target ? (
            <div className="mt-4 space-y-4">
              <dl className="grid grid-cols-2 gap-3 rounded-xl border border-border bg-muted/30 p-3 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">Owner</dt>
                  <dd className="font-medium">{target.ownerName ?? "No owner name"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Phone</dt>
                  <dd className="font-mono text-xs">{target.phone ?? "No valid phone"}</dd>
                </div>
              </dl>
              {!phoneValid ? (
                <p className="text-sm text-warning-foreground" role="status">
                  This gym has no valid phone number. You can still copy the message below.
                </p>
              ) : null}
              <div>
                <FieldLabel htmlFor={languageId}>Language</FieldLabel>
                <NativeSelect
                  id={languageId}
                  onChange={(event) => changeLanguage(event.target.value as AdminWhatsappLanguage)}
                  value={language}
                >
                  {ADMIN_WHATSAPP_LANGUAGES.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </NativeSelect>
              </div>
              <div>
                <FieldLabel htmlFor={messageId}>Message (editable)</FieldLabel>
                <textarea
                  className={`${operationalFieldClass} mt-1 min-h-28 w-full py-2`}
                  id={messageId}
                  onChange={(event) => { setMessage(event.target.value); setCopied(false); }}
                  value={message}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Nothing is saved or sent automatically. Send manually from the team WhatsApp account.
                </p>
              </div>
              {copied ? <p className="text-xs text-success-foreground" role="status">Message copied.</p> : null}
            </div>
          ) : null}
          <div className="mt-5">
            <DialogActions>
              <Button onClick={() => setOpen(false)} size="operational" type="button" variant="outline">
                Close
              </Button>
              <Button disabled={!target || !message.trim()} onClick={copyMessage} size="operational" type="button" variant="outline">
                Copy message
              </Button>
              <Button disabled={!target || !phoneValid || !message.trim()} onClick={openWhatsapp} size="operational" type="button">
                Ouvrir WhatsApp
              </Button>
            </DialogActions>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
