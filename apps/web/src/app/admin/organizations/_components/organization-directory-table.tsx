"use client";

import Link from "next/link";
import { useState } from "react";

import {
  DIRECTORY_CELL_UNAVAILABLE,
  DIRECTORY_CLEAR_FILTERS_LABEL,
  DIRECTORY_RETRY_LABEL,
  DIRECTORY_TABLE_REGION_LABEL,
  EMPTY_ORGANIZATION_DIRECTORY_FILTERS,
  describeDirectoryResultCount,
  describeDirectoryStateCopy,
  hasActiveDirectoryFilters,
  isLifecycleStatusFilter,
  organizationDetailHref,
  resolveOrganizationDirectory,
  shouldOfferDirectoryFilters,
  type LifecycleStatusFilter,
  type OrganizationDirectoryFilters,
  type OrganizationDirectoryLoad,
  type OrganizationDirectoryRow,
  type OrganizationDirectoryView,
} from "./organization-directory.ts";
import { LifecycleStatusBadge } from "../../_components/admin-badge";

/**
 * Organization directory table (GYM-32).
 *
 * A Client Component for one reason: the Admin can search and filter the rows
 * Gymtrack already returned. No query is sent, no page of results is requested
 * and no total comes from the server — both run over the loaded array in
 * `organization-directory.ts`, which is sized for Wave 1.
 *
 * The component receives the load outcome as data and never decides whether an
 * outage is an empty workspace: `resolveOrganizationDirectory()` makes that
 * call, and the copy for each state is looked up by `kind`.
 *
 * The badge it draws is the segment-wide one from `_components/admin-badge.tsx`,
 * so a lifecycle status looks the same here as it does on the organization page
 * this row links to. That module's only dependency on the Admin API is a type,
 * which is what keeps this file out of the server transport.
 */
const STATUS_OPTIONS: readonly {
  readonly value: LifecycleStatusFilter;
  readonly label: string;
}[] = [
  { value: "all", label: "All lifecycle statuses" },
  { value: "provisioning", label: "Provisioning" },
  { value: "active", label: "Active" },
  { value: "suspended", label: "Suspended" },
];

/** One focus treatment for every control on this screen. */
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400";

const controlClass = `mt-1.5 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground transition focus-visible:border-primary ${FOCUS}`;

const secondaryButtonClass = `rounded-lg border border-border px-4 py-2 text-sm font-semibold text-foreground transition hover:border-border hover:bg-muted/60 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`;

/** The page's primary action, matching the header's Create organization button. */
const primaryLinkClass = `inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground transition-colors hover:bg-primary/90 ${FOCUS}`;

/** Link treatment that is readable on the dark surface and keyboard-visible. */
const linkClass = `rounded-sm text-primary transition hover:text-success-foreground ${FOCUS}`;

type NonResultView = Exclude<OrganizationDirectoryView, { kind: "results" }>;

export function OrganizationDirectory({ load }: { load: OrganizationDirectoryLoad }) {
  const [filters, setFilters] = useState<OrganizationDirectoryFilters>(
    EMPTY_ORGANIZATION_DIRECTORY_FILTERS,
  );

  const view = resolveOrganizationDirectory(load, filters);

  return (
    <div className="mt-6 space-y-4">
      {shouldOfferDirectoryFilters(load, view) ? (
        <DirectoryFilters
          filters={filters}
          onChange={setFilters}
          onClear={() => setFilters(EMPTY_ORGANIZATION_DIRECTORY_FILTERS)}
        />
      ) : null}

      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
        <p aria-live="polite" className="text-sm text-muted-foreground" role="status">
          {describeDirectoryResultCount(view)}
        </p>
      </div>

      {view.kind === "results" ? (
        <OrganizationTable rows={view.rows} />
      ) : (
        <DirectoryStatePanel view={view} />
      )}
    </div>
  );
}

