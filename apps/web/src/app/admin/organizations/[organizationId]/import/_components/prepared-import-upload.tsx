"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { uploadPreparedImport, type PreparedImportCheck } from "@/lib/prepared-import";
import { ActionError, buttonClass, ghostButtonClass, inputClass, labelClass } from "../../_components/form-controls";

function CheckResult({ check }: { check: PreparedImportCheck }) {
  const { counts, freePlaces, errors, columns } = check;
  const hidden = counts.error - errors.length;
  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {([["Rows", counts.total], ["Ready", counts.ready], ["Possible duplicates", counts.duplicate], ["To correct", counts.error]] as const)
          .map(([name, value]) => (
            <div key={name} className="rounded-xl border border-border bg-background/60 p-3">
              <dt className="text-xs text-muted-foreground">{name}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
      </dl>
      {freePlaces !== null && counts.ready > freePlaces ? (
        <p className="text-sm text-warning-foreground">
          The gym has {freePlaces} free {freePlaces === 1 ? "place" : "places"} in its plan. The Owner chooses which rows to import.
        </p>
      ) : null}
      <div>
        <h3 className="text-sm font-semibold">Columns</h3>
        <ul className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          {columns.map(({ header, label }, index) => (
            <li key={`${header}-${index}`} className="[overflow-wrap:anywhere]">
              {header || "Column without a title"}: <span className="text-muted-foreground">{label ?? "ignored"}</span>
            </li>
          ))}
        </ul>
      </div>
      {errors.length > 0 ? (
        <div>
          <h3 className="text-sm font-semibold">Rows to correct in the file</h3>
          <ul className="mt-2 max-h-72 space-y-1 overflow-y-auto text-sm" tabIndex={0} aria-label="Rows to correct in the file">
            {errors.map(({ rowNumber, messages }) => (
              <li key={rowNumber}><span className="font-medium tabular-nums">Row {rowNumber}</span>: {messages.join(". ")}.</li>
            ))}
          </ul>
          {hidden > 0 ? <p className="mt-2 text-sm text-muted-foreground">{hidden} more rows are not shown. Correct these first.</p> : null}
        </div>
      ) : null}
    </div>
  );
}

export function PreparedImportUpload({ organizationId, organizationName, sites }: {
  organizationId: string;
  organizationName: string;
  sites: readonly { readonly id: string; readonly name: string }[];
}) {
  const router = useRouter();
  const id = useId();
  const [siteId, setSiteId] = useState(sites.length === 1 ? sites[0]?.id ?? "" : "");
  const [file, setFile] = useState<File | null>(null);
  const [identified, setIdentified] = useState(false);
  const [check, setCheck] = useState<PreparedImportCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"check" | "send" | null>(null);

  function changed() {
    setCheck(null);
    setError(null);
  }

  async function run(action: "check" | "send") {
    if (!file || !siteId || busy) return;
    setBusy(action);
    setError(null);
    const result = await uploadPreparedImport({ organizationId, siteId, file, send: action === "send" });
    setBusy(null);
    if (result.ok) {
      setCheck(result.check);
      if (action === "send") router.refresh();
      return;
    }
    if (result.signedOut) {
      router.replace("/login");
      return;
    }
    setError(result.message);
    if (action === "check") setCheck(null);
    if (action === "send") router.refresh();
  }

  return (
    <div className="mt-5 space-y-5" aria-busy={busy !== null}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="min-w-0">
          <label className={labelClass} htmlFor={`${id}-site`}>Site of {organizationName}</label>
          <select id={`${id}-site`} className={`${inputClass} min-h-11`} disabled={busy !== null} value={siteId}
            onChange={(event) => { setSiteId(event.target.value); changed(); }}>
            <option value="">Choose a site</option>
            {sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
          </select>
        </div>
        <div className="min-w-0">
          <label className={labelClass} htmlFor={`${id}-file`}>Member file</label>
          <input id={`${id}-file`} aria-describedby={`${id}-hint`} type="file" className={`${inputClass} min-h-11`}
            accept=".csv,.xlsx,.xls" disabled={busy !== null}
            onChange={(event) => { setFile(event.target.files?.[0] ?? null); changed(); }} />
        </div>
      </div>
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        CSV, XLSX or XLS, at most 5 MB and 2,000 rows. Only the first sheet is read. Checking stores no row. After you correct a file, choose it again.
      </p>
      <Button variant="unstyled" className={`${check ? ghostButtonClass : buttonClass} min-h-11`} type="button"
        disabled={!file || !siteId || busy !== null} onClick={() => void run("check")}>
        {busy === "check" ? "Checking…" : "Check the file"}
      </Button>
      <ActionError message={error} />
      <div aria-live="polite">{check ? <CheckResult check={check} /> : null}</div>
      {check ? (
        <div className="space-y-4 border-t border-border/80 pt-5">
          <label className="flex min-h-11 items-start gap-3 text-sm">
            <input type="checkbox" className="mt-0.5 size-5 shrink-0" checked={identified} disabled={busy !== null}
              onChange={(event) => setIdentified(event.target.checked)} />
            <span>The request came through our official contact, from the registered email or phone of the Owner of {organizationName}.</span>
          </label>
          <Button variant="unstyled" className={`${buttonClass} min-h-11`} type="button"
            disabled={!identified || busy !== null} onClick={() => void run("send")}>
            {busy === "send" ? "Sending…" : `Send to the Owner of ${organizationName}`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
