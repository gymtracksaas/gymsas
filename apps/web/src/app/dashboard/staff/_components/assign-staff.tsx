"use client";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { ArrowRight, CheckCircle2, MinusCircle, PlusCircle, X } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";

import { PRIMARY_ACTION_CLASS, SECONDARY_ACTION_CLASS } from "@/components/actions";
import {
  confirmAssignmentAction,
  previewAssignmentAction,
  type AssignmentPreviewResult,
} from "../actions";
import type { StaffRoleDefinition, StaffRolePermission } from "../../roles/contracts";
import type { StaffAssignmentPreview } from "../contracts";
import { StaffResultMessage } from "./staff-result-message";

type DialogPhase =
  | { kind: "review" }
  | { kind: "applied"; message: string }
  | { kind: "refused"; message: string; unknown: boolean };

type PageResult = { tone: "success" | "error" | "warning"; title?: string; message: string };

export function AssignStaffForm({
  organizationId,
  staffMembershipId,
  staffName,
  currentRoleId,
  currentSiteIds,
  roles,
  sites,
  permissions,
}: {
  organizationId: string;
  staffMembershipId: string;
  staffName: string;
  currentRoleId: string | null;
  currentSiteIds: string[];
  roles: StaffRoleDefinition[];
  sites: { id: string; name: string }[];
  permissions: StaffRolePermission[];
}) {
  const [roleId, setRoleId] = useState(currentRoleId ?? "");
  const [siteIds, setSiteIds] = useState<string[]>(currentSiteIds);
  const [preview, setPreview] = useState<StaffAssignmentPreview | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [phase, setPhase] = useState<DialogPhase>({ kind: "review" });
  const [result, setResult] = useState<PageResult | null>(null);
  const [unknown, setUnknown] = useState(false);
  const [pending, startTransition] = useTransition();
  const previewButton = useRef<HTMLButtonElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const appliedHeading = useRef<HTMLHeadingElement>(null);
  const [applying, setApplying] = useState(false);

  const siteName = (id: string) =>
    sites.find((site) => site.id.toLowerCase() === id.toLowerCase())?.name ?? "Unavailable site";
  const permissionName = (key: string) =>
    permissions.find((permission) => permission.key === key)?.label ?? key;

  function toggleSite(id: string) {
    setSiteIds((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
    setPreview(null);
  }

  function requestPreview() {
    if (!roleId || pending || unknown) return;
    setResult(null);
    startTransition(async () => {
      const response: AssignmentPreviewResult = await previewAssignmentAction({
        organizationId,
        staffMembershipId,
        customRoleId: roleId,
        siteIds,
      });
      if (response.ok && response.preview) {
        setPreview(response.preview);
        setPhase({ kind: "review" });
        setDialogOpen(true);
      } else {
        setPreview(null);
        setResult({ tone: "error", message: response.message });
      }
    });
  }

  function confirm() {
    if (!preview || pending || unknown || applying || phase.kind !== "review") return;
    setApplying(true);
    const intent = preview.intent;
    startTransition(async () => {
      try {
        const response = await confirmAssignmentAction({
          organizationId,
          staffMembershipId,
          intent,
        });
        if (response.ok) {
          setPhase({ kind: "applied", message: response.message });
          setResult({ tone: "success", title: "Access updated", message: response.message });
          setPreview(null);
        } else if (response.unknown) {
          setUnknown(true);
          setPhase({ kind: "refused", message: response.message, unknown: true });
        } else {
          setPreview(null);
          setDialogOpen(false);
          setResult({ tone: "error", title: "Review the change again", message: response.message });
        }
      } finally {
        setApplying(false);
      }
    });
  }

  function closeDialog() {
    if (applying) return;
    setDialogOpen(false);
    if (phase.kind !== "applied") setPreview(null);
  }

  useEffect(() => {
    if (phase.kind === "applied" && dialogOpen) appliedHeading.current?.focus();
  }, [phase.kind, dialogOpen]);

  const unchanged = preview !== null
    && preview.currentRole.id === preview.proposedRole.id
    && preview.addedSiteIds.length === 0
    && preview.removedSiteIds.length === 0
    && preview.effectiveAdded.length === 0
    && preview.effectiveRemoved.length === 0;
  const losesLastSite = preview !== null && preview.proposedSiteIds.length === 0 && preview.removedSiteIds.length > 0;

  return (
    <div className="grid gap-4">
      <label className="grid gap-1 text-sm">
        Replacement custom role
        <NativeSelect
          className="rounded-lg border border-border bg-background px-3 py-2"
          disabled={pending || unknown}
          onChange={(event) => { setRoleId(event.target.value); setPreview(null); }}
          value={roleId}
        >
          <option disabled value="">Select one role</option>
          {roles.map((role) => (
            <option key={role.id} value={role.id}>{role.name}</option>
          ))}
        </NativeSelect>
      </label>
      <fieldset className="grid gap-2">
        <legend className="text-sm font-semibold">Complete site access</legend>
        <p className="text-sm text-muted-foreground">
          The checked sites replace this employee&apos;s site access. Leaving all
          unchecked removes every site-scoped grant; organization-wide plan
          permissions still follow the selected role.
        </p>
        {sites.map((site) => (
          <label className="flex items-center gap-2 text-sm" key={site.id}>
            <input
              checked={siteIds.includes(site.id)}
              disabled={pending || unknown}
              onChange={() => toggleSite(site.id)}
              type="checkbox"
            />
            {site.name}
          </label>
        ))}
        {sites.length === 0 ? <p className="text-sm text-muted-foreground">There are no sites in this gym.</p> : null}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="unstyled"
          className={SECONDARY_ACTION_CLASS}
          disabled={pending || unknown || !roleId}
          onClick={requestPreview}
          ref={previewButton}
          type="button"
        >
          {pending && !dialogOpen ? "Preparing preview…" : "Preview exact change"}
        </Button>
      </div>
      {result ? (
        <div ref={resultRef}>
          <StaffResultMessage message={result.message} title={result.title} tone={result.tone} />
        </div>
      ) : null}

      <Dialog
        onOpenChange={(open) => { if (!open) closeDialog(); }}
        open={dialogOpen && (preview !== null || phase.kind === "applied")}
      >
        <DialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            previewButton.current?.focus();
          }}
          onEscapeKeyDown={(event) => { if (applying) event.preventDefault(); }}
          onPointerDownOutside={(event) => { if (applying) event.preventDefault(); }}
        >
          {phase.kind === "applied" ? (
            <div className="grid gap-4">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-success text-success-foreground">
                  <CheckCircle2 aria-hidden="true" className="size-5" />
                </span>
                <div className="min-w-0 space-y-1">
                  <DialogTitle className="text-lg font-semibold leading-snug text-success-foreground outline-none" ref={appliedHeading} tabIndex={-1}>
                    Access updated
                  </DialogTitle>
                  <DialogDescription className="break-words text-sm text-muted-foreground">
                    {staffName}: {phase.message}
                  </DialogDescription>
                </div>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                <Button className={PRIMARY_ACTION_CLASS} onClick={() => setDialogOpen(false)} type="button" variant="unstyled">Close</Button>
              </div>
            </div>
          ) : preview ? (
            <div className="grid gap-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <DialogTitle className="break-words text-lg font-semibold leading-snug text-foreground">
                    Change access for {staffName}?
                  </DialogTitle>
                  <DialogDescription className="text-sm text-muted-foreground">
                    {unchanged
                      ? "The selected role and sites are the current ones."
                      : "Review the change before confirming. Nothing is saved until you confirm."}
                  </DialogDescription>
                </div>
                <Button aria-label="Close dialog" className="shrink-0" disabled={pending} onClick={closeDialog} size="icon-operational" type="button" variant="ghost">
                  <X aria-hidden="true" className="size-4" />
                </Button>
              </div>

              {unchanged ? (
                <p className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-foreground" role="status">
                  Nothing to change.
                </p>
              ) : (
                <dl className="grid gap-3 text-sm">
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Role</dt>
                    <dd className="mt-1 flex flex-wrap items-center gap-2 break-words text-foreground">
                      <span>{preview.currentRole.name ?? "Unavailable role"}</span>
                      {preview.currentRole.id !== preview.proposedRole.id ? (
                        <>
                          <ArrowRight aria-hidden="true" className="size-4 text-muted-foreground" />
                          <span className="sr-only">changes to</span>
                          <span className="font-semibold">{preview.proposedRole.name ?? "Unavailable role"}</span>
                        </>
                      ) : (
                        <span className="text-muted-foreground">(unchanged)</span>
                      )}
                    </dd>
                  </div>
                  {preview.removedSiteIds.length ? (
                    <div>
                      <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Sites removed</dt>
                      <dd className="mt-1 break-words text-foreground">{preview.removedSiteIds.map(siteName).join(", ")}</dd>
                    </div>
                  ) : null}
                  {preview.addedSiteIds.length ? (
                    <div>
                      <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Sites added</dt>
                      <dd className="mt-1 break-words text-foreground">{preview.addedSiteIds.map(siteName).join(", ")}</dd>
                    </div>
                  ) : null}
                  {preview.effectiveRemoved.length ? (
                    <div className="rounded-lg border border-danger-border bg-danger/50 px-3 py-2.5 text-danger-foreground">
                      <dt className="flex items-center gap-1.5 font-semibold"><MinusCircle aria-hidden="true" className="size-4" />Can no longer</dt>
                      <dd className="mt-1">
                        <ul className="list-disc space-y-0.5 pl-5">
                          {preview.effectiveRemoved.map((key) => <li className="break-words" key={key}>{permissionName(key)}</li>)}
                        </ul>
                      </dd>
                    </div>
                  ) : null}
                  {preview.effectiveAdded.length ? (
                    <div className="rounded-lg border border-success-border bg-success px-3 py-2.5 text-success-foreground">
                      <dt className="flex items-center gap-1.5 font-semibold"><PlusCircle aria-hidden="true" className="size-4" />Can now</dt>
                      <dd className="mt-1">
                        <ul className="list-disc space-y-0.5 pl-5">
                          {preview.effectiveAdded.map((key) => <li className="break-words" key={key}>{permissionName(key)}</li>)}
                        </ul>
                      </dd>
                    </div>
                  ) : null}
                </dl>
              )}

              {losesLastSite ? (
                <p className="rounded-lg border border-warning-border bg-warning/40 px-4 py-3 text-sm text-warning-foreground">
                  <AlertText name={staffName} />
                </p>
              ) : null}

              {phase.kind === "refused" ? (
                <StaffResultMessage message={phase.message} tone="warning" />
              ) : null}

              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button className={SECONDARY_ACTION_CLASS} disabled={applying} onClick={closeDialog} type="button" variant="unstyled">
                  {unchanged || phase.kind === "refused" ? "Close" : "Cancel"}
                </Button>
                {!unchanged && phase.kind === "review" ? (
                  <Button className={PRIMARY_ACTION_CLASS} disabled={pending || unknown} onClick={confirm} type="button" variant="unstyled">
                    {pending ? "Applying…" : "Confirm change"}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AlertText({ name }: { name: string }) {
  return <>{name} will not see any site until you assign one.</>;
}