function DirectoryFilters({
  filters,
  onChange,
  onClear,
}: {
  filters: OrganizationDirectoryFilters;
  onChange: (next: OrganizationDirectoryFilters) => void;
  onClear: () => void;
}) {
  return (
    <section
      aria-label="Filter organizations"
      className="rounded-2xl border border-border bg-card p-5"
    >
      <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto] sm:items-start">
        <div>
          <label
            className="block text-sm font-medium text-foreground"
            htmlFor="organization-search"
          >
            Search organizations
          </label>
          <input
            aria-describedby="organization-search-help"
            className={controlClass}
            id="organization-search"
            onChange={(event) => onChange({ ...filters, query: event.target.value })}
            placeholder="Name or slug"
            type="search"
            value={filters.query}
          />
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground" id="organization-search-help">
            Matches the name or the slug of the organizations already loaded on
            this page. Nothing is sent to Gymtrack.
          </p>
        </div>
        <div>
          <label
            className="block text-sm font-medium text-foreground"
            htmlFor="organization-status"
          >
            Lifecycle status
          </label>
          <select
            className={`${controlClass} cursor-pointer`}
            id="organization-status"
            onChange={(event) => {
              const next: unknown = event.target.value;
              onChange({
                ...filters,
                status: isLifecycleStatusFilter(next) ? next : "all",
              });
            }}
            value={filters.status}
          >
            {STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            Gymtrack owns every transition between these statuses.
          </p>
        </div>
        <div className="sm:pt-[1.625rem]">
          <button
            className={secondaryButtonClass}
            disabled={!hasActiveDirectoryFilters(filters)}
            onClick={onClear}
            type="button"
          >
            {DIRECTORY_CLEAR_FILTERS_LABEL}
          </button>
        </div>
      </div>
    </section>
  );
}

/**
 * Non-result states. The heading and body come from the state `kind`, so the
 * empty-state copy is unreachable while the load is unavailable.
 */
function DirectoryStatePanel({ view }: { view: NonResultView }) {
  const copy = describeDirectoryStateCopy(view);
  const unavailable = view.kind === "unavailable";

  return (
    <section
      aria-label={copy?.heading}
      className={
        unavailable
          ? "rounded-2xl border border-warning-border bg-card p-6 sm:p-8"
          : "rounded-2xl border border-border bg-card p-6 sm:p-8"
      }
      role={unavailable ? "alert" : undefined}
    >
      <h2 className="text-balance text-xl font-semibold tracking-tight">{copy?.heading}</h2>
      <p className="mt-2 max-w-2xl text-pretty leading-relaxed text-foreground/80">{copy?.body}</p>
      {unavailable ? (
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">{view.message}</p>
      ) : null}
      <div className="mt-5 flex flex-wrap items-center gap-4">
        {view.kind === "empty" ? (
          <Link className={primaryLinkClass} href="/admin/organizations/new">
            Create organization
          </Link>
        ) : null}
        {unavailable ? (
          <Link className={`text-sm font-semibold ${linkClass}`} href="/admin/organizations">
            {DIRECTORY_RETRY_LABEL}
          </Link>
        ) : null}
      </div>
    </section>
  );
}

