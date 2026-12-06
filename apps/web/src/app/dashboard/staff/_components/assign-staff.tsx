"use client";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { useState, useTransition } from "react";

import { SECONDARY_ACTION_CLASS } from "@/components/actions";
import {
  confirmAssignmentAction,
  previewAssignmentAction,
  type AssignmentPreviewResult,
} from "../actions";
import type { StaffRoleDefinition } from "../../roles/contracts";
import type { StaffAssignmentPreview } from "../contracts";

/**
 * Owner preview/confirm for one employee's role and complete site set.
 *
 * The preview is read-only. Confirmation sends only the reviewed intent. On a
 * conflict the stale preview is discarded while the Owner's selection is kept;
 * an unknown outcome blocks further confirmation until the page is reloaded,
 * and nothing is retried automatically.
 */
export function AssignStaffForm({
  organizationId,
  staffMembershipId,
  currentRoleId,
  currentSiteIds,
  roles,
  sites,
}: {
  organizationId: string;
  staffMembershipId: string;
  currentRoleId: string | null;
  currentSiteIds: string[];
  roles: StaffRoleDefinition[];
  sites: { id: string; name: string }[];
}) {
  const [roleId, setRoleId] = useState(currentRoleId ?? "");
  const [siteIds, setSiteIds] = useState<string[]>(currentSiteIds);
  const [preview, setPreview] = useState<StaffAssignmentPreview | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [unknown, setUnknown] = useState(false);
  const [pending, startTransition] = useTransition();

  const siteName = (id: string) =>
    sites.find((site) => site.id === id)?.name ?? id;

  function toggleSite(id: string) {
    setSiteIds((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
    setPreview(null);
  }

  function requestPreview() {
    if (!roleId || pending) return;
    setMessage(null);
    setUnknown(false);
    startTransition(async () => {
      const result: AssignmentPreviewResult = await previewAssignmentAction({
        organizationId,
        staffMembershipId,
        customRoleId: roleId,
        siteIds,
      });
      setMessage(result.message);
      setPreview(result.ok ? (result.preview ?? null) : null);
    });
  }

  function confirm() {
    if (!preview || pending || unknown) return;
    setMessage(null);
    startTransition(async () => {
      const result = await confirmAssignmentAction({
        organizationId,
        staffMembershipId,
        intent: preview.intent,
      });
      setMessage(result.message);
      setUnknown(result.unknown);
      if (!result.unknown) {
        setPreview(null);
      }
    });
  }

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
          type="button"
        >
          {pending && !preview ? "Preparing preview…" : "Preview exact change"}
        </Button>
      </div>
      {preview ? (
        <div className="grid gap-2 rounded-lg border border-border bg-background p-4 text-sm">
          <p className="font-semibold">Review before confirming</p>
          <p>
            Role: <span className="text-foreground/80">{preview.currentRole.name ?? "Unavailable"}</span>
            {" → "}
            <span className="text-success-foreground">{preview.proposedRole.name ?? "Unavailable"}</span>
          </p>
          <p>
            Sites added: {preview.addedSiteIds.length
              ? preview.addedSiteIds.map(siteName).join(", ")
              : "none"}
          </p>
          <p>
            Sites removed: {preview.removedSiteIds.length
              ? preview.removedSiteIds.map(siteName).join(", ")
              : "none"}
          </p>
          <p>
            Effective access added: {preview.effectiveAdded.length ? preview.effectiveAdded.join(", ") : "none"}
          </p>
          <p>
            Effective access removed: {preview.effectiveRemoved.length ? preview.effectiveRemoved.join(", ") : "none"}
          </p>
          <p className="text-xs text-muted-foreground">Proposal {preview.intent} expires {preview.expiresAt}.</p>
          <div className="mt-2 flex flex-wrap gap-3">
            <Button variant="unstyled"
              className="rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground disabled:opacity-50"
              disabled={pending || unknown}
              onClick={confirm}
              type="button"
            >
              {pending ? "Applying…" : "Confirm reassignment"}
            </Button>
            <Button variant="unstyled"
              className="rounded-lg border border-border px-4 py-2"
              disabled={pending}
              onClick={() => { setPreview(null); setMessage(null); }}
              type="button"
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {message ? (
        <p
          aria-live="polite"
          className="rounded-lg border border-border bg-card p-3 text-sm"
          role={unknown ? "alert" : "status"}
        >
          {message}
        </p>
      ) : null}
    </div>
  );
}