function OrganizationTable({ rows }: { rows: readonly OrganizationDirectoryRow[] }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card">
      {/*
        The one horizontally scrollable region in the Admin segment.

        Measured at 375px: the table is 980px wide inside a 341px viewport, so the
        page itself does not overflow (document scrollWidth stayed 375) and the
        Lifecycle column is still the second one on screen — the status a person
        scans for is never the thing that got pushed off. Timezone, Sites, Owner,
        Setup and the per-row "Manage" link are to the right of it and need a
        sideways scroll.

        `role="region"` plus a label gives assistive technology a named place to
        jump to, and says out loud that the table is wider than the screen.

        The container is deliberately NOT a tab stop. `tabIndex={0}` on a
        non-interactive `div` adds a focus stop that does nothing on activation
        and is reported as a non-compliant interactive element (Sonar
        typescript:S6845). Horizontal reachability does not need it: every row
        already exposes real `next/link` anchors, and browsers scroll a focused
        descendant into view, so tabbing onto a row link reveals the columns to
        its left. The links are the keyboard affordance; a fake one here would
        only add a dead stop.
      */}
      <div
        aria-label={DIRECTORY_TABLE_REGION_LABEL}
        className="overflow-x-auto"
        role="region"
      >
        <table className="w-full min-w-[980px] text-left text-sm">
          <caption className="sr-only">
            Organizations with their lifecycle status, setup progress and a link to
            open each one.
          </caption>
          <thead className="border-b border-border bg-muted/50 text-xs uppercase tracking-wide text-foreground/80">
            <tr>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Organization
              </th>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Lifecycle
              </th>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Timezone
              </th>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Sites
              </th>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Owner
              </th>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Setup
              </th>
              <th className="px-5 py-3.5 text-right font-semibold" scope="col">
                Detail
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <OrganizationRow key={row.id} row={row} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function OrganizationRow({ row }: { row: OrganizationDirectoryRow }) {
  return (
    <tr className="transition-colors hover:bg-muted/30">
      <td className="px-5 py-4 align-top">
        {/* The name is the row's primary link. It is a real anchor, so it is
            reachable and operable from the keyboard. */}
        <Link
          className={`font-semibold text-foreground underline-offset-4 transition hover:text-success-foreground hover:underline ${FOCUS}`}
          href={organizationDetailHref(row.id)}
        >
          {row.name}
        </Link>
        <span className="mt-1 block font-mono text-xs text-muted-foreground">{row.slug}</span>
        {row.detailIssue ? (
          <span className="mt-2 flex max-w-md items-start gap-1.5 text-xs leading-relaxed text-warning-foreground">
            <span aria-hidden="true">⚠</span>
            <span>{row.detailIssue}</span>
          </span>
        ) : null}
      </td>
      <td className="px-5 py-4 align-top">
        <LifecycleStatusBadge status={row.status} />
      </td>
      <td className="whitespace-nowrap px-5 py-4 align-top font-mono text-xs text-foreground/80">
        {row.timezone}
      </td>
      <td className="whitespace-nowrap px-5 py-4 align-top text-foreground">
        {row.sites ?? <UnavailableCell />}
      </td>
      <td className="max-w-[260px] px-5 py-4 align-top text-foreground">
        {row.owner ? (
          <>
            {row.owner.label}
            {row.owner.detail ? (
              <span className="mt-1 block break-all text-xs text-muted-foreground">
                {row.owner.detail}
              </span>
            ) : null}
          </>
        ) : (
          <UnavailableCell />
        )}
      </td>
      <td className="max-w-[280px] px-5 py-4 align-top">
        {row.setup ? (
          <>
            <span className={row.setup.ready ? "text-primary" : "text-warning-foreground"}>
              {row.setup.ready ? "✓ " : ""}
              {row.setup.label}
            </span>
            {row.setup.requirements.length > 0 ? (
              <ul className="mt-1 list-inside list-disc space-y-0.5 text-xs leading-relaxed text-muted-foreground">
                {row.setup.requirements.map((requirement) => (
                  <li key={requirement}>{requirement}</li>
                ))}
              </ul>
            ) : null}
          </>
        ) : (
          <UnavailableCell />
        )}
      </td>
      <td className="whitespace-nowrap px-5 py-4 align-top text-right">
        <Link className={`font-semibold ${linkClass}`} href={organizationDetailHref(row.id)}>
          Manage →
        </Link>
      </td>
    </tr>
  );
}

/** A sub-request that failed. Never rendered as "0" and never left blank. */
function UnavailableCell() {
  return <span className="text-muted-foreground">{DIRECTORY_CELL_UNAVAILABLE}</span>;
}
